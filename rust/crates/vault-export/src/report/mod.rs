mod generator;
mod snapshot;

pub use generator::{
    generate_enterprise_report, generate_single_regulation_report, render_scope_appendix, render_version_appendix,
    ReportRemediations,
};
pub use snapshot::{
    adopt_reasoning_suggestion, build_compliance_export_snapshot, build_compliance_report_snapshot,
    hash_report_source_text, ComplianceExportSnapshot, ComplianceReportSnapshot, ReportBuildInput, ReportError,
    ReportKind, DB_NOT_READY, FILE_NOT_FOUND, INVALID_PARAMS,
};

#[cfg(test)]
mod tests {
    use super::*;
    use crate::compliance::{get_assessment_status, suggestion_counts_in_evaluation};
    use crate::db::CompanyDb;
    use crate::types::*;
    use crate::util::sha256_text;
    use rusqlite::params;
    use std::collections::HashMap;

    fn article(state: LegacyCompliant, id: &str) -> RegulationArticle {
        let status = match state {
            LegacyCompliant::Yes => Some("compliant".into()),
            LegacyCompliant::No => Some("non_compliant".into()),
            LegacyCompliant::NotApplicable => Some("not_applicable".into()),
            LegacyCompliant::Unset => Some("unassessed".into()),
        };
        RegulationArticle {
            id: id.into(),
            regulation_file_id: "reg".into(),
            article_number: format!("条款{id}"),
            title: String::new(),
            content: "要求".into(),
            assessment_status: status,
            is_compliant: state,
            judgment_method: Some("manual".into()),
            judgment_time: None,
            judgment_confidence: None,
            notes: None,
            non_compliance: None,
            source_anchor: None,
            reasoning: None,
        }
    }

    fn regulation() -> RegulationFile {
        let mut file = RegulationFile::named("reg", "测试法规");
        file.category_name = Some("安全类".into());
        file.compliance_rate = 100.0;
        file.article_count = 999;
        file
    }

    fn enterprise() -> EnterpriseInfo {
        EnterpriseInfo { name: "测试企业".into(), industry: Some("制造业".into()) }
    }

    fn generate(rows: &[RegulationArticle], orders: Option<&ReportRemediations>) -> (String, String) {
        let single = generate_single_regulation_report(&regulation(), rows, &enterprise(), None, orders);
        let enterprise_report = generate_enterprise_report(&[regulation()], rows, &enterprise(), None, orders);
        (single, enterprise_report)
    }

    #[test]
    fn four_state_conclusions_cover_both_reports() {
        let cases: Vec<(Vec<RegulationArticle>, &str, &str)> = vec![
            (vec![], "暂无条款数据", "N/A"),
            (vec![article(LegacyCompliant::NotApplicable, "a")], "全部条款均不适用", "N/A"),
            (vec![article(LegacyCompliant::Unset, "a")], "全部条款未判定", "0.0%"),
            (vec![article(LegacyCompliant::Yes, "a")], "本次纳入且适用的条款评价记录均为合规", "100.0%"),
            (vec![article(LegacyCompliant::Yes, "a"), article(LegacyCompliant::Unset, "b")], "尚有 1 项未判定", "50.0%"),
            (vec![article(LegacyCompliant::No, "a"), article(LegacyCompliant::Unset, "b")], "已确认 1 项不合规", "0.0%"),
            (
                vec![
                    article(LegacyCompliant::Yes, "a"),
                    article(LegacyCompliant::No, "b"),
                    article(LegacyCompliant::NotApplicable, "c"),
                    article(LegacyCompliant::Unset, "d"),
                ],
                "已确认 1 项不合规",
                "33.3%",
            ),
        ];
        for (rows, conclusion, rate) in cases {
            for report in [generate(&rows, None).0, generate(&rows, None).1] {
                assert!(report.contains(conclusion), "{conclusion} missing in {report}");
                assert!(report.contains(rate), "{rate} missing");
                for banned in ["完全合规", "存在重大不合规风险", "未发现实质性违规事件", "已录入系统并完成合规性判定", "无需整改", "各项条款均符合要求"] {
                    assert!(!report.contains(banned), "banned {banned}");
                }
            }
        }
    }

    #[test]
    fn coverage_and_real_remediation_orders() {
        let rows = vec![
            article(LegacyCompliant::Yes, "a"),
            article(LegacyCompliant::No, "b"),
            article(LegacyCompliant::NotApplicable, "c"),
            article(LegacyCompliant::Unset, "d"),
        ];
        for report in [generate(&rows, None).0, generate(&rows, None).1] {
            assert!(report.contains("评价覆盖率：75.0%（已评价 3 项 / 总条款 4 项"));
            assert!(report.contains("合规率：33.3%（合规 1 项 / 适用口径 3 项，分母包含未判定条款）"));
            assert!(report.contains("条款d（ID d）：补充资料并完成人工评价"));
            assert!(report.contains("待跟进：尚无关联整改工单"));
        }
        let mut orders = HashMap::new();
        orders.insert("a".into(), vec![RemediationRef { id: "order-1".into(), title: "整改任务".into(), status: "in_progress".into() }]);
        let only = vec![article(LegacyCompliant::No, "a")];
        for report in [generate(&only, Some(&orders)).0, generate(&only, Some(&orders)).1] {
            assert!(report.contains("整改工单 order-1：整改任务（状态：整改中）"));
            assert!(!report.contains("尚无关联整改工单"));
        }
        for report in [generate(&only, None).0, generate(&only, None).1] {
            assert!(!report.contains("状态：in_progress"));
        }
    }

    #[test]
    fn enterprise_rows_use_live_articles() {
        let report = generate_enterprise_report(&[regulation()], &[article(LegacyCompliant::Unset, "a")], &enterprise(), None, None);
        assert!(report.contains("| 安全类 | 测试法规 | 全部条款未判定，尚不能形成合规结论 |"));
        assert!(report.contains("| 测试法规 | - | - | 1 | 0.0% |"));
        let without_clock = report.lines().filter(|line| !line.starts_with("generatedTime:")).collect::<Vec<_>>().join("\n");
        assert!(!without_clock.contains("999"));
        assert!(!report.contains("红灯"));
    }

    #[test]
    fn only_accepted_ai_records_enter_the_evaluation() {
        let root = std::env::temp_dir().join(format!("cv-report-{}", crate::util::new_uuid()));
        let db = CompanyDb::create(&root).unwrap();
        let company = "report-snapshot-company";
        let file_id = "report-file";
        db.seed_company(company, "报告测试企业", "制造业").unwrap();
        db.conn().execute(
            "INSERT INTO regulation_files (id, file_name, file_type, upload_time, regulation_name, publish_org, publish_date, effective_date)
             VALUES (?1, '消防管理规定.pdf', 'pdf', 1, '消防管理规定', '测试发布机构', '', '')",
            [file_id],
        ).unwrap();
        let articles = [
            ("report-compliant", "第一条", "检查", "每月检查消防设施。", Some("compliant"), Some(1_i64), "manual", Some(1_i64), None),
            ("report-noncompliant", "第二条", "记录", "应保存检查记录。", Some("non_compliant"), Some(0), "auto", Some(2), Some(75_f64)),
            ("report-na", "第三条", "适用性", "仅用于适用场所。", Some("not_applicable"), None, "manual", Some(3), None),
            ("report-unassessed", "第四条", "整改", "企业应当完成消防设施维修并留存验收记录。", Some("unassessed"), None, "manual", None, None),
        ];
        for (id, number, title, content, status, legacy, method, time, confidence) in articles {
            db.conn().execute(
                "INSERT INTO articles (id, regulation_file_id, article_number, title, content, assessment_status, is_compliant, judgment_method, judgment_time, judgment_confidence, source_anchor)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
                params![id, file_id, number, title, content, status, legacy, method, time, confidence,
                    if id == "report-unassessed" { Some(r#"{"kind":"pdf","pageStart":12,"pageEnd":13,"textStart":42,"textEnd":72}"#) } else { None }],
            ).unwrap();
        }
        let evidence_id = crate::util::new_uuid();
        let bytes = "test attachment bytes".as_bytes();
        let sha = crate::util::sha256_hex(bytes);
        let storage = format!("{evidence_id}.pdf");
        std::fs::create_dir_all(root.join("evidence")).unwrap();
        std::fs::write(root.join("evidence").join(&storage), bytes).unwrap();
        let note = "9月维修验收记录待复核";
        db.conn().execute(
            "INSERT INTO article_evidence (id, company_id, article_id, file_name, storage_name, sha256, byte_size, mime_type, note, created_at)
             VALUES (?1, ?2, 'report-unassessed', '维修验收记录.pdf', ?3, ?4, ?5, 'application/pdf', ?6, 50)",
            params![evidence_id, company, storage, sha, bytes.len() as i64, note],
        ).unwrap();
        let target_content = "企业应当完成消防设施维修并留存验收记录。";
        let source_content = "每月检查消防设施。";
        let log_id = crate::util::new_uuid();
        let provenance = serde_json::json!({
            "version": 1,
            "promptVersion": "grounded-compliance-v1",
            "modelId": "mock-api",
            "modelUsed": "api",
            "companyId": company,
            "target": {"articleId": "report-unassessed", "contentHash": sha256_text(target_content), "content": target_content},
            "citations": [{
                "articleId": "report-compliant", "contentHash": sha256_text(source_content),
                "regulationName": "消防管理规定", "articleNumber": "第一条", "title": "检查",
                "content": source_content, "assessmentStatus": "compliant", "textScore": 66
            }],
            "evidence": [{
                "id": evidence_id, "articleId": "report-unassessed", "sha256": sha, "fileName": "维修验收记录.pdf",
                "byteSize": bytes.len(), "mimeType": "application/pdf", "note": note,
                "noteSource": "manual-attachment-note", "createdAt": 50
            }],
            "suggestion": {"conclusion": false, "missingInformation": ["需要核对整改是否完成。"], "recommendedActions": ["补充维修验收记录。"]},
            "generatedAt": 100,
            "inputScope": {"candidateArticleIds": ["report-compliant"], "evidenceIds": [evidence_id], "externalProvider": true}
        });
        db.conn().execute(
            "INSERT INTO reasoning_logs (id, timestamp, target_article_id, target_article_content, model_used, conclusion, confidence, logic_chain, requires_manual_review, user_action, provenance_json)
             VALUES (?1, 100, 'report-unassessed', ?2, 'api', 'AI建议：不合规（待人工确认）', 0, '[]', 1, NULL, ?3)",
            params![log_id, target_content, provenance.to_string()],
        ).unwrap();
        let info = EnterpriseInfo { name: "报告测试企业".into(), industry: Some("制造业".into()) };
        let single = build_compliance_report_snapshot(db.conn(), ReportBuildInput {
            company_id: company, kind: ReportKind::Single, regulation_file_id: Some(file_id),
            file_ids: None, scope: None, enterprise: info.clone(),
        }).unwrap();
        let enterprise = build_compliance_report_snapshot(db.conn(), ReportBuildInput {
            company_id: company, kind: ReportKind::Enterprise, regulation_file_id: None,
            file_ids: None, scope: None, enterprise: info.clone(),
        }).unwrap();
        for report in [&single.content, &enterprise.content] {
            assert!(report.contains("合规：1 项；不合规：1 项；不涉及：1 项；未判定：1 项"));
            assert!(report.contains("自动判定：1 项；人工判定：2 项"));
            assert!(report.contains("report-unassessed"));
            assert!(report.contains("第 12-13 页"));
            assert!(report.contains("维修验收记录.pdf"));
            assert!(report.contains(&sha));
            assert!(report.contains("9月维修验收记录待复核"));
            assert!(report.contains("未处理，待人工复核"));
            assert!(report.contains("需要核对整改是否完成"));
            assert!(report.contains("建议不合规"));
            assert!(report.contains("不代表合规概率"));
            assert!(!suggestion_counts_in_evaluation(single.context.suggestions[0].user_action.as_deref()));
        }
        assert_eq!(single.context.suggestions.len(), 1);
        assert_eq!(single.files[0].article_count, 4);
        assert_eq!(single.files[0].compliant_count, 1);
        assert_eq!(single.files[0].non_compliant_count, 1);
        assert_eq!(single.files[0].not_applicable_count, 1);
        assert_eq!(single.files[0].unjudged_count, 1);
        assert_eq!(single.files[0].auto_judged_count, 1);
        assert_eq!(single.files[0].manual_judged_count, 2);
        assert!((single.files[0].compliance_rate - 100.0 / 3.0).abs() < 1e-9);

        let export = build_compliance_export_snapshot(db.conn(), company, Some(&[file_id.into()])).unwrap();
        assert_eq!(export.files.iter().map(|f| f.id.as_str()).collect::<Vec<_>>(), vec![file_id]);
        assert_eq!(export.articles.len(), 4);
        assert_eq!(export.articles_by_file_id[file_id].len(), 4);
        assert_eq!(export.context.evidence[0].id, evidence_id);
        let err = build_compliance_export_snapshot(db.conn(), "another-company", None).unwrap_err();
        assert!(err.message.contains("不属于活动企业"));

        let adopted = adopt_reasoning_suggestion(db.conn(), &root, &log_id).unwrap();
        assert_eq!(get_assessment_status(&adopted), AssessmentStatus::NonCompliant);
        assert_eq!(adopted.judgment_method.as_deref(), Some("manual"));
        let accepted = build_compliance_report_snapshot(db.conn(), ReportBuildInput {
            company_id: company, kind: ReportKind::Single, regulation_file_id: Some(file_id),
            file_ids: None, scope: None, enterprise: info,
        }).unwrap();
        assert_eq!(accepted.context.suggestions[0].user_action.as_deref(), Some("accepted"));
        assert!(suggestion_counts_in_evaluation(accepted.context.suggestions[0].user_action.as_deref()));
        assert!(accepted.content.contains("人工已采纳"));
        assert!(accepted.content.contains("合规：1 项；不合规：2 项；不涉及：1 项；未判定：0 项。"));
        let _ = std::fs::remove_dir_all(&root);
    }
}
