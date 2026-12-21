//! DOCX 段落提取。原始文本按 mammoth `extractRawText` 在每个段落后追加 `\n\n`，
//! 再按 `word-parser.ts` 用换行切段并保留从 1 开始的空段编号。

use std::io::{Cursor, Read, Write};

use crate::metadata;
use crate::pdf::{
    check, validate_file, AbortFlag, ParseError, ParseProgress, ParseResult, SourceTextBlock,
};
use crate::text::normalize_extracted_text_block;
use crate::utf16;

pub fn parse_docx_raw(
    file_name: &str,
    raw: &str,
    abort: Option<&AbortFlag>,
    mut on_progress: Option<&mut dyn FnMut(ParseProgress)>,
) -> Result<ParseResult, ParseError> {
    check(abort)?;
    if let Some(callback) = on_progress.as_deref_mut() {
        callback(ParseProgress {
            stage: "正在提取 DOCX 文本段...".into(),
            progress: 0.2,
        });
    }
    let paragraphs = split_newlines(raw)
        .into_iter()
        .map(|paragraph| normalize_extracted_text_block(paragraph, true))
        .collect::<Vec<_>>();
    let mut text = String::new();
    let mut source_blocks = Vec::new();
    for (index, paragraph) in paragraphs.iter().enumerate() {
        if paragraph.is_empty() {
            continue;
        }
        if !text.is_empty() {
            text.push_str("\n\n");
        }
        let text_start = utf16::len(&text);
        text.push_str(paragraph);
        source_blocks.push(SourceTextBlock::Docx {
            paragraph: (index + 1) as u32,
            text_start,
            text_end: utf16::len(&text),
        });
        if let Some(callback) = on_progress.as_deref_mut() {
            callback(ParseProgress {
                stage: format!("正在处理第 {}/{} 段...", index + 1, paragraphs.len().max(1)),
                progress: (index + 1) as f64 / paragraphs.len().max(1) as f64,
            });
        }
        check(abort)?;
    }
    Ok(ParseResult {
        metadata: metadata::extract(&text, file_name),
        is_scanned: None,
        text,
        source_blocks,
        warnings: Vec::new(),
    })
}

/// 对齐 `String.split(/\r\n|\r|\n/)`：分隔符不保留，结尾的换行留下一个空段。
fn split_newlines(raw: &str) -> Vec<&str> {
    let bytes = raw.as_bytes();
    let mut parts = Vec::new();
    let mut start = 0;
    let mut index = 0;
    while index < bytes.len() {
        let width = if bytes[index] == b'\r' && bytes.get(index + 1) == Some(&b'\n') {
            2
        } else if bytes[index] == b'\n' || bytes[index] == b'\r' {
            1
        } else {
            0
        };
        if width == 0 {
            index += 1;
            continue;
        }
        parts.push(&raw[start..index]);
        index += width;
        start = index;
    }
    parts.push(&raw[start..]);
    parts
}

pub fn parse_docx_bytes(
    file_name: &str,
    bytes: &[u8],
    abort: Option<&AbortFlag>,
) -> Result<ParseResult, ParseError> {
    validate_file(file_name, bytes.len(), &[".docx"])?;
    check(abort)?;
    if bytes.len() < 2 || bytes[0] != 0x50 || bytes[1] != 0x4b {
        return Err(ParseError::Message("文件不是有效的 DOCX 格式".into()));
    }
    let raw = mammoth_raw_text(bytes)?;
    parse_docx_raw(file_name, &raw, abort, None)
}

pub fn mammoth_raw_text(bytes: &[u8]) -> Result<String, ParseError> {
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes))
        .map_err(|_| ParseError::Message("文件不是有效的 DOCX 格式".into()))?;
    let mut document = archive
        .by_name("word/document.xml")
        .map_err(|_| ParseError::Message("文件不是有效的 DOCX 格式".into()))?;
    let mut xml = String::new();
    document
        .read_to_string(&mut xml)
        .map_err(|_| ParseError::Message("文件不是有效的 DOCX 格式".into()))?;
    let parsed = roxmltree::Document::parse(&xml)
        .map_err(|_| ParseError::Message("文件不是有效的 DOCX 格式".into()))?;
    let mut raw = String::new();
    for paragraph in parsed
        .descendants()
        .filter(|node| node.is_element() && node.tag_name().name() == "p")
    {
        raw.push_str(&paragraph_text(paragraph));
        raw.push_str("\n\n");
    }
    Ok(raw)
}

fn paragraph_text(paragraph: roxmltree::Node<'_, '_>) -> String {
    let mut text = String::new();
    for node in paragraph.descendants() {
        if !node.is_element() {
            continue;
        }
        match node.tag_name().name() {
            "t" => {
                for child in node.children() {
                    if let Some(value) = child.text() {
                        text.push_str(value);
                    }
                }
            }
            "tab" => text.push('\t'),
            "br" | "cr" => text.push('\n'),
            _ => {}
        }
    }
    text
}

pub fn simple_docx(paragraphs: &[&str]) -> Vec<u8> {
    let mut body = String::new();
    for paragraph in paragraphs {
        body.push_str("<w:p><w:r><w:t xml:space=\"preserve\">");
        body.push_str(&xml_escape(paragraph));
        body.push_str("</w:t></w:r></w:p>");
    }
    let document = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"><w:body>{body}</w:body></w:document>"
    );
    let content_types = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>"#;
    let rels = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>"#;
    let mut cursor = Cursor::new(Vec::new());
    {
        let mut zip = zip::ZipWriter::new(&mut cursor);
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Stored);
        zip.start_file("[Content_Types].xml", options).unwrap();
        zip.write_all(content_types.as_bytes()).unwrap();
        zip.start_file("_rels/.rels", options).unwrap();
        zip.write_all(rels.as_bytes()).unwrap();
        zip.start_file("word/document.xml", options).unwrap();
        zip.write_all(document.as_bytes()).unwrap();
        zip.finish().unwrap();
    }
    cursor.into_inner()
}

fn xml_escape(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}
