//! 文档导入与离线 OCR 的逻辑库。
//!
//! 移植 `src/renderer/utils/parsers/`、`documentImportParser.ts`、
//! `documentService.ts` 的导入状态机，以及 `ocrService.ts` 的 PNG、像素、单飞和取消限制。
//! 不包含 egui。OCR 语言包在 `rust/assets/ocr/`。

mod articles;
mod docx;
mod import_parse;
mod import_state;
mod metadata;
mod ocr;
mod pdf;
mod pdf_bytes;
mod text;
mod utf16;

pub use articles::{
    ArticleIdentificationOptions, ArticleIdentifier, ArticleInfo, ArticleInfoWithSpan,
};
pub use docx::{mammoth_raw_text, parse_docx_bytes, parse_docx_raw, simple_docx};
pub use import_parse::{
    checkpoint_value_is_valid, create_document_import_parse_result, draft_from_ocr_text,
    parse_document_import_bytes, parse_document_import_with_ocr,
    parse_document_import_with_offline_ocr, parse_png_import_bytes, validate_checkpoint, BlockKind,
    DocumentDraft, DocumentImportParseResult, DraftClause, DraftMetadata, ParsedBlock,
    ParsedCheckpoint, SourceAnchor, DOCUMENT_IMPORT_PARSER_VERSION, DOCUMENT_ORIGINAL_MAX_BYTES,
    PARSED_DOCUMENT_CHECKPOINT_STAGE,
};
pub use import_state::{
    CommitOutcome, DocumentError, DocumentStore, FileType, ImportCheckpoint, ImportJob,
    ImportStatus, OriginalBytes, RegulationFile, StoredArticle,
};
pub use metadata::{extract as extract_metadata, ExtractedMetadata};
pub use ocr::{
    default_ocr_dir, validate_ocr_image, verify_ocr_sources, OcrError, OcrGate, PageRecognizer,
    TesseractCli, OCR_MAX_IMAGE_BYTES, OCR_MAX_PIXELS, OCR_MAX_SIDE, OCR_PAGE_TIMEOUT,
};
pub use pdf::{
    compressed_text_pdf, extract_page_text, parse_pdf_bytes, parse_pdf_bytes_with_ocr,
    parse_pdf_pages, render_pdf_page_png, simple_pdf, AbortFlag, ParseError, ParseProgress,
    ParseResult, PdfPageInput, PdfParseHooks, PdfTextItem, SourceTextBlock,
};
pub use text::{normalize_extracted_text_block, normalize_ocr_page_text};
