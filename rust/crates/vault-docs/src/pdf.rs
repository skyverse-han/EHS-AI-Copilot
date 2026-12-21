//! PDF 页文本还原。几何规则与 `pdf-parser.ts` 一致；字节入口只读取未压缩的 Tj 文本。

use std::sync::atomic::{AtomicBool, Ordering};

use crate::metadata;
use crate::text::{
    count_script, filter_headers_footers, has_substantial_text, normalize_extracted_text_block,
    normalize_ocr_page_text, DEFAULT_CHAR_HEIGHT, GAP_THRESHOLD_RATIO, MAX_FILE_SIZE,
    OCR_MIN_HAN_CHARS, OCR_MIN_LATIN_LETTERS,
};
use crate::utf16;

#[derive(Clone, Debug, PartialEq)]
pub struct PdfTextItem {
    pub text: String,
    pub transform: [f64; 6],
    pub width: f64,
    pub height: f64,
}

#[derive(Clone, Debug)]
pub struct PdfPageInput {
    pub items: Vec<PdfTextItem>,
    pub width: f64,
}

#[derive(Clone, Debug, PartialEq)]
pub enum SourceTextBlock {
    Pdf {
        page: u32,
        text_start: usize,
        text_end: usize,
    },
    Docx {
        paragraph: u32,
        text_start: usize,
        text_end: usize,
    },
}

#[derive(Clone, Debug, PartialEq)]
pub struct ParseProgress {
    pub stage: String,
    pub progress: f64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ParseResult {
    pub text: String,
    pub metadata: metadata::ExtractedMetadata,
    pub is_scanned: Option<bool>,
    pub source_blocks: Vec<SourceTextBlock>,
    pub warnings: Vec<String>,
}

#[derive(Debug)]
pub enum ParseError {
    Abort,
    Message(String),
}

impl ParseError {
    pub fn is_abort(&self) -> bool {
        matches!(self, Self::Abort)
    }
}

impl std::fmt::Display for ParseError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Abort => write!(f, "解析已取消"),
            Self::Message(message) => write!(f, "{message}"),
        }
    }
}

pub struct AbortFlag(AtomicBool);

impl AbortFlag {
    pub fn new() -> Self {
        Self(AtomicBool::new(false))
    }

    pub fn abort(&self) {
        self.0.store(true, Ordering::SeqCst);
    }

    pub fn check(&self) -> Result<(), ParseError> {
        if self.0.load(Ordering::SeqCst) {
            Err(ParseError::Abort)
        } else {
            Ok(())
        }
    }
}

impl Default for AbortFlag {
    fn default() -> Self {
        Self::new()
    }
}

pub struct PdfParseHooks<'a> {
    pub on_page: Option<&'a mut dyn FnMut(usize)>,
    pub on_destroy: Option<&'a mut dyn FnMut()>,
    pub on_progress: Option<&'a mut dyn FnMut(ParseProgress)>,
    pub abort: Option<&'a AbortFlag>,
    pub ocr: Option<&'a mut dyn FnMut(usize) -> Result<String, ParseError>>,
}

pub fn parse_pdf_pages(
    file_name: &str,
    file_size: usize,
    header: &[u8],
    pages: &[PdfPageInput],
    hooks: PdfParseHooks<'_>,
) -> Result<ParseResult, ParseError> {
    let PdfParseHooks {
        on_page,
        on_destroy,
        on_progress,
        abort,
        ocr,
    } = hooks;
    let result = parse_pdf_pages_inner(
        file_name,
        file_size,
        header,
        pages,
        on_page,
        on_progress,
        abort,
        ocr,
    );
    if let Some(callback) = on_destroy {
        callback();
    }
    result
}

fn parse_pdf_pages_inner(
    file_name: &str,
    file_size: usize,
    header: &[u8],
    pages: &[PdfPageInput],
    mut on_page: Option<&mut dyn FnMut(usize)>,
    mut on_progress: Option<&mut dyn FnMut(ParseProgress)>,
    abort: Option<&AbortFlag>,
    mut ocr: Option<&mut dyn FnMut(usize) -> Result<String, ParseError>>,
) -> Result<ParseResult, ParseError> {
    validate_file(file_name, file_size, &[".pdf"])?;
    check(abort)?;
    if header.len() < 5 || &header[..5] != b"%PDF-" {
        return Err(ParseError::Message("文件不是有效的 PDF 格式".into()));
    }
    let mut page_texts = Vec::new();
    let mut recognized_pages = Vec::new();
    let mut failed_pages = Vec::new();
    let mut insufficient_pages = Vec::new();
    let total = pages.len().max(1);
    for (offset, page) in pages.iter().enumerate() {
        let page_number = offset + 1;
        check(abort)?;
        if let Some(callback) = on_progress.as_mut() {
            callback(ParseProgress {
                stage: format!("正在提取第 {page_number}/{total} 页文本..."),
                progress: (page_number - 1) as f64 / total as f64,
            });
        }
        if let Some(callback) = on_page.as_deref_mut() {
            callback(page_number);
        }
        check(abort)?;
        let extracted = extract_page_text(&page.items, page.width);
        let mut page_text =
            normalize_extracted_text_block(&filter_headers_footers(&extracted), true);
        if !has_substantial_text(&page_text) {
            let mut used_ocr = false;
            if let Some(recognizer) = ocr.as_deref_mut() {
                if let Some(callback) = on_progress.as_mut() {
                    callback(ParseProgress {
                        stage: format!("正在离线 OCR 识别第 {page_number}/{total} 页..."),
                        progress: (page_number as f64 - 0.3) / total as f64,
                    });
                }
                match recognizer(page_number) {
                    Ok(recognized) => {
                        check(abort)?;
                        let ocr_text =
                            filter_headers_footers(&normalize_ocr_page_text(&recognized))
                                .trim()
                                .to_string();
                        let han = count_script(&ocr_text, "Script=Han");
                        let latin = count_script(&ocr_text, "Script=Latin");
                        let existing = count_script(&page_text, "Letter");
                        if (han >= OCR_MIN_HAN_CHARS || latin >= OCR_MIN_LATIN_LETTERS)
                            && han + latin > existing
                        {
                            page_text = ocr_text;
                            recognized_pages.push(page_number);
                            used_ocr = true;
                        }
                    }
                    Err(ParseError::Abort) => return Err(ParseError::Abort),
                    Err(_) => failed_pages.push(page_number),
                }
            } else {
                failed_pages.push(page_number);
            }
            if !used_ocr {
                insufficient_pages.push(page_number);
            }
        }
        page_texts.push((page_number, page_text));
        if let Some(callback) = on_progress.as_mut() {
            callback(ParseProgress {
                stage: format!("正在提取第 {page_number}/{total} 页文本..."),
                progress: page_number as f64 / total as f64,
            });
        }
    }
    check(abort)?;
    Ok(assemble_pages(
        file_name,
        page_texts,
        recognized_pages,
        failed_pages,
        insufficient_pages,
    ))
}

pub(crate) fn check(abort: Option<&AbortFlag>) -> Result<(), ParseError> {
    if let Some(flag) = abort {
        flag.check()?;
    }
    Ok(())
}

pub(crate) fn validate_file(
    file_name: &str,
    file_size: usize,
    extensions: &[&str],
) -> Result<(), ParseError> {
    if file_size > MAX_FILE_SIZE {
        return Err(ParseError::Message(format!(
            "文件大小超过限制（最大 {}MB）",
            MAX_FILE_SIZE / 1024 / 1024
        )));
    }
    let lower = file_name.to_lowercase();
    if !extensions.iter().any(|ext| lower.ends_with(ext)) {
        return Err(ParseError::Message(format!(
            "不支持的文件格式，支持格式：{}",
            extensions.join(", ")
        )));
    }
    Ok(())
}

fn assemble_pages(
    file_name: &str,
    page_texts: Vec<(usize, String)>,
    recognized_pages: Vec<usize>,
    failed_pages: Vec<usize>,
    insufficient_pages: Vec<usize>,
) -> ParseResult {
    let repeated_title = page_texts
        .first()
        .and_then(|(_, text)| first_page_title(text));
    let mut text = String::new();
    let mut source_blocks = Vec::new();
    let mut removed_title_pages = Vec::new();
    for (page, extracted) in page_texts {
        let mut body = extracted;
        if page > 1 {
            if let Some(title) = &repeated_title {
                if recognized_pages.contains(&page) {
                    if let Some(line_break) = body.find('\n') {
                        if normalize_ocr_page_text(&body[..line_break]) == *title {
                            let remaining = body[line_break + 1..].trim_start().to_string();
                            if !remaining.is_empty() {
                                body = remaining;
                                removed_title_pages.push(page);
                            }
                        }
                    }
                }
            }
        }
        if body.is_empty() {
            continue;
        }
        if !text.is_empty() {
            text.push_str("\n\n");
        }
        let text_start = utf16::len(&text);
        text.push_str(&body);
        source_blocks.push(SourceTextBlock::Pdf {
            page: page as u32,
            text_start,
            text_end: utf16::len(&text),
        });
    }
    let mut warnings = Vec::new();
    if !recognized_pages.is_empty() {
        warnings.push(format!(
            "{}使用离线 OCR 提取，请对照原文核对识别结果。",
            format_page_list(&recognized_pages)
        ));
    }
    if !removed_title_pages.is_empty() {
        warnings.push(format!(
            "{}已略去与首页相同的重复标题，可打开原页核对。",
            format_page_list(&removed_title_pages)
        ));
    }
    if !failed_pages.is_empty() {
        warnings.push(format!(
            "{}离线 OCR 未能完成，已保留可提取文本，请核对原文。",
            format_page_list(&failed_pages)
        ));
    }
    if !insufficient_pages.is_empty() {
        warnings.push(format!(
            "{}提取的文本较少，相关条款可能不完整。",
            format_page_list(&insufficient_pages)
        ));
    }
    ParseResult {
        metadata: metadata::extract(&text, file_name),
        is_scanned: if recognized_pages.is_empty() {
            None
        } else {
            Some(true)
        },
        text,
        source_blocks,
        warnings,
    }
}

fn format_page_list(pages: &[usize]) -> String {
    let shown = pages
        .iter()
        .take(50)
        .map(|page| page.to_string())
        .collect::<Vec<_>>()
        .join("、");
    if pages.len() > 50 {
        format!("第 {shown} 页等（共 {} 页）", pages.len())
    } else {
        format!("第 {shown} 页")
    }
}

fn first_page_title(text: &str) -> Option<String> {
    let line_break = text.find('\n')?;
    let title = normalize_ocr_page_text(&text[..line_break]);
    if utf16::len(&title) < 4 || utf16::len(&title) > 80 {
        return None;
    }
    let heading = regex::Regex::new(r"^第[一二三四五六七八九十百千零〇0-9]+[条章节]").unwrap();
    if heading.is_match(&title) {
        return None;
    }
    let name = regex::Regex::new(r"^[\p{Script=Han}a-zA-Z0-9（）()·《》 ]+(?:规程|规定|办法|条例|细则|规范|标准|规则|制度)》?$").unwrap();
    if name.is_match(&title) {
        Some(title)
    } else {
        None
    }
}

pub fn extract_page_text(items: &[PdfTextItem], page_width: f64) -> String {
    let mut positioned: Vec<&PdfTextItem> = items
        .iter()
        .filter(|item| !item.text.trim().is_empty())
        .collect();
    positioned.sort_by(|a, b| {
        b.transform[5]
            .partial_cmp(&a.transform[5])
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    struct Line<'a> {
        y: f64,
        height: f64,
        items: Vec<&'a PdfTextItem>,
    }
    let mut lines: Vec<Line<'_>> = Vec::new();
    for item in positioned {
        let y = item.transform[5];
        let height = item_height(item);
        if let Some(line) = lines
            .iter_mut()
            .find(|candidate| (candidate.y - y).abs() <= candidate.height.min(height) * 0.35)
        {
            line.items.push(item);
        } else {
            lines.push(Line {
                y,
                height,
                items: vec![item],
            });
        }
    }
    for line in &mut lines {
        line.items.sort_by(|a, b| {
            a.transform[4]
                .partial_cmp(&b.transform[4])
                .unwrap_or(std::cmp::Ordering::Equal)
        });
    }
    let spaces: Vec<&PdfTextItem> = items
        .iter()
        .filter(|item| regex::Regex::new(r"^[ \t]+$").unwrap().is_match(&item.text))
        .collect();
    let render = |line: &Line<'_>, chosen: &[&PdfTextItem]| -> String {
        let line_spaces: Vec<&PdfTextItem> = spaces
            .iter()
            .copied()
            .filter(|item| (item.transform[5] - line.y).abs() <= line.height * 0.35)
            .collect();
        merge_line_items(chosen, &line_spaces)
    };
    if let Some(split_x) = find_column_gutter(
        &lines
            .iter()
            .map(|line| (line.height, line.items.as_slice()))
            .collect::<Vec<_>>(),
        page_width,
    ) {
        let left = lines
            .iter()
            .map(|line| {
                let chosen: Vec<&PdfTextItem> = line
                    .items
                    .iter()
                    .copied()
                    .filter(|item| item.transform[4] < split_x)
                    .collect();
                render(line, &chosen)
            })
            .filter(|text| !text.is_empty())
            .collect::<Vec<_>>()
            .join("\n");
        let right = lines
            .iter()
            .map(|line| {
                let chosen: Vec<&PdfTextItem> = line
                    .items
                    .iter()
                    .copied()
                    .filter(|item| item.transform[4] >= split_x)
                    .collect();
                render(line, &chosen)
            })
            .filter(|text| !text.is_empty())
            .collect::<Vec<_>>()
            .join("\n");
        return format!("{left}\n{right}");
    }
    lines
        .iter()
        .map(|line| {
            let chosen: Vec<&PdfTextItem> = line.items.iter().copied().collect();
            render(line, &chosen)
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn item_height(item: &PdfTextItem) -> f64 {
    if item.height != 0.0 {
        item.height
    } else if item.transform[3] != 0.0 {
        item.transform[3].abs()
    } else {
        DEFAULT_CHAR_HEIGHT
    }
}

fn find_column_gutter(lines: &[(f64, &[&PdfTextItem])], page_width: f64) -> Option<f64> {
    if lines.len() < 3 || page_width <= 0.0 {
        return None;
    }
    let mut candidates = Vec::new();
    for (height, items) in lines {
        for index in 1..items.len() {
            let previous = items[index - 1];
            let next = items[index];
            let end = previous.transform[4]
                + if previous.width == 0.0 {
                    0.0
                } else {
                    previous.width
                };
            let start = next.transform[4];
            if start - end >= (*height * 2.0).max(page_width * 0.035) {
                let midpoint = (end + start) / 2.0;
                if midpoint > page_width * 0.25 && midpoint < page_width * 0.75 {
                    candidates.push(midpoint);
                }
            }
        }
    }
    for candidate in candidates {
        let mut paired = 0usize;
        let mut crossed = false;
        for (height, items) in lines {
            let mut left_end = f64::NEG_INFINITY;
            let mut right_start = f64::INFINITY;
            for item in *items {
                let start = item.transform[4];
                let end = start + if item.width == 0.0 { 0.0 } else { item.width };
                if start < candidate && end > candidate {
                    crossed = true;
                    break;
                }
                if end <= candidate {
                    left_end = left_end.max(end);
                } else {
                    right_start = right_start.min(start);
                }
            }
            if crossed {
                break;
            }
            if left_end.is_finite() && right_start.is_finite() {
                if right_start - left_end < (height * 2.0).max(page_width * 0.035) {
                    crossed = true;
                    break;
                }
                paired += 1;
            }
        }
        let needed = std::cmp::max(3, (lines.len() as f64 * 0.6).ceil() as usize);
        if !crossed && paired >= needed {
            return Some(candidate);
        }
    }
    None
}

fn merge_line_items(items: &[&PdfTextItem], spaces: &[&PdfTextItem]) -> String {
    let mut text = String::new();
    let mut previous: Option<&PdfTextItem> = None;
    for item in items {
        if let Some(prev) = previous {
            let gap = item.transform[4]
                - (prev.transform[4] + if prev.width == 0.0 { 0.0 } else { prev.width });
            let height = item_height(item);
            let char_width = if item.width > 0.0 {
                item.width / utf16::len(&item.text) as f64
            } else {
                height * 0.5
            };
            let explicit = spaces.iter().any(|space| {
                space.transform[4] >= prev.transform[4] && space.transform[4] <= item.transform[4]
            });
            let ends_ws = text
                .chars()
                .next_back()
                .is_some_and(crate::text::is_js_whitespace);
            let starts_ws = item
                .text
                .chars()
                .next()
                .is_some_and(crate::text::is_js_whitespace);
            if (explicit || gap > char_width * GAP_THRESHOLD_RATIO) && !ends_ws && !starts_ws {
                text.push(' ');
            }
        }
        text.push_str(&item.text);
        previous = Some(*item);
    }
    text
}

/// 读取本库写出的未压缩页面，或任何把正文放在 `(...) Tj` 里的简单 PDF。
pub fn parse_pdf_bytes(
    file_name: &str,
    bytes: &[u8],
    abort: Option<&AbortFlag>,
) -> Result<ParseResult, ParseError> {
    check(abort)?;
    if bytes.len() < 5 || &bytes[..5] != b"%PDF-" {
        return Err(ParseError::Message("文件不是有效的 PDF 格式".into()));
    }
    let text = extract_simple_pdf_text(bytes);
    let page = PdfPageInput {
        items: vec![PdfTextItem {
            text,
            transform: [1.0, 0.0, 0.0, 1.0, 0.0, 700.0],
            width: 10.0,
            height: 10.0,
        }],
        width: 600.0,
    };
    parse_pdf_pages(
        file_name,
        bytes.len(),
        bytes,
        &[page],
        PdfParseHooks {
            on_page: None,
            on_destroy: None,
            on_progress: None,
            abort,
            ocr: None,
        },
    )
}

pub fn simple_pdf(page_text: &str) -> Vec<u8> {
    let stream = format!("BT /F1 12 Tf ({}) Tj ET\n", pdf_escape(page_text));
    let object = format!(
        "1 0 obj\n<< /Length {} >>\nstream\n{stream}endstream\nendobj\n",
        stream.len()
    );
    let mut out = Vec::new();
    out.extend_from_slice(b"%PDF-1.4\n");
    let offset = out.len();
    out.extend(object.as_bytes());
    let xref = out.len();
    let trailer = format!("xref\n0 2\n0000000000 65535 f \n{offset:010} 00000 n \ntrailer\n<< /Size 2 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n");
    out.extend(trailer.as_bytes());
    out
}

fn pdf_escape(text: &str) -> String {
    let mut out = String::new();
    for ch in text.chars() {
        match ch {
            '(' | ')' | '\\' => {
                out.push('\\');
                out.push(ch);
            }
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            _ => out.push(ch),
        }
    }
    out
}

fn extract_simple_pdf_text(bytes: &[u8]) -> String {
    let mut text = String::new();
    let mut cursor = 0;
    while let Some(start) = find_bytes(bytes, b"stream", cursor) {
        let mut content_at = start + b"stream".len();
        if bytes.get(content_at) == Some(&b'\r') {
            content_at += 1;
        }
        if bytes.get(content_at) == Some(&b'\n') {
            content_at += 1;
        }
        let end = find_bytes(bytes, b"endstream", content_at).unwrap_or(bytes.len());
        text.push_str(&literals_in_stream(&bytes[content_at..end]));
        cursor = end + b"endstream".len();
    }
    text
}

fn literals_in_stream(stream: &[u8]) -> String {
    let mut out = String::new();
    let mut index = 0;
    while index < stream.len() {
        if stream[index] == b'(' {
            let (literal, next) = read_literal(stream, index);
            if next < stream.len() {
                let rest = &stream[next..];
                let trimmed = trim_ascii_start(rest);
                if trimmed.starts_with(b"Tj") || trimmed.starts_with(b"TJ") {
                    if !out.is_empty() {
                        out.push('\n');
                    }
                    out.push_str(&literal);
                }
            }
            index = next;
        } else {
            index += 1;
        }
    }
    out
}

fn read_literal(bytes: &[u8], open: usize) -> (String, usize) {
    let mut out = Vec::new();
    let mut index = open + 1;
    while index < bytes.len() {
        match bytes[index] {
            b')' => return (String::from_utf8_lossy(&out).into_owned(), index + 1),
            b'\\' if index + 1 < bytes.len() => {
                let next = bytes[index + 1];
                match next {
                    b'n' => out.push(b'\n'),
                    b'r' => out.push(b'\r'),
                    b't' => out.push(b'\t'),
                    b'(' | b')' | b'\\' => out.push(next),
                    b'0'..=b'7' => {
                        let mut value = 0u8;
                        let mut consumed = 0;
                        while consumed < 3
                            && index + 1 + consumed < bytes.len()
                            && bytes[index + 1 + consumed].is_ascii_digit()
                            && bytes[index + 1 + consumed] <= b'7'
                        {
                            value = value * 8 + (bytes[index + 1 + consumed] - b'0');
                            consumed += 1;
                        }
                        out.push(value);
                        index += consumed;
                        continue;
                    }
                    _ => out.push(next),
                }
                index += 2;
            }
            byte => {
                out.push(byte);
                index += 1;
            }
        }
    }
    (String::from_utf8_lossy(&out).into_owned(), bytes.len())
}

fn trim_ascii_start(bytes: &[u8]) -> &[u8] {
    let offset = bytes
        .iter()
        .position(|byte| !byte.is_ascii_whitespace())
        .unwrap_or(bytes.len());
    &bytes[offset..]
}

fn find_bytes(haystack: &[u8], needle: &[u8], from: usize) -> Option<usize> {
    haystack[from..]
        .windows(needle.len())
        .position(|window| window == needle)
        .map(|pos| from + pos)
}
