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
    let start = Instant::now();
    while shell.ocr_text().is_empty() && shell.ocr_error().is_none() {
        assert!(start.elapsed() < Duration::from_secs(40), "OCR 没有返回");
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
