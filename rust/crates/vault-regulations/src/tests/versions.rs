use rusqlite::params;

use super::fixture::{insert_article, insert_file, open};
use crate::{
    get_regulation_version_change, get_regulation_version_comparison,
    get_regulation_version_metadata, get_regulation_version_overview, link_regulation_versions,
    preview_regulation_scope_on, regulation_scope_needs_reason, resolve_regulation_scope_on,
    set_regulation_version_review, update_regulation_version_metadata, ChangeKind, Disposition,
    ErrorCode, LegalStatus, LinkRegulationVersionsInput, RegulationScopeInput, ReviewStatus,
    SetRegulationVersionReviewInput, UpdateRegulationVersionMetadataInput,
};

const OLD_TEXT: &str = "开展设备检修前，应当切断电源。";
const NEW_TEXT: &str = "开展设备检修前，应当切断电源、加锁并验电。";
const TODAY: &str = "2026-12-21";
const COMPANY: &str = "/tmp/versions";

fn link(
    conn: &mut rusqlite::Connection,
    older: &str,
    newer: &str,
    older_label: Option<&str>,
    newer_label: Option<&str>,
) -> crate::RegulationVersionComparison {
    link_regulation_versions(
        conn,
        &LinkRegulationVersionsInput {
            older_file_id: older.to_string(),
            newer_file_id: newer.to_string(),
            older_label: older_label.map(str::to_string),
            newer_label: newer_label.map(str::to_string),
        },
    )
    .expect("link")
}

#[test]
fn links_reviews_metadata_and_classifies_the_version_pair_by_as_of_date() {
    let mut conn = open();
    insert_file(
        &conn,
        "old",
        Some("2022-02-01"),
        None,
        "in_force",
        None,
        Some("2022-01-01"),
        10,
    );
    insert_file(
        &conn,
        "new",
        Some("2026-02-01"),
        None,
        "in_force",
        None,
        Some("2026-01-01"),
        20,
    );
    insert_article(&conn, "old-1", "old", "第一条", OLD_TEXT, "compliant");
    insert_article(
        &conn,
        "old-2",
        "old",
        "第二条",
        "应记录检修情况。",
        "unassessed",
    );
    insert_article(
        &conn,
        "old-3",
        "old",
        "第三条",
        "旧版记录要求。",
        "unassessed",
    );
    insert_article(&conn, "new-1", "new", "第一条", NEW_TEXT, "unassessed");
    insert_article(
        &conn,
        "new-2",
        "new",
        "第二条",
        "应记录检修情况。",
        "unassessed",
    );
    insert_article(
        &conn,
        "new-3",
        "new",
        "第四条",
        "完成后核对作业区域。",
        "unassessed",
    );
    conn.execute(
        "INSERT INTO st_training_jobs(id, created_at, updated_at, input, stage, status, stage2_output)
         VALUES ('training-1', 1, 1, ?1, 2, 'paused', ?2)",
        params![
            r#"{"topic":"检修断电培训","audience":"operator","duration":30}"#,
            format!(r#"{{"regulations":[{{"name":"合成设备检修规程","article":"第一条","summary":"{OLD_TEXT}","articleId":"old-1","contentHash":"abc"}}],"accidentCases":[],"standards":[],"structureNotes":[]}}"#),
        ],
    )
    .unwrap();

    let comparison = link(&mut conn, "old", "new", Some("2022 版"), Some("2026 版"));
    assert_eq!(comparison.unchanged_count, 1);
    assert_eq!(comparison.change_count, 3);
    assert_eq!(comparison.pending_count, 3);
    let again = link(&mut conn, "old", "new", Some("忽略"), Some("忽略"));
    assert_eq!(again.id, comparison.id);

    let detail = get_regulation_version_comparison(&conn, &comparison.id).unwrap();
    let mut kinds = detail
        .changes
        .iter()
        .map(|change| change.kind.as_str().to_string())
        .collect::<Vec<_>>();
    kinds.sort();
    assert_eq!(kinds, ["added", "changed", "removed"]);
    let changed = detail
        .changes
        .iter()
        .find(|change| change.kind == ChangeKind::Changed)
        .unwrap();
    let affected = get_regulation_version_change(&conn, &changed.id).unwrap();
    assert_eq!(affected.before[0].content, OLD_TEXT);
    assert_eq!(affected.after[0].content, NEW_TEXT);
    assert!(affected
        .impacts
        .iter()
        .any(|item| item.kind == "assessment" && item.article_id == "old-1"));
    assert!(affected.impacts.iter().any(|item| item.kind == "training"
        && item.entity_id == "training-1"
        && item.title == "检修断电培训"));

    let saved = set_regulation_version_review(
        &conn,
        &SetRegulationVersionReviewInput {
            change_id: changed.id.clone(),
            status: ReviewStatus::Reviewed,
            note: "  已核对新增加锁和验电要求，安排更新培训。  ".to_string(),
        },
    )
    .unwrap();
    assert_eq!(saved.status, ReviewStatus::Reviewed);
    assert_eq!(saved.note, "已核对新增加锁和验电要求，安排更新培训。");
    assert!(saved.reviewed_at.is_some());
    let reread = get_regulation_version_change(&conn, &changed.id).unwrap();
    assert_eq!(reread.change.status, ReviewStatus::Reviewed);
    assert_eq!(reread.change.note, saved.note);
    let pending = set_regulation_version_review(
        &conn,
        &SetRegulationVersionReviewInput {
            change_id: changed.id.clone(),
            status: ReviewStatus::Pending,
            note: "重新打开".to_string(),
        },
    )
    .unwrap();
    assert_eq!(pending.status, ReviewStatus::Pending);
    assert_eq!(pending.reviewed_at, None);
    set_regulation_version_review(
        &conn,
        &SetRegulationVersionReviewInput {
            change_id: changed.id.clone(),
            status: ReviewStatus::Reviewed,
            note: "已核对新增加锁和验电要求，安排更新培训。".to_string(),
        },
    )
    .unwrap();

    let newer = update_regulation_version_metadata(
        &conn,
        &UpdateRegulationVersionMetadataInput {
            file_id: "new".to_string(),
            label: "2026 版".to_string(),
            legal_status: LegalStatus::InForce,
            expires_on: None,
            document_number: Some("检修规程〔2026〕1号".to_string()),
            jurisdiction: None,
        },
    )
    .unwrap();
    assert_eq!(
        newer.document_number.as_deref(),
        Some("检修规程〔2026〕1号")
    );
    assert_eq!(newer.legal_status, LegalStatus::InForce);
    assert_eq!(newer.legal_status.label(), "有效");
    assert!(newer.is_latest);
    update_regulation_version_metadata(
        &conn,
        &UpdateRegulationVersionMetadataInput {
            file_id: "old".to_string(),
            label: "2022 版".to_string(),
            legal_status: LegalStatus::Superseded,
            expires_on: Some("2026-02-01".to_string()),
            document_number: None,
            jurisdiction: None,
        },
    )
    .unwrap();
    let older = get_regulation_version_metadata(&conn, "old")
        .unwrap()
        .unwrap();
    assert!(!older.is_latest);
    assert_eq!(older.legal_status.label(), "已被替代");
    assert_eq!(older.expires_on.as_deref(), Some("2026-02-01"));

    let delete_old = conn.execute("DELETE FROM regulation_files WHERE id = 'old'", []);
    assert!(delete_old.is_err());
    let old_status: String = conn
        .query_row(
            "SELECT assessment_status FROM articles WHERE id = 'old-1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    let new_status: String = conn
        .query_row(
            "SELECT assessment_status FROM articles WHERE id = 'new-1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(old_status, "compliant");
    assert_eq!(new_status, "unassessed");

    let current = preview_regulation_scope_on(&conn, COMPANY, "2026-03-02", TODAY).unwrap();
    assert_eq!(find(&current, "new").disposition, Disposition::Recommended);
    assert_eq!(find(&current, "new").disposition.label(), "建议纳入");
    assert_eq!(
        find(&current, "new").document_number.as_deref(),
        Some("检修规程〔2026〕1号")
    );
    assert_eq!(find(&current, "old").disposition, Disposition::Excluded);
    assert_eq!(find(&current, "old").explanation, "基准日已到达失效日期");
    assert_eq!(find(&current, "old").disposition.label(), "建议排除");

    let historical = preview_regulation_scope_on(&conn, COMPANY, "2025-12-31", TODAY).unwrap();
    assert_eq!(
        find(&historical, "old").disposition,
        Disposition::Recommended
    );
    assert_eq!(find(&historical, "old").disposition.label(), "建议纳入");
    assert_eq!(find(&historical, "new").disposition, Disposition::Excluded);
    assert_eq!(find(&historical, "new").explanation, "基准日早于发布日期");
    assert_eq!(find(&historical, "new").disposition.label(), "建议排除");
    let before_effective =
        preview_regulation_scope_on(&conn, COMPANY, "2026-01-15", TODAY).unwrap();
    assert_eq!(
        find(&before_effective, "new").disposition,
        Disposition::Excluded
    );
    assert_eq!(find(&before_effective, "new").explanation, "基准日尚未生效");
    assert_eq!(
        find(&before_effective, "old").disposition,
        Disposition::Recommended
    );

    let transition = preview_regulation_scope_on(&conn, COMPANY, "2026-03-01", TODAY).unwrap();
    assert_eq!(
        find(&transition, "new").disposition,
        Disposition::Recommended
    );
    assert_eq!(find(&transition, "old").disposition, Disposition::Excluded);
    let both = vec!["old".to_string(), "new".to_string()];
    assert!(regulation_scope_needs_reason(&[
        find(&transition, "old").clone(),
        find(&transition, "new").clone()
    ]));
    let denied = resolve_regulation_scope_on(
        &conn,
        COMPANY,
        &RegulationScopeInput {
            as_of: transition.as_of.clone(),
            file_ids: both.clone(),
            revision: transition.revision.clone(),
            reason: None,
        },
        TODAY,
    )
    .unwrap_err();
    assert_eq!(denied.code, ErrorCode::ConfirmationRequired);
    assert!(denied.message.contains("依据"));
    let accepted = resolve_regulation_scope_on(
        &conn,
        COMPANY,
        &RegulationScopeInput {
            as_of: transition.as_of.clone(),
            file_ids: both,
            revision: transition.revision.clone(),
            reason: Some("  核对过渡安排，保留旧规程作为本次比较依据。  ".to_string()),
        },
        TODAY,
    )
    .unwrap();
    assert_eq!(
        accepted.reason.as_deref(),
        Some("核对过渡安排，保留旧规程作为本次比较依据。")
    );
    assert_eq!(
        accepted
            .files
            .iter()
            .map(|file| file.file_id.as_str())
            .collect::<Vec<_>>(),
        ["old", "new"]
    );
    let only_new = resolve_regulation_scope_on(
        &conn,
        COMPANY,
        &RegulationScopeInput {
            as_of: transition.as_of.clone(),
            file_ids: vec!["new".to_string()],
            revision: transition.revision.clone(),
            reason: None,
        },
        TODAY,
    )
    .unwrap();
    assert_eq!(only_new.files.len(), 1);
    assert_eq!(only_new.reason, None);
}

fn find<'a>(
    preview: &'a crate::RegulationScopePreview,
    id: &str,
) -> &'a crate::RegulationScopeEntry {
    preview
        .entries
        .iter()
        .find(|entry| entry.file_id == id)
        .unwrap()
}

#[test]
fn citation_impact_includes_the_training_task_name() {
    let mut conn = open();
    insert_file(
        &conn,
        "old",
        Some("2022-02-01"),
        None,
        "in_force",
        None,
        Some("2022-01-01"),
        10,
    );
    insert_file(
        &conn,
        "new",
        Some("2026-02-01"),
        None,
        "in_force",
        None,
        Some("2026-01-01"),
        20,
    );
    insert_article(&conn, "old-1", "old", "第一条", OLD_TEXT, "compliant");
    insert_article(&conn, "new-1", "new", "第一条", NEW_TEXT, "unassessed");
    conn.execute(
        "INSERT INTO st_training_jobs(id, created_at, updated_at, input, stage, status, stage2_output)
         VALUES ('training-1', 1, 1, ?1, 2, 'paused', ?2)",
        params![
            r#"{"topic":"检修断电培训","audience":"operator","duration":30}"#,
            format!(r#"{{"regulations":[{{"name":"合成设备检修规程","article":"第一条","summary":"{OLD_TEXT}","articleId":"old-1","contentHash":"abc"}}],"accidentCases":[],"standards":[],"structureNotes":[]}}"#),
        ],
    )
    .unwrap();

    let comparison = link(&mut conn, "old", "new", Some("2022 版"), Some("2026 版"));
    let detail = get_regulation_version_comparison(&conn, &comparison.id).unwrap();
    let changed = detail
        .changes
        .iter()
        .find(|change| change.kind == ChangeKind::Changed)
        .unwrap();
    let affected = get_regulation_version_change(&conn, &changed.id).unwrap();
    let training = affected
        .impacts
        .iter()
        .find(|item| item.kind == "training")
        .expect("training impact");
    assert_eq!(training.entity_id, "training-1");
    assert_eq!(training.title, "检修断电培训");
    assert_eq!(training.article_id, "old-1");
}

#[test]
fn diff_ignores_width_and_spacing_and_marks_ambiguous_numbers() {
    let mut conn = open();
    insert_file(
        &conn,
        "old",
        Some("2020-01-01"),
        None,
        "in_force",
        None,
        Some("2020-01-01"),
        1,
    );
    insert_file(
        &conn,
        "new",
        Some("2021-01-01"),
        None,
        "in_force",
        None,
        Some("2021-01-01"),
        2,
    );
    insert_article(
        &conn,
        "o1",
        "old",
        "第 一条",
        "切断电源，验电",
        "unassessed",
    );
    insert_article(&conn, "o2", "old", "第二条", "hello, world", "unassessed");
    insert_article(&conn, "o3", "old", "  ", "空编号", "unassessed");
    insert_article(&conn, "o4", "old", "第五条", "重复甲", "unassessed");
    insert_article(&conn, "o5", "old", "第五条", "重复乙", "unassessed");
    insert_article(&conn, "n1", "new", "第一条", "切断电源,验电", "unassessed");
    insert_article(&conn, "n2", "new", "第二条", "hello，world", "unassessed");
    insert_article(&conn, "n3", "new", "（ 1 ）", "全角编号", "compliant");
    insert_article(&conn, "n4", "new", "(1)", "半角编号", "unassessed");
    let comparison = link(&mut conn, "old", "new", None, None);
    let detail = get_regulation_version_comparison(&conn, &comparison.id).unwrap();
    let kinds = detail
        .changes
        .iter()
        .map(|change| change.kind)
        .collect::<Vec<_>>();
    assert!(kinds.contains(&ChangeKind::Ambiguous));
    assert!(!kinds.contains(&ChangeKind::Changed));
    assert_eq!(comparison.unchanged_count, 2);
    let metadata = get_regulation_version_metadata(&conn, "old")
        .unwrap()
        .unwrap();
    assert_eq!(metadata.label, "第 1 版");
    assert_eq!(
        get_regulation_version_metadata(&conn, "new")
            .unwrap()
            .unwrap()
            .label,
        "第 2 版"
    );
}

#[test]
fn collects_reasoning_risk_measure_and_skips_invalid_json() {
    let mut conn = open();
    insert_file(
        &conn,
        "old",
        Some("2020-01-01"),
        None,
        "in_force",
        None,
        Some("2020-01-01"),
        1,
    );
    insert_file(
        &conn,
        "new",
        Some("2021-01-01"),
        None,
        "in_force",
        None,
        Some("2021-01-01"),
        2,
    );
    insert_article(&conn, "clause", "old", "第一条", "旧要求", "not_applicable");
    insert_article(&conn, "next", "new", "第一条", "新要求", "unassessed");
    conn.execute(
        "INSERT INTO reasoning_logs(id, timestamp, target_article_id, model_used, matched_articles) VALUES ('log-1', 1, 'clause', 'test', 'not-json')",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO dp_risk_items(id, company_id, hazard_source) VALUES (4, 1, '电源未隔离')",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO risk_candidate_adoptions(candidate_id, company_id, risk_id, citations_json) VALUES ('cand-1', '1', 4, ?1)",
        params![r#"[{"articleId":"clause"},"ignore-me"]"#],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO dp_control_measures(id, risk_item_id, content) VALUES (7, 4, '上锁挂牌')",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO risk_followup_adoptions(candidate_id, company_id, kind, risk_id, item_id, citations_json) VALUES ('follow-1', '1', 'control', 4, 7, ?1)",
        params![r#"[{"articleId":"clause"}]"#],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO st_training_jobs(id, created_at, updated_at, input, stage2_output) VALUES ('blank-topic', 1, 1, '{}', '[]'), ('bad-json', 1, 1, '{', '{')",
        [],
    )
    .unwrap();
    let comparison = link(&mut conn, "old", "new", None, None);
    let detail = get_regulation_version_comparison(&conn, &comparison.id).unwrap();
    let changed = detail
        .changes
        .iter()
        .find(|change| change.kind == ChangeKind::Changed)
        .unwrap();
    let impacts = get_regulation_version_change(&conn, &changed.id)
        .unwrap()
        .impacts;
    let kinds = impacts
        .iter()
        .map(|item| item.kind.as_str())
        .collect::<Vec<_>>();
    assert_eq!(kinds, ["assessment", "measure", "reasoning", "risk"]);
    assert_eq!(impacts[0].title, "第一条");
    assert_eq!(impacts[1].entity_id, "7");
    assert_eq!(impacts[1].title, "上锁挂牌");
    assert_eq!(impacts[2].entity_id, "log-1");
    assert_eq!(impacts[2].title, "第一条");
    assert_eq!(impacts[3].entity_id, "4");
    assert_eq!(impacts[3].title, "电源未隔离");
}

#[test]
fn rejects_invalid_links_and_keeps_series_order() {
    let mut conn = open();
    insert_file(
        &conn,
        "a",
        Some("2020-01-01"),
        None,
        "in_force",
        None,
        Some("2020-01-01"),
        30,
    );
    insert_file(
        &conn,
        "b",
        Some("2021-01-01"),
        None,
        "in_force",
        None,
        Some("2021-01-01"),
        20,
    );
    insert_file(
        &conn,
        "c",
        Some("2022-01-01"),
        None,
        "in_force",
        None,
        Some("2022-01-01"),
        10,
    );
    insert_file(
        &conn,
        "loose",
        Some("2020-01-01"),
        None,
        "in_force",
        None,
        Some("2020-01-01"),
        5,
    );
    let same = link_regulation_versions(
        &mut conn,
        &LinkRegulationVersionsInput {
            older_file_id: " a ".to_string(),
            newer_file_id: "a".to_string(),
            older_label: None,
            newer_label: None,
        },
    )
    .unwrap_err();
    assert_eq!(same.code, ErrorCode::InvalidParams);
    assert_eq!(same.message, "请选择两份不同的法规");
    let missing = link_regulation_versions(
        &mut conn,
        &LinkRegulationVersionsInput {
            older_file_id: "a".to_string(),
            newer_file_id: "missing".to_string(),
            older_label: None,
            newer_label: None,
        },
    )
    .unwrap_err();
    assert_eq!(missing.code, ErrorCode::FileNotFound);
    assert_eq!(missing.message, "未找到所选法规");
    let first = link(&mut conn, "a", "b", None, None);
    let second = link(&mut conn, "b", "c", None, None);
    let not_latest = link_regulation_versions(
        &mut conn,
        &LinkRegulationVersionsInput {
            older_file_id: "a".to_string(),
            newer_file_id: "loose".to_string(),
            older_label: None,
            newer_label: None,
        },
    )
    .unwrap_err();
    assert_eq!(not_latest.message, "请选择版本系列中最新的成员作为旧版");
    let already = link_regulation_versions(
        &mut conn,
        &LinkRegulationVersionsInput {
            older_file_id: "loose".to_string(),
            newer_file_id: "b".to_string(),
            older_label: None,
            newer_label: None,
        },
    )
    .unwrap_err();
    assert_eq!(already.message, "新版已加入版本系列，请选择未关联的法规");
    conn.execute(
        "UPDATE regulation_version_comparisons SET created_at = 10 WHERE id = ?1",
        params![first.id],
    )
    .unwrap();
    conn.execute(
        "UPDATE regulation_version_comparisons SET created_at = 20 WHERE id = ?1",
        params![second.id],
    )
    .unwrap();
    let overview = get_regulation_version_overview(&conn).unwrap();
    assert_eq!(overview.comparisons[0].id, second.id);
    assert_eq!(
        overview
            .files
            .iter()
            .map(|file| file.id.as_str())
            .collect::<Vec<_>>(),
        ["a", "b", "c", "loose"]
    );
    assert!(conn
        .execute("DELETE FROM regulation_files WHERE id = 'loose'", [])
        .is_ok());

    let unlinked = update_regulation_version_metadata(
        &conn,
        &UpdateRegulationVersionMetadataInput {
            file_id: "loose".to_string(),
            label: "游离".to_string(),
            legal_status: LegalStatus::InForce,
            expires_on: None,
            document_number: None,
            jurisdiction: None,
        },
    )
    .unwrap_err();
    assert_eq!(unlinked.message, "该法规尚未关联版本");
    let bad_date = update_regulation_version_metadata(
        &conn,
        &UpdateRegulationVersionMetadataInput {
            file_id: "c".to_string(),
            label: "第 3 版".to_string(),
            legal_status: LegalStatus::InForce,
            expires_on: Some("2023-02-29".to_string()),
            document_number: None,
            jurisdiction: None,
        },
    )
    .unwrap_err();
    assert_eq!(bad_date.message, "法规版本请求参数无效");
    assert_eq!(
        get_regulation_version_metadata(&conn, "c")
            .unwrap()
            .unwrap()
            .legal_status,
        LegalStatus::Unknown
    );
    let cleared = update_regulation_version_metadata(
        &conn,
        &UpdateRegulationVersionMetadataInput {
            file_id: "c".to_string(),
            label: "  第 3 版  ".to_string(),
            legal_status: LegalStatus::Repealed,
            expires_on: Some("  ".to_string()),
            document_number: Some("  ".to_string()),
            jurisdiction: Some("全国".to_string()),
        },
    )
    .unwrap();
    assert_eq!(cleared.label, "第 3 版");
    assert_eq!(cleared.legal_status, LegalStatus::Repealed);
    assert_eq!(cleared.expires_on, None);
    assert_eq!(cleared.document_number, None);
    assert_eq!(cleared.jurisdiction.as_deref(), Some("全国"));
    let missing_change = get_regulation_version_change(&conn, "missing").unwrap_err();
    assert_eq!(missing_change.message, "未找到此条款变动");
    let missing_comparison = get_regulation_version_comparison(&conn, "missing").unwrap_err();
    assert_eq!(missing_comparison.message, "未找到此版本比较");
}
