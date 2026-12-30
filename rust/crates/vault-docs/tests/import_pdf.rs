//! 压缩正文 PDF、两页中文扫描件和 PNG OCR 草稿。

use std::fs;
use vault_docs::{
    compressed_text_pdf, draft_from_ocr_text, parse_document_import_bytes,
    parse_document_import_with_offline_ocr, parse_png_import_bytes, render_pdf_page_png,
    simple_pdf, validate_ocr_image, DocumentStore, ImportStatus, OcrGate, SourceAnchor,
    TesseractCli,
};

fn comparable(text: &str) -> String {
    text.chars().filter(|ch| !ch.is_whitespace()).collect()
}

fn page_of(anchor: &Option<SourceAnchor>) -> (u32, u32) {
    match anchor {
        Some(SourceAnchor::Pdf {
            page_start,
            page_end,
            ..
        }) => (*page_start, *page_end),
        other => panic!("expected pdf anchor, got {other:?}"),
    }
}

#[test]
fn compressed_regulation_pdf_yields_article_text() {
    let text = "第一条 生产经营单位必须遵守安全生产法规。\n第二条 从业人员应当接受安全培训。";
    let bytes = compressed_text_pdf(text);
    assert!(
        bytes.windows(b"/FlateDecode".len()).any(|window| window == b"/FlateDecode"),
        "fixture must use a compressed stream"
    );
    assert!(
        !bytes.windows(b"Tj".len()).any(|window| window == b"Tj"),
        "compressed stream should hide uncompressed Tj operators"
    );
    let imported = parse_document_import_bytes("压缩法规.pdf", &bytes, None).unwrap();
    assert_eq!(
        imported
            .draft
            .clauses
            .iter()
            .map(|clause| clause.article_number.as_str())
            .collect::<Vec<_>>(),
        vec!["第一条", "第二条"]
    );
    assert!(comparable(&imported.draft.clauses[0].content).contains("安全生产法规"));
    assert!(comparable(&imported.draft.clauses[1].content).contains("安全培训"));
    assert_eq!(page_of(&imported.draft.clauses[0].source_anchor), (1, 1));
}

#[test]
fn uncompressed_simple_pdf_still_imports() {
    let text = "第一条 动火作业必须办理许可。\n第二条 应当检查现场。";
    let imported = parse_document_import_bytes("simple.pdf", &simple_pdf(text), None).unwrap();
    assert_eq!(imported.draft.clauses.len(), 2);
}

#[test]
fn scanned_chinese_pdf_ocr_keeps_page_numbers_through_commit() {
    let bytes = fs::read(
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/scanned-two-page-zh.pdf"),
    )
    .unwrap();
    let imported = parse_document_import_with_offline_ocr("扫描版安全检修规程.pdf", &bytes, None)
        .expect("offline OCR import");
    let first = imported
        .draft
        .clauses
        .iter()
        .find(|clause| comparable(&clause.article_number) == "第一条")
        .unwrap_or_else(|| panic!("draft {:?}", imported.draft));
    let second = imported
        .draft
        .clauses
        .iter()
        .find(|clause| comparable(&clause.article_number) == "第二条")
        .unwrap_or_else(|| panic!("draft {:?}", imported.draft));
    assert!(
        comparable(&first.content).contains("设备检修计划"),
        "{}",
        first.content
    );
    assert!(
        comparable(&second.content).contains("填写检查记录"),
        "{}",
        second.content
    );
    assert_eq!(page_of(&first.source_anchor), (1, 1));
    assert_eq!(page_of(&second.source_anchor), (2, 2));
    assert!(imported
        .draft
        .warnings
        .iter()
        .any(|warning| warning.contains("离线 OCR")));

    let dir = std::env::temp_dir().join(format!(
        "vault-docs-scan-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    fs::create_dir_all(&dir).unwrap();
    let mut store = DocumentStore::open(&dir).unwrap();
    store.register_company("company");
    let job = store
        .begin("company", "扫描版安全检修规程.pdf", &bytes)
        .unwrap();
    store
        .save_draft("company", &job.id, job.attempt, imported.draft.clone())
        .unwrap();
    assert_eq!(store.regulation_count(), 0);
    let committed = store
        .commit("company", &job.id, job.attempt, None)
        .unwrap();
    assert_eq!(committed.job.status, ImportStatus::Completed);
    let articles = store.articles();
    let stored_first = articles
        .iter()
        .find(|article| comparable(&article.article_number) == "第一条")
        .unwrap();
    let stored_second = articles
        .iter()
        .find(|article| comparable(&article.article_number) == "第二条")
        .unwrap();
    assert_eq!(page_of(&stored_first.source_anchor), (1, 1));
    assert_eq!(page_of(&stored_second.source_anchor), (2, 2));
    let _ = fs::remove_dir_all(dir);
}

#[test]
fn png_ocr_result_enters_the_import_draft() {
    let pdf = fs::read(
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/scanned-two-page-zh.pdf"),
    )
    .unwrap();
    let png = render_pdf_page_png(&pdf, 1).unwrap();
    validate_ocr_image(&png).unwrap();
    let gate = OcrGate::new(TesseractCli::new(vault_docs::default_ocr_dir()));
    let imported = parse_png_import_bytes("扫描页.png", &png, None, &gate).unwrap();
    let first = imported
        .draft
        .clauses
        .iter()
        .find(|clause| comparable(&clause.article_number) == "第一条")
        .unwrap_or_else(|| panic!("png draft {:?}", imported.draft));
    assert!(comparable(&first.content).contains("设备检修计划"));
    assert_eq!(page_of(&first.source_anchor), (1, 1));

    let from_text = draft_from_ocr_text(
        "扫描页.png",
        "第一条 企业应当制定设备检修计划。\n第二条 检修完成后应当填写检查记录。",
    )
    .unwrap();
    assert_eq!(from_text.draft.clauses.len(), 2);
    assert_eq!(page_of(&from_text.draft.clauses[0].source_anchor), (1, 1));
}
