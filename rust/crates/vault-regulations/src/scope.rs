use std::collections::{HashMap, HashSet};

use rusqlite::Connection;
use sha2::{Digest, Sha256};

use crate::date::{is_regulation_scope_date, local_calendar_day, normalize_date};
use crate::error::{utf16_len, RegulationError};
use crate::model::{Disposition, LegalStatus};
use crate::schema::prepare;
use crate::text::js_trim;

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RegulationScopeEntry {
    pub file_id: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub series_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effective_date: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expires_on: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub publish_date: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub document_number: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub jurisdiction: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub legal_status: Option<LegalStatus>,
    pub disposition: Disposition,
    pub explanation: String,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RegulationScopePreview {
    pub as_of: String,
    pub revision: String,
    pub entries: Vec<RegulationScopeEntry>,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RegulationScopeInput {
    pub as_of: String,
    pub file_ids: Vec<String>,
    pub revision: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RegulationScopeSnapshot {
    pub as_of: String,
    pub files: Vec<RegulationScopeEntry>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Clone)]
struct RawRow {
    file_id: String,
    title: String,
    publish_date: Option<String>,
    effective_date: Option<String>,
    series_id: Option<String>,
    label: Option<String>,
    legal_status: Option<String>,
    expires_on: Option<String>,
    jurisdiction: Option<String>,
    document_number: Option<String>,
}

struct ParsedInput {
    as_of: String,
    file_ids: Vec<String>,
    revision: String,
    reason: Option<String>,
}

/// Classify every regulation against the machine's local calendar day.
pub fn preview_regulation_scope(
    conn: &Connection,
    company_path: &str,
    as_of: &str,
) -> Result<RegulationScopePreview, RegulationError> {
    preview_regulation_scope_on(conn, company_path, as_of, &local_calendar_day())
}

/// Classify every regulation against an explicit current day. `company_path` is the
/// enterprise data directory and is part of the revision, matching `getDBPath()`.
pub fn preview_regulation_scope_on(
    conn: &Connection,
    company_path: &str,
    as_of: &str,
    current_day: &str,
) -> Result<RegulationScopePreview, RegulationError> {
    prepare(conn)?;
    if !is_regulation_scope_date(current_day) {
        return Err(RegulationError::invalid("当前日期应为有效的 YYYY-MM-DD"));
    }
    if !is_regulation_scope_date(as_of) {
        return Err(RegulationError::invalid("基准日应为有效的 YYYY-MM-DD"));
    }
    let rows = load_rows(conn)?;
    let mut entries = rows
        .iter()
        .map(|row| classify(row, as_of, current_day))
        .collect::<Vec<_>>();
    apply_series_overlap(&mut entries);
    let revision = revision_hash(as_of, company_path, current_day, &rows);
    Ok(RegulationScopePreview {
        as_of: as_of.to_string(),
        revision,
        entries,
    })
}

pub fn resolve_regulation_scope(
    conn: &Connection,
    company_path: &str,
    input: &RegulationScopeInput,
) -> Result<RegulationScopeSnapshot, RegulationError> {
    resolve_regulation_scope_on(conn, company_path, input, &local_calendar_day())
}

pub fn resolve_regulation_scope_on(
    conn: &Connection,
    company_path: &str,
    input: &RegulationScopeInput,
    current_day: &str,
) -> Result<RegulationScopeSnapshot, RegulationError> {
    let parsed = parse_input(input)?;
    let preview = preview_regulation_scope_on(conn, company_path, &parsed.as_of, current_day)?;
    if parsed.revision != preview.revision {
        return Err(RegulationError::invalid(
            "法规目录或日期已变化，请重新确认范围",
        ));
    }
    let mut seen = HashSet::new();
    for id in &parsed.file_ids {
        if !seen.insert(id.as_str()) {
            return Err(RegulationError::invalid("法规范围包含重复文件"));
        }
    }
    let by_id: HashMap<&str, &RegulationScopeEntry> = preview
        .entries
        .iter()
        .map(|entry| (entry.file_id.as_str(), entry))
        .collect();
    let mut files = Vec::with_capacity(parsed.file_ids.len());
    for id in &parsed.file_ids {
        match by_id.get(id.as_str()) {
            Some(entry) => files.push((*entry).clone()),
            None => return Err(RegulationError::invalid("所选法规已不存在")),
        }
    }
    if regulation_scope_needs_reason(&files) && parsed.reason.is_none() {
        return Err(RegulationError::confirmation(
            "选择非推荐法规或同系列多个版本时，请填写选用依据",
        ));
    }
    Ok(RegulationScopeSnapshot {
        as_of: parsed.as_of,
        files,
        reason: parsed.reason,
    })
}

/// Same gate the scope dialog uses before enabling confirmation.
pub fn regulation_scope_needs_reason(files: &[RegulationScopeEntry]) -> bool {
    let series: Vec<&str> = files
        .iter()
        .filter_map(|file| present(file.series_id.as_deref()))
        .collect();
    let distinct = series.iter().copied().collect::<HashSet<_>>().len();
    files
        .iter()
        .any(|file| file.disposition != Disposition::Recommended)
        || distinct != series.len()
}

fn parse_input(input: &RegulationScopeInput) -> Result<ParsedInput, RegulationError> {
    if !is_regulation_scope_date(&input.as_of)
        || input.revision.is_empty()
        || input.file_ids.iter().any(|id| id.is_empty())
    {
        return Err(RegulationError::invalid("法规范围参数无效"));
    }
    let reason = match &input.reason {
        Some(reason) => {
            let trimmed = js_trim(reason);
            if utf16_len(trimmed) > 1000 {
                return Err(RegulationError::invalid("法规范围参数无效"));
            }
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            }
        }
        None => None,
    };
    Ok(ParsedInput {
        as_of: input.as_of.clone(),
        file_ids: input.file_ids.clone(),
        revision: input.revision.clone(),
        reason,
    })
}

fn load_rows(conn: &Connection) -> Result<Vec<RawRow>, RegulationError> {
    let mut statement = conn.prepare(
        "SELECT file.id, file.regulation_name, file.publish_date, file.effective_date,
            member.series_id, member.label, member.legal_status, member.expires_on,
            member.jurisdiction, member.document_number
         FROM regulation_files file
         LEFT JOIN regulation_version_members member ON member.file_id = file.id
         ORDER BY file.id",
    )?;
    let rows = statement.query_map([], |row| {
        Ok(RawRow {
            file_id: row.get(0)?,
            title: row.get(1)?,
            publish_date: row.get(2)?,
            effective_date: row.get(3)?,
            series_id: row.get(4)?,
            label: row.get(5)?,
            legal_status: row.get(6)?,
            expires_on: row.get(7)?,
            jurisdiction: row.get(8)?,
            document_number: row.get(9)?,
        })
    })?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(RegulationError::from)
}

fn classify(row: &RawRow, as_of: &str, current_day: &str) -> RegulationScopeEntry {
    let effective = normalize_date(row.effective_date.as_deref());
    let expires = normalize_date(row.expires_on.as_deref());
    let published = normalize_date(row.publish_date.as_deref());
    let entry = RegulationScopeEntry {
        file_id: row.file_id.clone(),
        title: row.title.clone(),
        label: row.label.clone(),
        series_id: row.series_id.clone(),
        effective_date: effective.clone(),
        expires_on: expires.clone(),
        publish_date: published.clone(),
        document_number: row.document_number.clone(),
        jurisdiction: row.jurisdiction.clone(),
        legal_status: row.legal_status.as_deref().and_then(LegalStatus::parse),
        disposition: Disposition::Recommended,
        explanation: String::new(),
    };
    let invalid = [
        effective.as_deref(),
        expires.as_deref(),
        published.as_deref(),
    ]
    .into_iter()
    .any(|value| value.is_some_and(|date| !is_regulation_scope_date(date)))
        || effective
            .as_ref()
            .zip(expires.as_ref())
            .is_some_and(|(start, end)| start >= end)
        || published
            .as_ref()
            .zip(effective.as_ref())
            .is_some_and(|(published, start)| published > start)
        || published
            .as_ref()
            .zip(expires.as_ref())
            .is_some_and(|(published, end)| published >= end);
    if invalid {
        return finish(
            entry,
            Disposition::NeedsConfirmation,
            "日期记录无效或相互矛盾，请核实适用时间",
        );
    }
    let start = effective.as_deref();
    let end = expires.as_deref();
    let published = published.as_deref();
    let status = row
        .legal_status
        .as_deref()
        .filter(|value| !value.is_empty());
    let status_conflicts = (status == Some("in_force")
        && (start.is_some_and(|start| start > current_day)
            || end.is_some_and(|end| end <= current_day)))
        || ((status == Some("superseded") || status == Some("repealed"))
            && end.is_some_and(|end| end > current_day))
        || (status == Some("not_yet_effective") && start.is_some_and(|start| start <= current_day));
    if status_conflicts {
        return finish(
            entry,
            Disposition::NeedsConfirmation,
            "当前法律效力与登记日期不一致，请核实适用时间",
        );
    }
    if published.is_some_and(|published| as_of < published) {
        return finish(entry, Disposition::Excluded, "基准日早于发布日期");
    }
    if start.is_some_and(|start| as_of < start) {
        return finish(entry, Disposition::Excluded, "基准日尚未生效");
    }
    if end.is_some_and(|end| as_of >= end) {
        return finish(entry, Disposition::Excluded, "基准日已到达失效日期");
    }
    if start.is_none() {
        return finish(
            entry,
            Disposition::NeedsConfirmation,
            "未登记生效日期，无法确认适用起点",
        );
    }
    if present(row.series_id.as_deref()).is_some()
        && status.is_none_or(|status| status == "unknown")
    {
        return finish(
            entry,
            Disposition::NeedsConfirmation,
            "关联版本未注明法律效力，需要确认",
        );
    }
    if status == Some("superseded") || status == Some("repealed") {
        if end.is_none() {
            return if as_of >= current_day {
                finish(
                    entry,
                    Disposition::Excluded,
                    "当前已被替代或废止，未登记失效日期",
                )
            } else {
                finish(
                    entry,
                    Disposition::NeedsConfirmation,
                    "未登记失效日期，历史适用区间需要确认",
                )
            };
        }
    }
    finish(
        entry,
        Disposition::Recommended,
        "登记日期支持基准日适用；地区适用性仍以实际业务为准",
    )
}

fn finish(
    mut entry: RegulationScopeEntry,
    disposition: Disposition,
    explanation: &str,
) -> RegulationScopeEntry {
    entry.disposition = disposition;
    entry.explanation = explanation.to_string();
    entry
}

fn apply_series_overlap(entries: &mut [RegulationScopeEntry]) {
    let mut possible = HashMap::<String, usize>::new();
    for entry in entries.iter() {
        if entry.disposition != Disposition::Excluded {
            if let Some(series) = present(entry.series_id.as_deref()) {
                *possible.entry(series.to_string()).or_default() += 1;
            }
        }
    }
    for entry in entries.iter_mut() {
        if entry.disposition != Disposition::Recommended {
            continue;
        }
        let Some(series) = present(entry.series_id.as_deref()) else {
            continue;
        };
        if possible.get(series).copied().unwrap_or(0) > 1 {
            entry.disposition = Disposition::NeedsConfirmation;
            entry.explanation = "同一系列存在适用区间重叠或日期不明的版本，需要确认".to_string();
        }
    }
}

fn present(value: Option<&str>) -> Option<&str> {
    value.filter(|text| !text.is_empty())
}

fn revision_hash(as_of: &str, company: &str, current_day: &str, rows: &[RawRow]) -> String {
    let mut payload = String::from("{\"asOf\":");
    payload.push_str(&json_string(as_of));
    payload.push_str(",\"company\":");
    payload.push_str(&json_string(company));
    payload.push_str(",\"currentDay\":");
    payload.push_str(&json_string(current_day));
    payload.push_str(",\"rows\":[");
    for (index, row) in rows.iter().enumerate() {
        if index > 0 {
            payload.push(',');
        }
        payload.push_str(&row_json(row));
    }
    payload.push_str("]}");
    let digest = Sha256::digest(payload.as_bytes());
    let mut hex = String::with_capacity(digest.len() * 2);
    for byte in digest {
        hex.push(char::from(b"0123456789abcdef"[usize::from(byte >> 4)]));
        hex.push(char::from(b"0123456789abcdef"[usize::from(byte & 0xf)]));
    }
    hex
}

fn row_json(row: &RawRow) -> String {
    let mut out = String::from("{");
    let mut first = true;
    push_string(&mut out, &mut first, "fileId", &row.file_id);
    push_string(&mut out, &mut first, "title", &row.title);
    push_option(&mut out, &mut first, "publishDate", &row.publish_date);
    push_option(&mut out, &mut first, "effectiveDate", &row.effective_date);
    push_option(&mut out, &mut first, "seriesId", &row.series_id);
    push_option(&mut out, &mut first, "label", &row.label);
    push_option(&mut out, &mut first, "legalStatus", &row.legal_status);
    push_option(&mut out, &mut first, "expiresOn", &row.expires_on);
    push_option(&mut out, &mut first, "jurisdiction", &row.jurisdiction);
    push_option(&mut out, &mut first, "documentNumber", &row.document_number);
    out.push('}');
    out
}

fn push_string(out: &mut String, first: &mut bool, key: &str, value: &str) {
    push_raw(out, first, key, value);
}

fn push_option(out: &mut String, first: &mut bool, key: &str, value: &Option<String>) {
    if let Some(value) = value {
        push_raw(out, first, key, value);
    }
}

fn push_raw(out: &mut String, first: &mut bool, key: &str, value: &str) {
    if !*first {
        out.push(',');
    }
    *first = false;
    out.push('"');
    out.push_str(key);
    out.push_str("\":");
    out.push_str(&json_string(value));
}

fn json_string(value: &str) -> String {
    let mut out = String::from("\"");
    for ch in value.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\u{0008}' => out.push_str("\\b"),
            '\u{000c}' => out.push_str("\\f"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            control if (control as u32) < 0x20 => {
                out.push_str(&format!("\\u{:04x}", control as u32))
            }
            other => out.push(other),
        }
    }
    out.push('"');
    out
}
