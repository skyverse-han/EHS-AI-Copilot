use super::fixture::{insert_file, open};
use crate::{
    preview_regulation_scope, preview_regulation_scope_on, resolve_regulation_scope_on,
    Disposition, ErrorCode, LegalStatus, RegulationError, RegulationScopeInput,
};

const TODAY: &str = "2026-12-21";
const COMPANY: &str = "/tmp/scope";

fn preview(conn: &rusqlite::Connection, as_of: &str) -> crate::RegulationScopePreview {
    preview_regulation_scope_on(conn, COMPANY, as_of, TODAY).expect("preview")
}

fn entry<'a>(
    preview: &'a crate::RegulationScopePreview,
    id: &str,
) -> &'a crate::RegulationScopeEntry {
    preview
        .entries
        .iter()
        .find(|entry| entry.file_id == id)
        .unwrap_or_else(|| panic!("missing {id}"))
}

fn assert_code(error: RegulationError, code: ErrorCode, fragment: &str) {
    assert_eq!(error.code, code);
    assert!(error.message.contains(fragment), "{}", error.message);
}

#[test]
fn effective_day_is_inclusive_and_repealed_history_can_be_recommended() {
    let conn = open();
    insert_file(
        &conn,
        "old",
        Some("2020-01-01"),
        Some("2022-01-01"),
        "repealed",
        Some("s"),
        Some("2000-01-01"),
        1,
    );
    insert_file(
        &conn,
        "new",
        Some("2022-01-01"),
        None,
        "in_force",
        Some("s"),
        Some("2000-01-01"),
        2,
    );
    let early = preview(&conn, "2021-12-31");
    assert_eq!(
        early
            .entries
            .iter()
            .map(|entry| entry.disposition)
            .collect::<Vec<_>>(),
        [Disposition::Excluded, Disposition::Recommended]
    );
    assert_eq!(entry(&early, "new").explanation, "基准日尚未生效");
    assert_eq!(entry(&early, "new").disposition.label(), "建议排除");
    assert_eq!(
        entry(&early, "old").explanation,
        "登记日期支持基准日适用；地区适用性仍以实际业务为准"
    );

    let on_cutover = preview(&conn, "2022-01-01");
    assert_eq!(
        entry(&on_cutover, "new").disposition,
        Disposition::Recommended
    );
    assert_eq!(entry(&on_cutover, "new").disposition.label(), "建议纳入");
    assert_eq!(entry(&on_cutover, "old").disposition, Disposition::Excluded);
    assert_eq!(
        entry(&on_cutover, "old").explanation,
        "基准日已到达失效日期"
    );
    assert_eq!(entry(&on_cutover, "old").disposition.label(), "建议排除");

    let input = RegulationScopeInput {
        as_of: on_cutover.as_of.clone(),
        file_ids: vec!["old".to_string()],
        revision: on_cutover.revision.clone(),
        reason: None,
    };
    assert_code(
        resolve_regulation_scope_on(&conn, COMPANY, &input, TODAY).unwrap_err(),
        ErrorCode::ConfirmationRequired,
        "依据",
    );
    let chosen = resolve_regulation_scope_on(
        &conn,
        COMPANY,
        &RegulationScopeInput {
            reason: Some("核查历史".to_string()),
            ..input
        },
        TODAY,
    )
    .unwrap();
    assert_eq!(chosen.files.len(), 1);
    assert_eq!(chosen.files[0].file_id, "old");
    assert_eq!(chosen.reason.as_deref(), Some("核查历史"));
}

#[test]
fn ambiguous_series_cannot_silently_pick_the_new_version_and_contradiction_wins() {
    let conn = open();
    insert_file(
        &conn,
        "old",
        None,
        None,
        "superseded",
        Some("s"),
        Some("2000-01-01"),
        1,
    );
    insert_file(
        &conn,
        "new",
        Some("2022-01-01"),
        None,
        "in_force",
        Some("s"),
        Some("2000-01-01"),
        2,
    );
    let mixed = preview(&conn, "2023-01-01");
    assert!(mixed
        .entries
        .iter()
        .all(|entry| entry.disposition == Disposition::NeedsConfirmation));
    assert_eq!(
        entry(&mixed, "old").explanation,
        "未登记生效日期，无法确认适用起点"
    );
    assert_eq!(
        entry(&mixed, "new").explanation,
        "同一系列存在适用区间重叠或日期不明的版本，需要确认"
    );

    insert_file(
        &conn,
        "conflict",
        Some("2020-01-01"),
        None,
        "in_force",
        None,
        Some("2024-01-01"),
        3,
    );
    let contradicted = preview(&conn, "2021-01-01");
    let conflict = entry(&contradicted, "conflict");
    assert_eq!(conflict.disposition, Disposition::NeedsConfirmation);
    assert_eq!(
        conflict.explanation,
        "日期记录无效或相互矛盾，请核实适用时间"
    );
}

#[test]
fn rejects_bad_dates_unknown_ids_duplicates_and_stale_catalogs_but_allows_empty_scope() {
    let conn = open();
    insert_file(
        &conn,
        "a",
        Some("2020-01-01"),
        None,
        "in_force",
        None,
        Some("2000-01-01"),
        1,
    );
    let current = preview(&conn, "2024-01-01");
    assert_code(
        preview_regulation_scope_on(&conn, COMPANY, "2023-02-29", TODAY).unwrap_err(),
        ErrorCode::InvalidParams,
        "基准日应为有效的 YYYY-MM-DD",
    );
    let empty = resolve_regulation_scope_on(
        &conn,
        COMPANY,
        &RegulationScopeInput {
            as_of: current.as_of.clone(),
            file_ids: Vec::new(),
            revision: current.revision.clone(),
            reason: None,
        },
        TODAY,
    )
    .unwrap();
    assert!(empty.files.is_empty());
    assert_code(
        resolve_regulation_scope_on(
            &conn,
            COMPANY,
            &RegulationScopeInput {
                file_ids: vec!["missing".to_string()],
                ..empty_input(&current)
            },
            TODAY,
        )
        .unwrap_err(),
        ErrorCode::InvalidParams,
        "所选法规已不存在",
    );
    assert_code(
        resolve_regulation_scope_on(
            &conn,
            COMPANY,
            &RegulationScopeInput {
                file_ids: vec!["a".to_string(), "a".to_string()],
                ..empty_input(&current)
            },
            TODAY,
        )
        .unwrap_err(),
        ErrorCode::InvalidParams,
        "法规范围包含重复文件",
    );
    insert_file(
        &conn,
        "b",
        Some("2020-01-01"),
        None,
        "in_force",
        None,
        Some("2000-01-01"),
        2,
    );
    assert_code(
        resolve_regulation_scope_on(
            &conn,
            COMPANY,
            &RegulationScopeInput {
                file_ids: vec!["a".to_string()],
                ..empty_input(&current)
            },
            TODAY,
        )
        .unwrap_err(),
        ErrorCode::InvalidParams,
        "变化",
    );
    assert_code(
        resolve_regulation_scope_on(
            &conn,
            COMPANY,
            &RegulationScopeInput {
                as_of: "2023-02-29".to_string(),
                ..empty_input(&current)
            },
            TODAY,
        )
        .unwrap_err(),
        ErrorCode::InvalidParams,
        "法规范围参数无效",
    );
}

fn empty_input(preview: &crate::RegulationScopePreview) -> RegulationScopeInput {
    RegulationScopeInput {
        as_of: preview.as_of.clone(),
        file_ids: Vec::new(),
        revision: preview.revision.clone(),
        reason: None,
    }
}

#[test]
fn normalizes_import_dates_keeps_metadata_and_limits_reason_length() {
    let conn = open();
    insert_file(
        &conn,
        "a",
        Some("2020年1月2日"),
        None,
        "in_force",
        Some("s"),
        Some("2000/1/1"),
        1,
    );
    conn.execute("UPDATE regulation_version_members SET expires_on = '  ', document_number = '文号001' WHERE file_id = 'a'", [])
        .unwrap();
    insert_file(&conn, "b", Some("  "), None, "in_force", None, Some(""), 2);
    let current = preview(&conn, "2024-01-01");
    assert_eq!(
        current.revision,
        "5ac52a84d069d8a4608544401645b783a95ac5b5b898bf395f7c24cdcb83583d"
    );
    let kept = entry(&current, "a");
    assert_eq!(kept.effective_date.as_deref(), Some("2020-01-02"));
    assert_eq!(kept.publish_date.as_deref(), Some("2000-01-01"));
    assert_eq!(kept.document_number.as_deref(), Some("文号001"));
    assert_eq!(kept.legal_status, Some(LegalStatus::InForce));
    assert_eq!(kept.disposition, Disposition::Recommended);
    assert_eq!(kept.expires_on, None);
    let blank = entry(&current, "b");
    assert_eq!(blank.disposition, Disposition::NeedsConfirmation);
    assert_eq!(blank.effective_date, None);
    assert_eq!(blank.explanation, "未登记生效日期，无法确认适用起点");

    let mut input = RegulationScopeInput {
        as_of: current.as_of.clone(),
        file_ids: vec!["b".to_string()],
        revision: current.revision.clone(),
        reason: Some("a".repeat(1001)),
    };
    assert_code(
        resolve_regulation_scope_on(&conn, COMPANY, &input, TODAY).unwrap_err(),
        ErrorCode::InvalidParams,
        "法规范围参数无效",
    );
    input.reason = Some(" ".repeat(1001));
    assert_code(
        resolve_regulation_scope_on(&conn, COMPANY, &input, TODAY).unwrap_err(),
        ErrorCode::ConfirmationRequired,
        "依据",
    );
    input.reason = Some("a".repeat(1000));
    assert_eq!(
        resolve_regulation_scope_on(&conn, COMPANY, &input, TODAY)
            .unwrap()
            .reason
            .unwrap()
            .len(),
        1000
    );

    let other_company =
        preview_regulation_scope_on(&conn, "/tmp/other", "2024-01-01", TODAY).unwrap();
    assert_ne!(other_company.revision, current.revision);
    let again = preview(&conn, "2024-01-01");
    assert_eq!(again.revision, current.revision);
}

#[test]
fn current_status_conflicts_need_confirmation_and_future_plans_follow_the_date() {
    let conn = open();
    insert_file(
        &conn,
        "future",
        Some("2999-01-01"),
        None,
        "in_force",
        Some("a"),
        Some("2000-01-01"),
        1,
    );
    insert_file(
        &conn,
        "ended",
        Some("2020-01-01"),
        Some("2021-01-01"),
        "in_force",
        Some("b"),
        Some("2000-01-01"),
        2,
    );
    insert_file(
        &conn,
        "repealed",
        Some("2020-01-01"),
        Some("2999-01-01"),
        "repealed",
        Some("c"),
        Some("2000-01-01"),
        3,
    );
    insert_file(
        &conn,
        "pending",
        Some("2020-01-01"),
        None,
        "not_yet_effective",
        Some("d"),
        Some("2000-01-01"),
        4,
    );
    insert_file(
        &conn,
        "planned",
        Some("2999-01-01"),
        None,
        "not_yet_effective",
        Some("e"),
        Some("2000-01-01"),
        5,
    );
    let future = preview(&conn, "2999-01-01");
    for id in ["future", "ended", "repealed", "pending"] {
        assert_eq!(
            entry(&future, id).disposition,
            Disposition::NeedsConfirmation,
            "{id}"
        );
        assert_eq!(
            entry(&future, id).explanation,
            "当前法律效力与登记日期不一致，请核实适用时间"
        );
    }
    assert_eq!(
        entry(&future, "planned").disposition,
        Disposition::Recommended
    );
    let before_plan = preview(&conn, "2024-01-01");
    let before = entry(&before_plan, "planned");
    assert_eq!(before.disposition, Disposition::Excluded);
    assert_eq!(before.explanation, "基准日尚未生效");
    assert_eq!(before.disposition.label(), "建议排除");
}

#[test]
fn superseded_without_expiry_and_unknown_status_ask_for_confirmation() {
    let conn = open();
    insert_file(
        &conn,
        "open-ended",
        Some("2020-01-01"),
        None,
        "repealed",
        Some("s"),
        Some("2000-01-01"),
        1,
    );
    insert_file(
        &conn,
        "unknown",
        Some("2020-01-01"),
        None,
        "unknown",
        Some("t"),
        Some("2000-01-01"),
        2,
    );
    let today_preview = preview(&conn, TODAY);
    let today = entry(&today_preview, "open-ended");
    assert_eq!(today.disposition, Disposition::Excluded);
    assert_eq!(today.explanation, "当前已被替代或废止，未登记失效日期");
    let earlier_preview = preview(&conn, "2026-12-20");
    let earlier = entry(&earlier_preview, "open-ended");
    assert_eq!(earlier.disposition, Disposition::NeedsConfirmation);
    assert_eq!(earlier.explanation, "未登记失效日期，历史适用区间需要确认");
    let unknown_preview = preview(&conn, "2024-01-01");
    let unknown = entry(&unknown_preview, "unknown");
    assert_eq!(unknown.disposition, Disposition::NeedsConfirmation);
    assert_eq!(unknown.explanation, "关联版本未注明法律效力，需要确认");
}

#[test]
fn public_preview_uses_the_local_calendar_day() {
    let conn = open();
    insert_file(
        &conn,
        "a",
        Some("2020-01-01"),
        None,
        "in_force",
        None,
        Some("2000-01-01"),
        1,
    );
    let auto = preview_regulation_scope(&conn, COMPANY, "2024-01-01").unwrap();
    let manual =
        preview_regulation_scope_on(&conn, COMPANY, "2024-01-01", &crate::local_calendar_day())
            .unwrap();
    assert_eq!(auto.revision, manual.revision);
    assert_eq!(auto.entries[0].disposition, manual.entries[0].disposition);
}
