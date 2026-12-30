//! 把解析结果收成检查点和核对草稿。行为与 `documentImportParser.ts` 一致。

use uuid::Uuid;

use crate::articles::{ArticleIdentificationOptions, ArticleIdentifier};
use crate::docx::parse_docx_bytes;
use crate::ocr::{default_ocr_dir, OcrGate, PageRecognizer, TesseractCli};
use crate::pdf::{
    parse_pdf_bytes, parse_pdf_bytes_with_ocr, AbortFlag, ParseError, ParseResult, SourceTextBlock,
};
use crate::text::normalize_ocr_page_text;
use crate::utf16;

pub const DOCUMENT_IMPORT_PARSER_VERSION: &str = "renderer-import-v4";
pub const PARSED_DOCUMENT_CHECKPOINT_STAGE: &str = "parsed-document-v1";
pub const DOCUMENT_ORIGINAL_MAX_BYTES: usize = 100 * 1024 * 1024;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ParsedBlock {
    pub kind: BlockKind,
    pub text_start: usize,
    pub text_end: usize,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum BlockKind {
    Pdf { page: u32 },
    Docx { paragraph: u32 },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ParsedCheckpoint {
    pub version: u32,
    pub parser_version: String,
    pub normalized_text: String,
    pub blocks: Vec<ParsedBlock>,
    pub warnings: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SourceAnchor {
    Pdf {
        page_start: u32,
        page_end: u32,
        text_start: usize,
        text_end: usize,
    },
    Docx {
        paragraph_start: u32,
        paragraph_end: u32,
        text_start: usize,
        text_end: usize,
    },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DraftMetadata {
    pub regulation_name: String,
    pub publish_org: Option<String>,
    pub publish_date: Option<String>,
    pub effective_date: Option<String>,
    pub source_url: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DraftClause {
    pub id: String,
    pub article_number: String,
    pub title: Option<String>,
    pub content: String,
    pub source_anchor: Option<SourceAnchor>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DocumentDraft {
    pub metadata: DraftMetadata,
    pub clauses: Vec<DraftClause>,
    pub parser_version: String,
    pub warnings: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DocumentImportParseResult {
    pub checkpoint: ParsedCheckpoint,
    pub draft: DocumentDraft,
}

pub fn create_document_import_parse_result(
    file_name: &str,
    parsed: &ParseResult,
    parser_version: &str,
) -> Result<DocumentImportParseResult, ParseError> {
    let normalized_text = parsed.text.clone();
    let blocks = parsed
        .source_blocks
        .iter()
        .map(|block| match block {
            SourceTextBlock::Pdf {
                page,
                text_start,
                text_end,
            } => ParsedBlock {
                kind: BlockKind::Pdf { page: *page },
                text_start: *text_start,
                text_end: *text_end,
            },
            SourceTextBlock::Docx {
                paragraph,
                text_start,
                text_end,
            } => ParsedBlock {
                kind: BlockKind::Docx {
                    paragraph: *paragraph,
                },
                text_start: *text_start,
                text_end: *text_end,
            },
        })
        .collect::<Vec<_>>();
    let mut warnings = parsed.warnings.clone();
    let checkpoint = ParsedCheckpoint {
        version: 1,
        parser_version: parser_version.to_string(),
        normalized_text: normalized_text.clone(),
        blocks: blocks.clone(),
        warnings: warnings.clone(),
    };
    validate_checkpoint(&checkpoint)?;
    let identified = ArticleIdentifier::new().identify_with_spans(
        &normalized_text,
        ArticleIdentificationOptions {
            legal_pdf_structure: parser_version == DOCUMENT_IMPORT_PARSER_VERSION
                && file_name.to_lowercase().ends_with(".pdf"),
        },
    );
    if blocks.is_empty() {
        warnings.push("解析器未提供可验证的页/段索引，条款来源定位不可用。".into());
    }
    let clauses = identified
        .into_iter()
        .map(|article| {
            let source_anchor =
                source_anchor_for_span(article.text_start, article.text_end, &blocks);
            if source_anchor.is_none() {
                warnings.push(format!(
                    "{} 未找到可验证的原文页/段位置。",
                    article.article_number
                ));
            }
            DraftClause {
                id: Uuid::new_v4().to_string(),
                article_number: article.article_number,
                title: None,
                content: article.content,
                source_anchor,
            }
        })
        .collect::<Vec<_>>();
    if clauses.is_empty() {
        warnings.push("未识别到可供人工核对的条款；原文仍已保存。".into());
    }
    let name = parsed.metadata.regulation_name.trim();
    let regulation_name = if name.is_empty() {
        regex::Regex::new(r"\.(pdf|docx)$")
            .unwrap()
            .replace_all(file_name, "")
            .into_owned()
    } else {
        name.to_string()
    };
    Ok(DocumentImportParseResult {
        checkpoint,
        draft: DocumentDraft {
            metadata: DraftMetadata {
                regulation_name,
                publish_org: blank_to_none(&parsed.metadata.publish_org),
                publish_date: blank_to_none(&parsed.metadata.publish_date),
                effective_date: blank_to_none(&parsed.metadata.effective_date),
                source_url: None,
            },
            clauses,
            parser_version: parser_version.to_string(),
            warnings: dedup(warnings),
        },
    })
}

pub fn parse_document_import_bytes(
    file_name: &str,
    bytes: &[u8],
    abort: Option<&AbortFlag>,
) -> Result<DocumentImportParseResult, ParseError> {
    if let Some(flag) = abort {
        flag.check()?;
    }
    if !file_name.to_lowercase().ends_with(".pdf") && !file_name.to_lowercase().ends_with(".docx") {
        return Err(ParseError::Message("仅支持 PDF 和 DOCX 文件".into()));
    }
    if bytes.is_empty() {
        return Err(ParseError::Message("文件内容为空".into()));
    }
    if bytes.len() > DOCUMENT_ORIGINAL_MAX_BYTES {
        return Err(ParseError::Message("文件超过 100 MB 限制".into()));
    }
    let parsed = if file_name.to_lowercase().ends_with(".pdf") {
        parse_pdf_bytes(file_name, bytes, abort)?
    } else {
        parse_docx_bytes(file_name, bytes, abort)?
    };
    if let Some(flag) = abort {
        flag.check()?;
    }
    create_document_import_parse_result(file_name, &parsed, DOCUMENT_IMPORT_PARSER_VERSION)
}

/// 扫描件 PDF 导入：文本不足的页逐页离线 OCR，草稿保留页码。
pub fn parse_document_import_with_ocr<R: PageRecognizer>(
    file_name: &str,
    bytes: &[u8],
    abort: Option<&AbortFlag>,
    gate: &OcrGate<R>,
) -> Result<DocumentImportParseResult, ParseError> {
    if let Some(flag) = abort {
        flag.check()?;
    }
    if !file_name.to_lowercase().ends_with(".pdf") {
        return parse_document_import_bytes(file_name, bytes, abort);
    }
    if bytes.is_empty() {
        return Err(ParseError::Message("文件内容为空".into()));
    }
    if bytes.len() > DOCUMENT_ORIGINAL_MAX_BYTES {
        return Err(ParseError::Message("文件超过 100 MB 限制".into()));
    }
    let parsed = parse_pdf_bytes_with_ocr(file_name, bytes, abort, Some(gate))?;
    if let Some(flag) = abort {
        flag.check()?;
    }
    create_document_import_parse_result(file_name, &parsed, DOCUMENT_IMPORT_PARSER_VERSION)
}

pub fn parse_document_import_with_offline_ocr(
    file_name: &str,
    bytes: &[u8],
    abort: Option<&AbortFlag>,
) -> Result<DocumentImportParseResult, ParseError> {
    let gate = OcrGate::new(TesseractCli::new(default_ocr_dir()));
    parse_document_import_with_ocr(file_name, bytes, abort, &gate)
}

/// 把 PNG 离线 OCR 结果收成核对草稿，页码记为第 1 页。
pub fn parse_png_import_bytes<R: PageRecognizer>(
    file_name: &str,
    png: &[u8],
    abort: Option<&AbortFlag>,
    gate: &OcrGate<R>,
) -> Result<DocumentImportParseResult, ParseError> {
    if let Some(flag) = abort {
        flag.check()?;
    }
    crate::ocr::validate_ocr_image(png).map_err(|error| ParseError::Message(error.message))?;
    let id = uuid::Uuid::new_v4().to_string();
    let abort_flag = abort.map(AbortFlag::flag);
    let text = gate
        .recognize(&id, png, abort_flag)
        .map_err(|error| {
            if error.code == "USER_CANCELED" {
                ParseError::Abort
            } else {
                ParseError::Message(error.message)
            }
        })?;
    if let Some(flag) = abort {
        flag.check()?;
    }
    draft_from_ocr_text(file_name, &text)
}

pub fn draft_from_ocr_text(
    file_name: &str,
    text: &str,
) -> Result<DocumentImportParseResult, ParseError> {
    let normalized = normalize_ocr_page_text(text);
    let parsed = ParseResult {
        metadata: crate::metadata::extract(&normalized, file_name),
        is_scanned: Some(true),
        text: normalized.clone(),
        source_blocks: if normalized.is_empty() {
            Vec::new()
        } else {
            vec![SourceTextBlock::Pdf {
                page: 1,
                text_start: 0,
                text_end: utf16::len(&normalized),
            }]
        },
        warnings: vec!["第 1 页使用离线 OCR 提取，请对照原文核对识别结果。".into()],
    };
    create_document_import_parse_result(file_name, &parsed, DOCUMENT_IMPORT_PARSER_VERSION)
}

fn source_anchor_for_span(
    text_start: usize,
    text_end: usize,
    blocks: &[ParsedBlock],
) -> Option<SourceAnchor> {
    let intersecting = blocks
        .iter()
        .filter(|block| block.text_start < text_end && block.text_end > text_start)
        .collect::<Vec<_>>();
    let first = intersecting.first()?;
    if intersecting
        .iter()
        .any(|block| std::mem::discriminant(&block.kind) != std::mem::discriminant(&first.kind))
    {
        return None;
    }
    let last = intersecting.last()?;
    match (&first.kind, &last.kind) {
        (BlockKind::Pdf { page: start }, BlockKind::Pdf { page: end }) => Some(SourceAnchor::Pdf {
            page_start: *start,
            page_end: *end,
            text_start,
            text_end,
        }),
        (BlockKind::Docx { paragraph: start }, BlockKind::Docx { paragraph: end }) => {
            Some(SourceAnchor::Docx {
                paragraph_start: *start,
                paragraph_end: *end,
                text_start,
                text_end,
            })
        }
        _ => None,
    }
}

fn blank_to_none(value: &str) -> Option<String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

fn dedup(warnings: Vec<String>) -> Vec<String> {
    let mut seen = Vec::new();
    for warning in warnings {
        if !seen.contains(&warning) {
            seen.push(warning);
        }
    }
    seen
}

pub fn validate_checkpoint(checkpoint: &ParsedCheckpoint) -> Result<(), ParseError> {
    if checkpoint.version != 1 {
        return Err(ParseError::Message("解析检查点版本无效".into()));
    }
    if checkpoint.parser_version.is_empty() || utf16::len(&checkpoint.parser_version) > 100 {
        return Err(ParseError::Message("解析器版本无效".into()));
    }
    if utf16::len(&checkpoint.normalized_text) > 16 * 1024 * 1024 {
        return Err(ParseError::Message("解析检查点超过 16 MiB 限制".into()));
    }
    if checkpoint.blocks.len() > 100_000 || checkpoint.warnings.len() > 100 {
        return Err(ParseError::Message("解析检查点超过数量限制".into()));
    }
    for block in &checkpoint.blocks {
        if block.text_end < block.text_start
            || block.text_end > utf16::len(&checkpoint.normalized_text)
        {
            return Err(ParseError::Message("文本范围超出 normalizedText".into()));
        }
        match block.kind {
            BlockKind::Pdf { page } if page == 0 || page > 1_000_000 => {
                return Err(ParseError::Message(
                    "invalid PDF page or extracted-text range".into(),
                ));
            }
            BlockKind::Docx { paragraph } if paragraph == 0 || paragraph > 1_000_000 => {
                return Err(ParseError::Message(
                    "invalid DOCX paragraph or extracted-text range".into(),
                ));
            }
            _ => {}
        }
    }
    Ok(())
}

pub fn checkpoint_value_is_valid(value: &serde_json::Value) -> bool {
    let Some(object) = value.as_object() else {
        return false;
    };
    if object.get("version").and_then(|v| v.as_u64()) != Some(1) {
        return false;
    }
    let Some(text) = object.get("normalizedText").and_then(|v| v.as_str()) else {
        return false;
    };
    let Some(blocks) = object.get("blocks").and_then(|v| v.as_array()) else {
        return false;
    };
    let text_len = utf16::len(text);
    blocks.iter().all(|block| {
        let Some(kind) = block.get("kind").and_then(|v| v.as_str()) else {
            return false;
        };
        let Some(start) = block.get("textStart").and_then(|v| v.as_u64()) else {
            return false;
        };
        let Some(end) = block.get("textEnd").and_then(|v| v.as_u64()) else {
            return false;
        };
        if end < start || end as usize > text_len {
            return false;
        }
        match kind {
            "pdf" => block
                .get("page")
                .and_then(|v| v.as_u64())
                .is_some_and(|page| page > 0),
            "docx" => block
                .get("paragraph")
                .and_then(|v| v.as_u64())
                .is_some_and(|paragraph| paragraph > 0),
            _ => false,
        }
    })
}
