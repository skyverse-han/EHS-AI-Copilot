mod export;
mod import;
mod xlsx;

pub use export::{
    format_source_anchor, generate_all_files_with_clauses_excel, generate_excel_buffer, generate_file_with_clauses_excel,
    generate_import_template, generate_inventory_excel,
};
pub use import::{import_excel_bytes, import_excel_template, parse_workbook_rows, ImportError, ImportRegulationResult, ImportResult, ParsedRow};
pub use xlsx::{Cell, Sheet, Workbook};

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::CompanyDb;
    use crate::types::*;
    use crate::util::new_uuid;

    fn sample() -> (RegulationFile, Vec<RegulationArticle>, GroundingContext) {
        let file = RegulationFile {
            id: "excel-file".into(),
            file_name: "消防规定.pdf".into(),
            file_type: "pdf".into(),
            upload_time: 1,
            regulation_name: "消防规定".into(),
            publish_org: Some("测试机构".into()),
            publish_date: Some(String::new()),
            effective_date: Some(String::new()),
            category_name: None,
            article_count: 4,
            compliant_count: 0,
            non_compliant_count: 0,
            not_applicable_count: 0,
            unjudged_count: 0,
            auto_judged_count: 0,
            manual_judged_count: 0,
            compliance_rate: 0.0,
        };
        let articles = vec![
            article("excel-compliant", "第一条", "检查设施。", Some("compliant"), LegacyCompliant::Yes, "manual", Some(10), None, Some(SourceAnchor::Pdf { page_start: 1, page_end: 1, text_start: 0, text_end: 20 })),
            article("excel-noncompliant", "第二条", "留存记录。", Some("non_compliant"), LegacyCompliant::No, "auto", Some(11), Some(81.0), None),
            article("excel-na", "第三条", "适用规定。", Some("not_applicable"), LegacyCompliant::NotApplicable, "manual", Some(12), None, None),
            article("excel-unassessed", "第四条", "完成整改。", Some("unassessed"), LegacyCompliant::Unset, "manual", None, None, Some(SourceAnchor::Docx { paragraph_start: 3, paragraph_end: 4, text_start: 40, text_end: 55 })),
        ];
        let context = GroundingContext {
            evidence: vec![GroundingEvidence {
                id: "excel-evidence".into(),
                article_id: "excel-unassessed".into(),
                regulation_file_id: file.id.clone(),
                regulation_name: file.regulation_name.clone(),
                article_number: "第四条".into(),
                source_anchor: None,
                file_name: "验收记录.pdf".into(),
                sha256: "a".repeat(64),
                byte_size: 1024,
                note: "待现场复核".into(),
                created_at: 100,
            }],
            suggestions: vec![GroundingSuggestion {
                log_id: "excel-log".into(),
                target_article_id: "excel-unassessed".into(),
                target_regulation_name: file.regulation_name.clone(),
                target_article_number: "第四条".into(),
                conclusion: Some(false),
                citations: vec![GroundingCitation {
                    article_id: "excel-compliant".into(),
                    content_hash: "b".repeat(64),
                    regulation_name: file.regulation_name.clone(),
                    article_number: "第一条".into(),
                    source_anchor: articles[0].source_anchor.clone(),
                }],
                evidence_ids: vec!["excel-evidence".into()],
                missing_information: vec!["缺少整改照片".into()],
                recommended_actions: vec!["补充现场复核".into()],
                model_id: "mock-api".into(),
                model_used: "api".into(),
                generated_at: 101,
                user_action: None,
            }],
            omitted_suggestion_count: 0,
        };
        (file, articles, context)
    }

    fn article(id: &str, number: &str, content: &str, status: Option<&str>, legacy: LegacyCompliant, method: &str, time: Option<i64>, confidence: Option<f64>, anchor: Option<SourceAnchor>) -> RegulationArticle {
        RegulationArticle {
            id: id.into(),
            regulation_file_id: "excel-file".into(),
            article_number: number.into(),
            title: String::new(),
            content: content.into(),
            assessment_status: status.map(str::to_string),
            is_compliant: legacy,
            judgment_method: Some(method.into()),
            judgment_time: time,
            judgment_confidence: confidence,
            notes: None,
            non_compliance: None,
            source_anchor: anchor,
            reasoning: None,
        }
    }

    #[test]
    fn writes_four_state_counts_and_traceability() {
        let (file, articles, context) = sample();
        let bytes = generate_excel_buffer(&file, &articles, Some(&context)).unwrap();
        let book = Workbook::from_bytes(&bytes).unwrap();
        let clauses = book.sheet("消防规定").unwrap();
        assert_eq!((9..=12).map(|row| clauses.text(row, 3)).collect::<Vec<_>>(), vec!["合规", "不合规", "不涉及", "未判定"]);
        assert_eq!((9..=12).map(|row| clauses.text(row, 4)).collect::<Vec<_>>(), vec!["人工判定", "自动判定", "不涉及", "未判定"]);
        assert_eq!(clauses.text(9, 12), "excel-compliant");
        assert!(clauses.text(9, 13).contains("PDF 第 1 页"));
        let stats = book.sheet("判定统计").unwrap();
        let mut values = std::collections::HashMap::new();
        for row in 2..=stats.row_count() {
            values.insert(stats.text(row, 1), stats.text(row, 2));
        }
        assert_eq!(values.get("条款总数").map(String::as_str), Some("4"));
        assert_eq!(values.get("合规").map(String::as_str), Some("1"));
        assert_eq!(values.get("不合规").map(String::as_str), Some("1"));
        assert_eq!(values.get("不涉及").map(String::as_str), Some("1"));
        assert_eq!(values.get("未判定").map(String::as_str), Some("1"));
        assert_eq!(values.get("自动判定").map(String::as_str), Some("1"));
        assert_eq!(values.get("人工判定").map(String::as_str), Some("2"));
        assert_eq!(values.get("综合合规率").map(String::as_str), Some("33.3%"));
        let trace = book.sheet("来源与AI建议").unwrap().joined_text();
        for needle in ["验收记录.pdf", &"a".repeat(64), "待现场复核", &"b".repeat(64), "AI候选建议", "建议不等于最终评价", "excel-compliant"] {
            assert!(trace.contains(needle), "missing {needle}");
        }
    }

    #[test]
    fn template_round_trip_keeps_manual_status() {
        let mut book = Workbook::new();
        let sheet = book.add_sheet("法规数据导入模板");
        for (col, header) in ["法规名称", "发布机构", "发布时间", "生效时间", "条款编号", "条款内容", "合规状态", "判定方式", "备注", "不合规描述", "整改方案"].iter().enumerate() {
            sheet.set_text(4, (col + 1) as u32, *header);
        }
        let values = ["导入法规", "测试机构", "2024-01-01", "2024-02-01", "第一条", "应当检查。", "合规", "人工判定", "备注甲", "", ""];
        for (col, value) in values.iter().enumerate() {
            sheet.set_text(5, (col + 1) as u32, *value);
        }
        let root = std::env::temp_dir().join(format!("cv-excel-{}", new_uuid()));
        let db = CompanyDb::create(&root).unwrap();
        db.seed_company("excel-co", "导入企业", "制造业").unwrap();
        let result = import_excel_bytes(db.conn(), &book.to_bytes().unwrap());
        assert_eq!(result.success_count, 1);
        assert!(result.errors.is_empty(), "{:?}", result.errors);
        let name: String = db.conn().query_row("SELECT regulation_name FROM regulation_files", [], |row| row.get(0)).unwrap();
        let status: String = db.conn().query_row("SELECT assessment_status FROM articles", [], |row| row.get(0)).unwrap();
        let method: String = db.conn().query_row("SELECT judgment_method FROM articles", [], |row| row.get(0)).unwrap();
        let content: String = db.conn().query_row("SELECT content FROM articles", [], |row| row.get(0)).unwrap();
        assert_eq!(name, "导入法规");
        assert_eq!(status, "compliant");
        assert_eq!(method, "manual");
        assert_eq!(content, "应当检查。");
        let again = import_excel_bytes(db.conn(), &book.to_bytes().unwrap());
        assert_eq!(again.skip_count, 1);
        assert_eq!(again.regulations[0].reason.as_deref(), Some("法规名称已存在"));
        let _ = std::fs::remove_dir_all(root);
    }
}
