use std::fs;
use std::path::PathBuf;
use std::sync::Once;

use rusqlite::params;
use vault_export::excel::Workbook;
use vault_export::util::{new_uuid, sha256_hex, sha256_text};
use vault_ui::{drive_frame, ExportPane, ShellModel};

fn enable_test_mode() {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| std::env::set_var("COMPLIANCE_VAULT_TEST_MODE", "1"));
}

fn sandbox() -> PathBuf {
    enable_test_mode();
    let path = std::env::temp_dir().join(format!(
        "cv-export-ui-{}-{}",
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
    shell.form.name = "报告企业".into();
    shell.form.industry = "制造业".into();
    shell.form.base_path = root.join("companies").to_string_lossy().into_owned();
    shell.submit_create().unwrap();
    shell.ensure_compliance_loaded();
}

#[test]
fn report_window_counts_only_adopted_conclusions() {
    let root = sandbox();
    let mut shell = ShellModel::boot(&root).unwrap();
    company(&mut shell, &root);
    shell.create_regulation("消防管理规定", None).unwrap();
    let cited = shell
        .create_article("第一条", "每月检查消防设施。")
        .unwrap();
    let target = shell
        .create_article("第四条", "企业应当完成消防设施维修并留存验收记录。")
        .unwrap();
    shell
        .judge(&cited, vault_ui::ManualJudgment::Compliant)
        .unwrap();
    let company_id = shell.active_company().unwrap().id;
    let data_path = PathBuf::from(shell.active_company().unwrap().data_path);
    let evidence_id = new_uuid();
    let bytes = b"test attachment bytes";
    let sha = sha256_hex(bytes);
    fs::create_dir_all(data_path.join("evidence")).unwrap();
    fs::write(
        data_path
            .join("evidence")
            .join(format!("{evidence_id}.pdf")),
        bytes,
    )
    .unwrap();
    let note = "9月维修验收记录待复核";
    let log_id = new_uuid();
    let target_content = "企业应当完成消防设施维修并留存验收记录。";
    let source_content = "每月检查消防设施。";
    let provenance = serde_json::json!({
        "version": 1,
        "promptVersion": "grounded-compliance-v1",
        "modelId": "mock-api",
        "modelUsed": "api",
        "companyId": company_id,
        "target": {"articleId": target, "contentHash": sha256_text(target_content), "content": target_content},
        "citations": [{
            "articleId": cited, "contentHash": sha256_text(source_content),
            "regulationName": "消防管理规定", "articleNumber": "第一条", "title": "检查",
            "content": source_content, "assessmentStatus": "compliant"
        }],
        "evidence": [{
            "id": evidence_id, "articleId": target, "sha256": sha, "fileName": "维修验收记录.pdf",
            "byteSize": bytes.len(), "mimeType": "application/pdf", "note": note, "createdAt": 50
        }],
        "suggestion": {"conclusion": false, "missingInformation": ["需要核对整改是否完成。"], "recommendedActions": ["补充维修验收记录。"]},
        "generatedAt": 100
    });
    let conn = rusqlite::Connection::open(data_path.join("compliance-vault.db")).unwrap();
    conn.execute(
        "INSERT INTO article_evidence (id, company_id, article_id, file_name, storage_name, sha256, byte_size, mime_type, note, created_at)
         VALUES (?1, ?2, ?3, '维修验收记录.pdf', ?4, ?5, ?6, 'application/pdf', ?7, 50)",
        params![evidence_id, company_id, target, format!("{evidence_id}.pdf"), sha, bytes.len() as i64, note],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO reasoning_logs (id, timestamp, target_article_id, target_article_content, model_used, conclusion, confidence, logic_chain, requires_manual_review, user_action, provenance_json)
         VALUES (?1, 100, ?2, ?3, 'api', 'AI建议：不合规（待人工确认）', 0, '[]', 1, NULL, ?4)",
        params![log_id, target, target_content, provenance.to_string()],
    )
    .unwrap();
    drop(conn);

    shell.open_export(ExportPane::Report);
    let report = shell.generate_single_report().unwrap();
    assert!(report.content.contains("附录：来源、附件与AI建议追溯"));
    assert!(report.content.contains("不代表合规概率"));
    assert!(report.content.contains("未处理，待人工复核"));
    assert!(report.content.contains("建议不合规"));
    assert!(report.content.contains("维修验收记录.pdf"));
    assert!(report
        .content
        .contains("合规：1 项；不合规：0 项；不涉及：0 项；未判定：1 项"));
    assert!(!report.content.contains("人工已采纳"));
    assert_eq!(shell.suggestion_lines().len(), 1);
    assert!(!shell.suggestion_lines()[0].counts);
    assert!(shell.suggestion_lines()[0].label.contains("未计入评价"));

    drive_frame(&mut shell, 1200.0, 800.0);
    let painted = shell.painted_lines().join("\n");
    assert!(
        painted.contains("附录：来源、附件与AI建议追溯"),
        "{painted}"
    );
    assert!(painted.contains("本报告仅供内部参考"), "{painted}");
    assert!(painted.contains("不代表合规概率"), "{painted}");

    shell.adopt_suggestion(&log_id).unwrap();
    let adopted = shell.active_report().unwrap();
    assert!(adopted.content.contains("人工已采纳"));
    assert!(adopted
        .content
        .contains("合规：1 项；不合规：1 项；不涉及：0 项；未判定：0 项"));
    assert_eq!(shell.article_status_label(&target), Some("不合规"));
    assert!(shell
        .suggestion_lines()
        .iter()
        .any(|line| line.counts && line.label.contains("已计入评价")));
}

#[test]
fn excel_template_round_trip_from_the_window() {
    let root = sandbox();
    let mut shell = ShellModel::boot(&root).unwrap();
    company(&mut shell, &root);
    let template = root.join("模板.xlsx");
    shell
        .save_import_template_to(&template.display().to_string())
        .unwrap();
    let saved = Workbook::from_bytes(&fs::read(&template).unwrap()).unwrap();
    assert_eq!(
        saved.sheet("法规数据导入模板").unwrap().text(4, 1),
        "法规名称"
    );

    let mut book = Workbook::new();
    let sheet = book.add_sheet("法规数据导入模板");
    for (col, header) in [
        "法规名称",
        "发布机构",
        "发布时间",
        "生效时间",
        "条款编号",
        "条款内容",
        "合规状态",
        "判定方式",
        "备注",
        "不合规描述",
        "整改方案",
    ]
    .iter()
    .enumerate()
    {
        sheet.set_text(4, (col + 1) as u32, *header);
    }
    for (col, value) in [
        "导入法规",
        "测试机构",
        "2024-01-01",
        "2024-02-01",
        "第一条",
        "应当检查。",
        "合规",
        "人工判定",
        "备注甲",
        "",
        "",
    ]
    .iter()
    .enumerate()
    {
        sheet.set_text(5, (col + 1) as u32, *value);
    }
    let filled = root.join("导入.xlsx");
    fs::write(&filled, book.to_bytes().unwrap()).unwrap();
    let summary = shell
        .import_excel_at(&[filled.display().to_string()])
        .unwrap();
    assert!(summary.contains("导入成功"), "{summary}");
    assert!(shell
        .regulations()
        .iter()
        .any(|file| file.name == "导入法规"));
    let data_path = PathBuf::from(shell.active_company().unwrap().data_path);
    let conn = rusqlite::Connection::open(data_path.join("compliance-vault.db")).unwrap();
    let status: String = conn
        .query_row(
            "SELECT assessment_status FROM articles WHERE content = '应当检查。'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    let method: String = conn
        .query_row(
            "SELECT judgment_method FROM articles WHERE content = '应当检查。'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(status, "compliant");
    assert_eq!(method, "manual");

    let again = shell
        .import_excel_at(&[filled.display().to_string()])
        .unwrap();
    assert!(again.contains("跳过"), "{again}");

    shell.create_regulation("台账法规", None).unwrap();
    shell.create_article("第一条", "导出台账条款").unwrap();
    let clauses = root.join("条款.xlsx");
    shell
        .export_current_excel_to(&clauses.display().to_string())
        .unwrap();
    let exported = Workbook::from_bytes(&fs::read(&clauses).unwrap()).unwrap();
    assert!(exported.sheet("台账法规").is_some() || exported.first_sheet().is_some());
}

#[test]
fn vault_sync_writes_regulation_markdown() {
    let root = sandbox();
    let mut shell = ShellModel::boot(&root).unwrap();
    company(&mut shell, &root);
    shell.create_regulation("安全生产法", None).unwrap();
    shell
        .create_article("第一条", "动火作业必须办理许可")
        .unwrap();
    let vault = root.join("vault-out");
    shell
        .set_vault_directory(&vault.display().to_string())
        .unwrap();
    shell.sync_current_regulation().unwrap();
    let regulations = fs::read_dir(vault.join("regulations")).unwrap();
    let mut found = false;
    for entry in regulations {
        let entry = entry.unwrap();
        let text = fs::read_to_string(entry.path()).unwrap();
        if text.contains("安全生产法") && text.contains("动火作业必须办理许可") {
            found = true;
        }
    }
    assert!(found, "Vault 法规 Markdown 没有写出来");
    assert!(vault
        .join("assessments")
        .read_dir()
        .unwrap()
        .next()
        .is_some());
}

#[test]
fn backup_omits_secret_settings_and_rejects_unsafe_paths() {
    let root = sandbox();
    let mut shell = ShellModel::boot(&root).unwrap();
    company(&mut shell, &root);
    shell.create_regulation("备份法规", None).unwrap();
    shell.save_setting("apiKey", "sk-should-not-ship").unwrap();
    shell
        .save_setting("openWeatherMapApiKey", "weather-secret")
        .unwrap();
    shell.save_setting("enterpriseName", "报告企业").unwrap();
    let zip = root.join("企业备份.zip");
    let version = shell.create_backup_at(&zip.display().to_string()).unwrap();
    assert_eq!(version, 2);
    let bytes = fs::read(&zip).unwrap();
    assert!(!bytes
        .windows(b"sk-should-not-ship".len())
        .any(|window| window == b"sk-should-not-ship"));
    assert!(!bytes
        .windows(b"weather-secret".len())
        .any(|window| window == b"weather-secret"));
    let summary = shell.inspect_backup_at(&zip.display().to_string()).unwrap();
    assert!(summary.contains("清单版本 2"), "{summary}");

    let restored = root.join("restored");
    shell
        .restore_backup_at(&zip.display().to_string(), &restored.display().to_string())
        .unwrap();
    let conn = rusqlite::Connection::open(restored.join("compliance-vault.db")).unwrap();
    let api: Option<String> = conn
        .query_row(
            "SELECT value FROM settings WHERE key = 'apiKey'",
            [],
            |row| row.get(0),
        )
        .ok();
    let weather: Option<String> = conn
        .query_row(
            "SELECT value FROM settings WHERE key = 'openWeatherMapApiKey'",
            [],
            |row| row.get(0),
        )
        .ok();
    let name: String = conn
        .query_row(
            "SELECT value FROM settings WHERE key = 'enterpriseName'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert!(api.is_none());
    assert!(weather.is_none());
    assert_eq!(name, "报告企业");

    let traversal =
        shell.export_active_report_to(&root.join("..").join("secret.md").display().to_string());
    assert_eq!(traversal.unwrap_err().code, "INVALID_PATH");
    let nul = format!("{}{}hidden.md", root.display(), '\0');
    let nul_error = shell.create_backup_at(&nul).unwrap_err();
    assert_eq!(nul_error.code, "INVALID_PATH");
    assert!(nul_error.message.contains("非法字符"));

    let link = root.join("escape-link");
    std::os::unix::fs::symlink("/usr", &link).unwrap();
    let escaped = link.join("备份.zip");
    let link_error = shell
        .create_backup_at(&escaped.display().to_string())
        .unwrap_err();
    assert!(
        link_error.code == "PERMISSION_DENIED" || link_error.code == "INVALID_PATH",
        "{} {}",
        link_error.code,
        link_error.message
    );
    assert!(
        link_error.message.contains("符号链接") || link_error.message.contains("超出允许范围"),
        "{}",
        link_error.message
    );
}
