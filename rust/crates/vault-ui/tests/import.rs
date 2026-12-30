use std::fs;
use std::path::PathBuf;
use std::sync::Once;
use std::time::{Duration, Instant};

use vault_ui::{drive_frame, ArticleRecord, ShellModel};

fn enable_test_mode() {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| std::env::set_var("COMPLIANCE_VAULT_TEST_MODE", "1"));
}

fn sandbox() -> PathBuf {
    enable_test_mode();
    let path = std::env::temp_dir().join(format!(
        "cv-import-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    fs::create_dir_all(&path).unwrap();
    path
}

fn company(shell: &mut ShellModel, root: &std::path::Path) {
    shell.form.name = "丙公司".into();
    shell.form.industry = "制造业".into();
    shell.form.base_path = root.join("companies").to_string_lossy().into_owned();
    shell.submit_create().unwrap();
    shell.ensure_compliance_loaded();
}

fn wait_ocr(shell: &mut ShellModel) {
    wait_ocr_for(shell, Duration::from_secs(40));
}

fn wait_ocr_for(shell: &mut ShellModel, timeout: Duration) {
    let start = Instant::now();
    while shell.ocr_text().is_empty() && shell.ocr_error().is_none() {
        assert!(start.elapsed() < timeout, "OCR 没有返回");
        shell.poll_ocr();
        std::thread::sleep(Duration::from_millis(20));
    }
}

fn assert_unassessed(record: &ArticleRecord) {
    assert_eq!(record.assessment_status, "unassessed");
    assert_eq!(record.judgment_method, "pending_review");
    assert_eq!(record.is_compliant, None);
}

#[test]
fn pdf_and_docx_enter_the_article_table_only_after_review_and_stay_unassessed() {
    let root = sandbox();
    let mut shell = ShellModel::boot(&root).unwrap();
    company(&mut shell, &root);

    let pdf = vault_docs::simple_pdf("第一条 动火作业必须办理许可。\n第二条 应当检查现场。");
    let pdf_id = shell.import_bytes("消防.pdf", &pdf).unwrap();
    assert_eq!(
        shell.import_status_label(&pdf_id).as_deref(),
        Some("待核对")
    );
    assert_eq!(shell.stored_regulation_count(), 0);
    assert!(shell.article_judgments().is_empty());
    let clauses = shell.review_clauses();
    assert_eq!(clauses.len(), 2);
    assert_eq!(clauses[0].1, "第一条");
    assert_eq!(clauses[1].1, "第二条");
    assert!(clauses[0].3.as_deref().unwrap().contains("PDF 第"));
    assert!(clauses[1].3.as_deref().unwrap().contains("PDF 第"));

    shell.open_import();
    shell.prepare_commit_prompt();
    drive_frame(&mut shell, 1200.0, 800.0);
    assert!(shell.import_window_open());
    assert!(shell.commit_prompt_open());
    assert_eq!(shell.stored_regulation_count(), 0);

    shell.set_review_name("消防管理规定");
    shell.set_review_clause_content(0, "动火作业必须先办理许可。");
    assert!(shell.review_clauses()[0].3.is_none());
    assert!(shell
        .review_warnings()
        .iter()
        .any(|warning| warning.contains("原来源定位已清除")));
    assert_eq!(shell.stored_regulation_count(), 0);

    let file_id = shell.commit_import().unwrap();
    assert_eq!(shell.regulations()[0].id, file_id);
    assert_eq!(shell.regulations()[0].name, "消防管理规定");
    assert_eq!(shell.regulations()[0].article_count, 2);
    let judgments = shell.article_judgments();
    assert_eq!(judgments.len(), 2);
    assert!(judgments.iter().all(|(_, label)| *label == "未判定"));
    let first = shell.article_record(&judgments[0].0).unwrap();
    let second = shell.article_record(&judgments[1].0).unwrap();
    assert_unassessed(&first);
    assert_unassessed(&second);
    assert_eq!(first.content, "动火作业必须先办理许可。");
    assert!(first.source_anchor.is_none());
    assert!(second
        .source_anchor
        .as_deref()
        .unwrap()
        .contains("\"kind\":\"pdf\""));

    let docx = vault_docs::simple_docx(&["第一条 应当配备灭火器。", "第二条 应当保持通道畅通。"]);
    let docx_id = shell.import_bytes("现场.docx", &docx).unwrap();
    assert_eq!(
        shell.import_status_label(&docx_id).as_deref(),
        Some("待核对")
    );
    assert_eq!(shell.stored_regulation_count(), 1);
    let docx_clauses = shell.review_clauses();
    assert_eq!(
        docx_clauses
            .iter()
            .map(|clause| clause.1.as_str())
            .collect::<Vec<_>>(),
        vec!["第一条", "第二条"]
    );
    assert!(docx_clauses[0].3.as_deref().unwrap().contains("DOCX"));
    shell.set_review_name("现场管理规定");
    shell.commit_import().unwrap();
    assert_eq!(shell.stored_regulation_count(), 2);
    assert_eq!(shell.regulations()[1].name, "现场管理规定");
    assert!(shell
        .article_judgments()
        .iter()
        .all(|(_, label)| *label == "未判定"));
    for (id, _) in shell.article_judgments() {
        assert_unassessed(&shell.article_record(&id).unwrap());
    }
}

#[test]
fn ocr_reads_a_png_and_rejects_an_oversized_image() {
    let root = sandbox();
    let mut shell = ShellModel::boot(&root).unwrap();
    company(&mut shell, &root);
    shell.open_import();
    drive_frame(&mut shell, 1100.0, 760.0);

    let png = include_bytes!("../../vault-docs/tests/fixtures/hello.png");
    shell.submit_ocr(png.to_vec());
    wait_ocr(&mut shell);
    assert!(
        shell.ocr_text().contains("HELLO"),
        "识别结果：{:?}",
        shell.ocr_text()
    );
    assert!(shell.ocr_error().is_none());

    let mut huge = vec![
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44,
        0x52,
    ];
    huge.extend(9_000u32.to_be_bytes());
    huge.extend(9_000u32.to_be_bytes());
    huge.extend([8, 2, 0, 0, 0, 0, 0, 0, 0]);
    shell.submit_ocr(huge);
    wait_ocr(&mut shell);
    let error = shell.ocr_error().unwrap_or("");
    assert!(error.contains("像素"), "{error}");
    assert!(error.contains("INVALID_PARAMS"), "{error}");
}

fn comparable(text: &str) -> String {
    text.chars().filter(|ch| !ch.is_whitespace()).collect()
}

fn scanned_pdf() -> Vec<u8> {
    fs::read(
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../vault-docs/tests/fixtures/scanned-two-page-zh.pdf"),
    )
    .unwrap()
}

#[test]
fn compressed_pdf_import_reads_regulation_text() {
    let root = sandbox();
    let mut shell = ShellModel::boot(&root).unwrap();
    company(&mut shell, &root);

    let bytes = vault_docs::compressed_text_pdf(
        "第一条 生产经营单位必须遵守安全生产法规。\n第二条 从业人员应当接受安全培训。",
    );
    assert!(
        bytes
            .windows(b"/FlateDecode".len())
            .any(|window| window == b"/FlateDecode"),
        "fixture must use a compressed stream"
    );
    let id = shell.import_bytes("压缩法规.pdf", &bytes).unwrap();
    assert_eq!(shell.import_status_label(&id).as_deref(), Some("待核对"));
    assert_eq!(shell.stored_regulation_count(), 0);
    let clauses = shell.review_clauses();
    assert_eq!(
        clauses
            .iter()
            .map(|clause| clause.1.as_str())
            .collect::<Vec<_>>(),
        vec!["第一条", "第二条"]
    );
    assert!(comparable(&clauses[0].2).contains("安全生产法规"));
    assert!(comparable(&clauses[1].2).contains("安全培训"));
    assert!(clauses[0].3.as_deref().unwrap().contains("PDF 第 1 页"));
}

#[test]
fn scanned_two_page_pdf_ocr_keeps_page_numbers_through_commit() {
    let root = sandbox();
    let mut shell = ShellModel::boot(&root).unwrap();
    company(&mut shell, &root);

    let bytes = scanned_pdf();
    let id = shell
        .import_bytes("扫描版安全检修规程.pdf", &bytes)
        .expect("scanned PDF OCR import");
    assert_eq!(shell.import_status_label(&id).as_deref(), Some("待核对"));
    assert_eq!(shell.stored_regulation_count(), 0);
    let clauses = shell.review_clauses();
    let first = clauses
        .iter()
        .find(|clause| comparable(&clause.1) == "第一条")
        .unwrap_or_else(|| panic!("draft {clauses:?}"));
    let second = clauses
        .iter()
        .find(|clause| comparable(&clause.1) == "第二条")
        .unwrap_or_else(|| panic!("draft {clauses:?}"));
    assert!(comparable(&first.2).contains("设备检修计划"), "{}", first.2);
    assert!(
        comparable(&second.2).contains("填写检查记录"),
        "{}",
        second.2
    );
    assert!(
        first.3.as_deref().unwrap().contains("PDF 第 1 页"),
        "{:?}",
        first.3
    );
    assert!(
        second.3.as_deref().unwrap().contains("PDF 第 2 页"),
        "{:?}",
        second.3
    );
    assert!(shell
        .review_warnings()
        .iter()
        .any(|warning| warning.contains("离线 OCR")));

    shell.set_review_name("扫描版安全检修规程");
    shell.commit_import().unwrap();
    assert_eq!(shell.stored_regulation_count(), 1);
    let judgments = shell.article_judgments();
    assert_eq!(judgments.len(), 2);
    let stored_first = judgments
        .iter()
        .find_map(|(article_id, _)| {
            let record = shell.article_record(article_id)?;
            comparable(&record.content)
                .contains("设备检修计划")
                .then_some(record)
        })
        .expect("stored first article");
    let stored_second = judgments
        .iter()
        .find_map(|(article_id, _)| {
            let record = shell.article_record(article_id)?;
            comparable(&record.content)
                .contains("填写检查记录")
                .then_some(record)
        })
        .expect("stored second article");
    let first_anchor = stored_first
        .source_anchor
        .as_deref()
        .expect("first page anchor");
    let second_anchor = stored_second
        .source_anchor
        .as_deref()
        .expect("second page anchor");
    assert!(first_anchor.contains("\"pageStart\":1"), "{first_anchor}");
    assert!(first_anchor.contains("\"pageEnd\":1"), "{first_anchor}");
    assert!(second_anchor.contains("\"pageStart\":2"), "{second_anchor}");
    assert!(second_anchor.contains("\"pageEnd\":2"), "{second_anchor}");
    assert_unassessed(&stored_first);
    assert_unassessed(&stored_second);
}

#[test]
fn png_ocr_draft_can_be_confirmed_and_keeps_article_text() {
    let root = sandbox();
    let mut shell = ShellModel::boot(&root).unwrap();
    company(&mut shell, &root);
    shell.open_import();

    let png = vault_docs::render_pdf_page_png(&scanned_pdf(), 1).unwrap();
    shell.submit_ocr_named("扫描页.png", png);
    wait_ocr_for(&mut shell, Duration::from_secs(180));
    assert!(shell.ocr_error().is_none(), "{:?}", shell.ocr_error());
    assert!(
        comparable(shell.ocr_text()).contains("设备检修计划"),
        "识别结果：{:?}",
        shell.ocr_text()
    );
    assert_eq!(shell.stored_regulation_count(), 0);
    let clauses = shell.review_clauses();
    let first = clauses
        .iter()
        .find(|clause| comparable(&clause.1) == "第一条")
        .unwrap_or_else(|| panic!("png draft {clauses:?}"));
    assert!(comparable(&first.2).contains("设备检修计划"));
    assert!(
        first.3.as_deref().unwrap().contains("PDF 第 1 页"),
        "{:?}",
        first.3
    );

    shell.set_review_name("扫描页核对稿");
    shell.commit_import().unwrap();
    assert_eq!(shell.stored_regulation_count(), 1);
    assert_eq!(shell.regulations()[0].name, "扫描页核对稿");
    let judgments = shell.article_judgments();
    assert!(!judgments.is_empty());
    assert!(judgments.iter().all(|(_, label)| *label == "未判定"));
    let stored = judgments
        .iter()
        .find_map(|(article_id, _)| {
            let record = shell.article_record(article_id)?;
            comparable(&record.content)
                .contains("设备检修计划")
                .then_some(record)
        })
        .expect("stored PNG article");
    assert!(comparable(&stored.content).contains("设备检修计划"));
    assert_unassessed(&stored);
}
