use std::fs;
use std::path::{Component, Path};

use regex::Regex;
use rusqlite::{Connection, OptionalExtension};
use serde_json::Value;
use std::sync::OnceLock;

use crate::articles::get_article_by_id;
use crate::compliance::{get_assessment_status, ComplianceArticleLike, LegacyCompliant};
use crate::db::{now_ms, sha256_hex, MAX_EVIDENCE_BYTES};
use crate::error::{ComplianceError, Result};
use crate::regulation_files::update_regulation_stats;
use crate::types::{MatchedArticle, ReasoningLog, RegulationArticle};

fn uuid_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$")
            .expect("uuid")
    })
}

fn ext_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)^\.[a-z0-9]{1,10}$").expect("ext"))
}

fn sha_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)^[a-f0-9]{64}$").expect("sha"))
}

fn validate_new_log(log: &ReasoningLog) -> Result<()> {
    if log.user_action.is_some() {
        return Err(ComplianceError::new(
            "新推理日志只能以待人工处理状态创建，采纳需调用原子采纳接口",
        ));
    }
    if let Some(provenance) = &log.provenance {
        if let Some(adoption) = provenance.get("userAdoption") {
            if !adoption.is_null() {
                return Err(ComplianceError::new("新推理日志不能伪造人工处理审计记录"));
            }
        }
    }
    for matched in &log.matched_articles {
        if matched.article_id.trim().is_empty() {
            return Err(ComplianceError::new("推理日志不能使用空条款 ID 作为引用"));
        }
    }
    Ok(())
}

fn override_sql(value: Option<bool>) -> Option<i64> {
    match value {
        Some(true) => Some(1),
        Some(false) => Some(0),
        None => None,
    }
}

fn log_params(log: &ReasoningLog) -> Result<[Option<String>; 14]> {
    Ok([
        Some(log.id.clone()),
        Some(log.timestamp.to_string()),
        Some(log.target_article_id.clone()),
        Some(log.target_article_content.clone()),
        Some(log.model_used.clone()),
        Some(serde_json::to_string(&log.matched_articles)?),
        log.conclusion.clone(),
        log.confidence.map(|value| value.to_string()),
        Some(serde_json::to_string(&log.logic_chain)?),
        Some(if log.requires_manual_review { "1" } else { "0" }.to_string()),
        log.user_action.clone(),
        override_sql(log.override_value).map(|value| value.to_string()),
        crate::types::falsy_text(log.override_reason.as_deref()),
        log.provenance.as_ref().map(Value::to_string),
    ])
}

pub fn insert_reasoning_log(conn: &Connection, log: &ReasoningLog) -> Result<()> {
    validate_new_log(log)?;
    let params = log_params(log)?;
    conn.execute(
        "INSERT INTO reasoning_logs (
            id, timestamp, target_article_id, target_article_content, model_used,
            matched_articles, conclusion, confidence, logic_chain,
            requires_manual_review, user_action, override_value, override_reason, provenance_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        rusqlite::params_from_iter(params.iter()),
    )?;
    Ok(())
}

pub fn save_reasoning_log(conn: &Connection, log: &ReasoningLog) -> Result<()> {
    validate_new_log(log)?;
    let tx = conn.unchecked_transaction()?;
    let existing: Option<(String, Option<String>)> = tx
        .query_row(
            "SELECT target_article_id, user_action FROM reasoning_logs WHERE id = ?",
            [&log.id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    if let Some((target_id, user_action)) = existing {
        if user_action.is_some() {
            return Err(ComplianceError::new(
                "已处理的推理日志不能被重试保存覆盖",
            ));
        }
        if target_id != log.target_article_id {
            return Err(ComplianceError::new("同一推理日志 ID 不得更换目标条款"));
        }
        tx.execute(
            "UPDATE reasoning_logs SET
                timestamp = ?, target_article_content = ?, model_used = ?,
                matched_articles = ?, conclusion = ?, confidence = ?, logic_chain = ?,
                requires_manual_review = ?, override_value = ?, override_reason = ?, provenance_json = ?
             WHERE id = ? AND target_article_id = ? AND user_action IS NULL",
            rusqlite::params![
                log.timestamp,
                log.target_article_content,
                log.model_used,
                serde_json::to_string(&log.matched_articles)?,
                log.conclusion,
                log.confidence,
                serde_json::to_string(&log.logic_chain)?,
                if log.requires_manual_review { 1 } else { 0 },
                override_sql(log.override_value),
                crate::types::falsy_text(log.override_reason.as_deref()),
                log.provenance.as_ref().map(Value::to_string),
                log.id,
                log.target_article_id,
            ],
        )?;
        tx.commit()?;
        return Ok(());
    }
    let params = log_params(log)?;
    tx.execute(
        "INSERT INTO reasoning_logs (
            id, timestamp, target_article_id, target_article_content, model_used,
            matched_articles, conclusion, confidence, logic_chain,
            requires_manual_review, user_action, override_value, override_reason, provenance_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        rusqlite::params_from_iter(params.iter()),
    )?;
    tx.commit()?;
    Ok(())
}

fn row_to_log(row: &rusqlite::Row<'_>) -> rusqlite::Result<ReasoningLog> {
    let matched_raw: Option<String> = row.get("matched_articles")?;
    let logic_raw: Option<String> = row.get("logic_chain")?;
    let override_value: Option<i64> = row.get("override_value")?;
    let provenance_raw: Option<String> = row.get("provenance_json")?;
    let requires: Option<i64> = row.get("requires_manual_review")?;
    Ok(ReasoningLog {
        id: row.get("id")?,
        timestamp: row.get("timestamp")?,
        target_article_id: row.get("target_article_id")?,
        target_article_content: row.get("target_article_content")?,
        model_used: row.get("model_used")?,
        matched_articles: match matched_raw {
            Some(value) => serde_json::from_str(&value).map_err(|error| {
                rusqlite::Error::ToSqlConversionFailure(Box::new(error))
            })?,
            None => Vec::new(),
        },
        conclusion: row.get("conclusion")?,
        confidence: row.get("confidence")?,
        logic_chain: match logic_raw {
            Some(value) => serde_json::from_str(&value).map_err(|error| {
                rusqlite::Error::ToSqlConversionFailure(Box::new(error))
            })?,
            None => Vec::new(),
        },
        requires_manual_review: requires == Some(1),
        user_action: row.get("user_action")?,
        override_value: match override_value {
            Some(1) => Some(true),
            Some(0) => Some(false),
            _ => None,
        },
        override_reason: row.get("override_reason")?,
        provenance: match provenance_raw {
            Some(value) => serde_json::from_str(&value).ok().filter(Value::is_object),
            None => None,
        },
    })
}

pub fn get_reasoning_log_by_id(conn: &Connection, log_id: &str) -> Result<Option<ReasoningLog>> {
    conn.query_row(
        "SELECT * FROM reasoning_logs WHERE id = ?",
        [log_id],
        row_to_log,
    )
    .optional()
    .map_err(Into::into)
}

pub fn get_reasoning_logs_by_article(conn: &Connection, article_id: &str) -> Result<Vec<ReasoningLog>> {
    let mut stmt = conn.prepare(
        "SELECT * FROM reasoning_logs WHERE target_article_id = ? ORDER BY timestamp DESC",
    )?;
    let rows = stmt.query_map([article_id], row_to_log)?;
    rows.collect::<std::result::Result<Vec<_>, _>>()
        .map_err(Into::into)
}

pub fn get_all_reasoning_logs(conn: &Connection, limit: i64) -> Result<Vec<ReasoningLog>> {
    let mut stmt =
        conn.prepare("SELECT * FROM reasoning_logs ORDER BY timestamp DESC LIMIT ?")?;
    let rows = stmt.query_map([limit], row_to_log)?;
    rows.collect::<std::result::Result<Vec<_>, _>>()
        .map_err(Into::into)
}

pub fn update_reasoning_log_action(
    conn: &Connection,
    log_id: &str,
    action: &str,
    override_value: Option<bool>,
    override_reason: Option<&str>,
) -> Result<()> {
    if action == "accepted" {
        return Err(ComplianceError::new("推理建议采纳必须调用原子采纳接口"));
    }
    let existing: Option<Option<String>> = conn
        .query_row(
            "SELECT provenance_json FROM reasoning_logs WHERE id = ?",
            [log_id],
            |row| row.get(0),
        )
        .optional()?;
    let mut provenance = existing
        .flatten()
        .and_then(|value| serde_json::from_str::<Value>(&value).ok())
        .filter(Value::is_object)
        .unwrap_or_else(|| Value::Object(serde_json::Map::new()));
    provenance
        .as_object_mut()
        .expect("object")
        .insert(
            "userAdoption".to_string(),
            serde_json::json!({
                "action": action,
                "overrideValue": override_value,
                "overrideReason": crate::types::falsy_text(override_reason),
                "updatedAt": now_ms(),
            }),
        );
    conn.execute(
        "UPDATE reasoning_logs SET
            user_action = ?, override_value = ?, override_reason = ?, provenance_json = ?
         WHERE id = ?",
        rusqlite::params![
            action,
            override_sql(override_value),
            crate::types::falsy_text(override_reason),
            provenance.to_string(),
            log_id,
        ],
    )?;
    Ok(())
}

/// 跳过一条尚未处理的推理建议。不改条款判定。
pub fn skip_reasoning_suggestion(conn: &Connection, log_id: &str) -> Result<()> {
    let existing: Option<Option<String>> = conn
        .query_row(
            "SELECT user_action FROM reasoning_logs WHERE id = ?",
            [log_id],
            |row| row.get(0),
        )
        .optional()?;
    let Some(user_action) = existing else {
        return Err(ComplianceError::new("推理日志不存在"));
    };
    if user_action.is_some() {
        return Err(ComplianceError::new("该推理日志已被处理，不能重复跳过"));
    }
    update_reasoning_log_action(conn, log_id, "skipped", None, None)
}

struct ValidSuggestion<'a> {
    model_used: &'a str,
    target_article_id: &'a str,
    target_content_hash: &'a str,
    target_content: &'a str,
    citations: &'a Vec<Value>,
    evidence: &'a Vec<Value>,
    conclusion: bool,
    generated_at: i64,
}

fn required_text<'a>(value: Option<&'a Value>, label: &str) -> Result<&'a str> {
    match value.and_then(Value::as_str) {
        Some(text) if !text.trim().is_empty() => Ok(text),
        _ => Err(ComplianceError::new(format!("推理建议缺少有效的{label}"))),
    }
}

fn is_object(value: &Value) -> bool {
    value.is_object()
}

fn validate_suggestion(value: &Value) -> Result<ValidSuggestion<'_>> {
    if !is_object(value) || value.get("version").and_then(Value::as_i64) != Some(1) {
        return Err(ComplianceError::new("该推理日志没有可采纳的结构化来源记录"));
    }
    required_text(value.get("promptVersion"), "promptVersion")?;
    required_text(value.get("modelId"), "modelId")?;
    let model_used = value.get("modelUsed").and_then(Value::as_str).unwrap_or("");
    if model_used != "local" && model_used != "api" {
        return Err(ComplianceError::new("推理建议 modelUsed 无效"));
    }
    let target = value.get("target").filter(|item| is_object(item)).ok_or_else(|| {
        ComplianceError::new("推理建议缺少目标快照")
    })?;
    let target_article_id = required_text(target.get("articleId"), "target.articleId")?;
    let target_content_hash = required_text(target.get("contentHash"), "target.contentHash")?;
    let target_content = target.get("content").and_then(Value::as_str).ok_or_else(|| {
        ComplianceError::new("推理建议缺少目标条款快照内容")
    })?;
    let citations = value.get("citations").and_then(Value::as_array).ok_or_else(|| {
        ComplianceError::new("推理建议必须包含有效条款引用")
    })?;
    if citations.is_empty() || citations.len() > 500 {
        return Err(ComplianceError::new("推理建议必须包含有效条款引用"));
    }
    for citation in citations {
        if !is_object(citation) {
            return Err(ComplianceError::new("推理建议条款引用格式无效"));
        }
        required_text(citation.get("articleId"), "citation.articleId")?;
        required_text(citation.get("contentHash"), "citation.contentHash")?;
        match citation.get("assessmentStatus").and_then(Value::as_str) {
            Some("compliant" | "non_compliant") => {}
            _ => return Err(ComplianceError::new("推理建议引用必须包含最终评价状态快照")),
        }
        if citation.get("content").and_then(Value::as_str).is_none() {
            return Err(ComplianceError::new("推理建议引用缺少正文快照"));
        }
        if let Some(similarity) = citation.get("similarity") {
            match similarity.as_f64() {
                Some(number) if number.is_finite() && (0.0..=100.0).contains(&number) => {}
                _ => return Err(ComplianceError::new("推理建议引用相似度无效")),
            }
        }
    }
    let evidence = value.get("evidence").and_then(Value::as_array).ok_or_else(|| {
        ComplianceError::new("推理建议必须包含当前企业证据")
    })?;
    if evidence.is_empty() || evidence.len() > 500 {
        return Err(ComplianceError::new("推理建议必须包含当前企业证据"));
    }
    for item in evidence {
        if !is_object(item) {
            return Err(ComplianceError::new("推理建议证据格式无效"));
        }
        required_text(item.get("id"), "evidence.id")?;
        required_text(item.get("articleId"), "evidence.articleId")?;
        let note = item.get("note").and_then(Value::as_str).unwrap_or("");
        if note.trim().is_empty()
            || note.chars().count() > 4000
            || item.get("noteSource").and_then(Value::as_str) != Some("manual-attachment-note")
        {
            return Err(ComplianceError::new(
                "推理建议证据必须包含非空人工事实备注快照",
            ));
        }
        match item.get("sha256").and_then(Value::as_str) {
            Some(hash) if sha_re().is_match(hash) => {}
            _ => return Err(ComplianceError::new("推理建议证据哈希无效")),
        }
    }
    let suggestion = value.get("suggestion").filter(|item| is_object(item)).ok_or_else(|| {
        ComplianceError::new("只有明确的合规或不合规建议可以采纳")
    })?;
    let conclusion = match suggestion.get("conclusion") {
        Some(Value::Bool(value)) => *value,
        _ => return Err(ComplianceError::new("只有明确的合规或不合规建议可以采纳")),
    };
    validate_string_list(suggestion.get("missingInformation"), "推理建议缺失信息列表无效")?;
    validate_string_list(suggestion.get("recommendedActions"), "推理建议措施列表无效")?;
    let generated_at = match value.get("generatedAt").and_then(Value::as_i64) {
        Some(time) if (0..=9_007_199_254_740_991).contains(&time) => time,
        _ => return Err(ComplianceError::new("推理建议生成时间无效")),
    };
    Ok(ValidSuggestion {
        model_used,
        target_article_id,
        target_content_hash,
        target_content,
        citations,
        evidence,
        conclusion,
        generated_at,
    })
}

fn validate_string_list(value: Option<&Value>, message: &str) -> Result<()> {
    let Some(items) = value.and_then(Value::as_array) else {
        return Err(ComplianceError::new(message));
    };
    if items.len() > 500
        || items.iter().any(|item| match item.as_str() {
            Some(text) => text.chars().count() > 10_000,
            None => true,
        })
    {
        return Err(ComplianceError::new(message));
    }
    Ok(())
}

fn parse_object(value: Option<String>) -> Option<Value> {
    value.and_then(|text| serde_json::from_str::<Value>(&text).ok()).filter(Value::is_object)
}

fn active_company_id(conn: &Connection) -> Result<String> {
    let mut stmt = conn.prepare("SELECT id, metadata FROM companies")?;
    let rows = stmt.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?)))?;
    let mut active = Vec::new();
    for row in rows {
        let (id, metadata) = row?;
        let placeholder = parse_object(metadata)
            .and_then(|value| value.get("legacyPlaceholder").and_then(Value::as_bool))
            == Some(true);
        if !placeholder {
            active.push(id);
        }
    }
    if active.len() != 1 {
        return Err(ComplianceError::new(
            "当前数据库没有唯一的已确认企业资料，拒绝采纳推理建议",
        ));
    }
    Ok(active.remove(0))
}

fn escapes(root: &Path, target: &Path) -> bool {
    match target.strip_prefix(root) {
        Ok(relative) if relative.as_os_str().is_empty() => true,
        Ok(relative) => relative
            .components()
            .any(|component| matches!(component, Component::ParentDir | Component::RootDir)),
        Err(_) => true,
    }
}

fn verified_evidence_path(data_path: &Path, storage_name: &str) -> Result<std::path::PathBuf> {
    let invalid_index = || ComplianceError::new("证据附件存储索引无效");
    if Path::new(storage_name).file_name().and_then(|name| name.to_str()) != Some(storage_name) {
        return Err(invalid_index());
    }
    let Some(dot) = storage_name.rfind('.') else {
        return Err(invalid_index());
    };
    let stem = &storage_name[..dot];
    let extension = &storage_name[dot..];
    if !uuid_re().is_match(stem) || !ext_re().is_match(extension) {
        return Err(invalid_index());
    }
    if data_path.as_os_str().is_empty() {
        return Err(ComplianceError::new("企业数据库尚未就绪"));
    }
    let root_real = data_path.canonicalize().map_err(|_| ComplianceError::new("企业数据库尚未就绪"))?;
    let evidence_dir = root_real.join("evidence");
    if !evidence_dir.exists() {
        return Err(ComplianceError::new("证据附件文件不存在"));
    }
    let dir_meta = fs::symlink_metadata(&evidence_dir).map_err(|_| ComplianceError::new("证据附件目录无效"))?;
    if !dir_meta.is_dir() || dir_meta.file_type().is_symlink() {
        return Err(ComplianceError::new("证据附件目录无效"));
    }
    let evidence_real = evidence_dir
        .canonicalize()
        .map_err(|_| ComplianceError::new("证据附件目录无效"))?;
    if escapes(&root_real, &evidence_real) {
        return Err(ComplianceError::new("证据附件目录超出当前企业数据目录"));
    }
    let file_path = evidence_real.join(storage_name);
    if escapes(&evidence_real, &file_path) {
        return Err(ComplianceError::new("证据附件路径无效"));
    }
    let meta = fs::symlink_metadata(&file_path)
        .map_err(|_| ComplianceError::new("证据附件文件类型或大小无效"))?;
    if !meta.is_file() || meta.file_type().is_symlink() || meta.len() > MAX_EVIDENCE_BYTES {
        return Err(ComplianceError::new("证据附件文件类型或大小无效"));
    }
    Ok(file_path)
}

fn normalize_logic_chain(raw: Option<&str>) -> String {
    let stored = raw.unwrap_or("");
    let to_parse = if stored.is_empty() { "[]" } else { stored };
    match serde_json::from_str::<Value>(to_parse) {
        Ok(Value::Array(items)) => Value::Array(items).to_string(),
        _ => stored.to_string(),
    }
}

struct CitedRow {
    id: String,
    regulation_name: String,
    article_number: String,
    similarity: Option<f64>,
}

pub fn adopt_reasoning_suggestion(
    conn: &Connection,
    data_path: &Path,
    log_id: &str,
) -> Result<RegulationArticle> {
    if !uuid_re().is_match(log_id) {
        return Err(ComplianceError::new("推理日志 ID 无效"));
    }
    let tx = conn.unchecked_transaction()?;
    let result = adopt_in_transaction(&tx, data_path, log_id);
    match result {
        Ok(article) => {
            tx.commit()?;
            Ok(article)
        }
        Err(error) => Err(error),
    }
}

fn adopt_in_transaction(
    conn: &Connection,
    data_path: &Path,
    log_id: &str,
) -> Result<RegulationArticle> {
    let row = conn
        .query_row(
            "SELECT * FROM reasoning_logs WHERE id = ?",
            [log_id],
            |row| {
                Ok((
                    row.get::<_, String>("target_article_id")?,
                    row.get::<_, Option<String>>("user_action")?,
                    row.get::<_, String>("model_used")?,
                    row.get::<_, Option<String>>("target_article_content")?,
                    row.get::<_, Option<f64>>("confidence")?,
                    row.get::<_, Option<String>>("matched_articles")?,
                    row.get::<_, Option<String>>("logic_chain")?,
                    row.get::<_, Option<String>>("provenance_json")?,
                ))
            },
        )
        .optional()?;
    let Some((
        target_article_id,
        user_action,
        model_used,
        target_article_content,
        confidence,
        matched_articles,
        logic_chain,
        provenance_json,
    )) = row
    else {
        return Err(ComplianceError::new("推理日志不存在"));
    };
    if user_action.as_deref() == Some("accepted") {
        let exists: Option<String> = conn
            .query_row(
                "SELECT regulation_file_id FROM articles WHERE id = ?",
                [&target_article_id],
                |row| row.get(0),
            )
            .optional()?;
        if exists.is_none() {
            return Err(ComplianceError::new("推理建议目标条款已不存在"));
        }
        return get_article_by_id(conn, &target_article_id)?
            .ok_or_else(|| ComplianceError::new("推理建议目标条款已不存在"));
    }
    if user_action.is_some() {
        return Err(ComplianceError::new("该推理日志已被处理，不能重复采纳"));
    }
    let provenance = parse_object(provenance_json).ok_or_else(|| {
        ComplianceError::new("该推理日志没有可采纳的结构化来源记录")
    })?;
    let suggestion = validate_suggestion(&provenance)?;
    if model_used != suggestion.model_used {
        return Err(ComplianceError::new("推理日志模型与来源记录不一致"));
    }
    let company_id = active_company_id(conn)?;
    let target = conn
        .query_row(
            "SELECT a.id, a.content, a.regulation_file_id
             FROM articles a JOIN regulation_files r ON r.id = a.regulation_file_id
             WHERE a.id = ?",
            [&target_article_id],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, String>(2)?)),
        )
        .optional()?;
    let Some((target_id, target_content, regulation_file_id)) = target else {
        return Err(ComplianceError::new("推理建议目标条款不存在"));
    };
    let current_hash = sha256_hex(target_content.as_bytes());
    if suggestion.target_article_id != target_id
        || suggestion.target_content_hash != current_hash
        || suggestion.target_content != target_content
        || target_article_content.as_deref() != Some(target_content.as_str())
    {
        return Err(ComplianceError::new("目标条款已变化，推理建议已过期"));
    }

    let mut citation_rows = Vec::new();
    for citation in suggestion.citations {
        let article_id = citation.get("articleId").and_then(Value::as_str).unwrap_or("");
        let cited = conn
            .query_row(
                "SELECT a.id, a.content, a.article_number, a.assessment_status,
                    a.judgment_method, a.is_compliant, r.regulation_name
                 FROM articles a JOIN regulation_files r ON r.id = a.regulation_file_id
                 WHERE a.id = ?",
                [article_id],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, Option<String>>(3)?,
                        row.get::<_, Option<String>>(4)?,
                        row.get::<_, Option<i64>>(5)?,
                        row.get::<_, String>(6)?,
                    ))
                },
            )
            .optional()?;
        let Some((id, content, article_number, assessment_status, judgment_method, is_compliant, regulation_name)) =
            cited
        else {
            return Err(ComplianceError::new("引用条款已变化或不属于当前企业数据库"));
        };
        let content_hash = sha256_hex(content.as_bytes());
        let cited_hash = citation.get("contentHash").and_then(Value::as_str).unwrap_or("");
        let cited_content = citation.get("content").and_then(Value::as_str).unwrap_or("");
        if content_hash != cited_hash || cited_content != content {
            return Err(ComplianceError::new("引用条款已变化或不属于当前企业数据库"));
        }
        let current_status = get_assessment_status(&ComplianceArticleLike {
            assessment_status,
            is_compliant: is_compliant.map(LegacyCompliant::Int),
            judgment_method,
        });
        if citation.get("assessmentStatus").and_then(Value::as_str) != Some(current_status.as_str()) {
            return Err(ComplianceError::new("引用条款评价状态已变化，推理建议已过期"));
        }
        citation_rows.push(CitedRow {
            id,
            regulation_name,
            article_number,
            similarity: citation.get("similarity").and_then(Value::as_f64),
        });
    }

    for evidence in suggestion.evidence {
        let evidence_article = evidence.get("articleId").and_then(Value::as_str).unwrap_or("");
        if evidence_article != target_id {
            return Err(ComplianceError::new("证据附件未关联到目标条款"));
        }
        let evidence_id = evidence.get("id").and_then(Value::as_str).unwrap_or("");
        let evidence_row = conn
            .query_row(
                "SELECT sha256, note, storage_name, byte_size FROM article_evidence
                 WHERE id = ? AND company_id = ? AND article_id = ?",
                rusqlite::params![evidence_id, company_id, evidence_article],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, i64>(3)?,
                    ))
                },
            )
            .optional()?;
        let Some((sha256, note, storage_name, byte_size)) = evidence_row else {
            return Err(ComplianceError::new("证据附件已变化或不属于当前企业"));
        };
        if sha256 != evidence.get("sha256").and_then(Value::as_str).unwrap_or("") {
            return Err(ComplianceError::new("证据附件已变化或不属于当前企业"));
        }
        let expected_note = evidence.get("note").and_then(Value::as_str).unwrap_or("");
        if note != expected_note || note.trim().is_empty() {
            return Err(ComplianceError::new("企业证据人工备注已变化或为空，推理建议已过期"));
        }
        let file_path = verified_evidence_path(data_path, &storage_name)?;
        let bytes = fs::read(&file_path)?;
        if bytes.len() as i64 != byte_size
            || bytes.len() as u64 > MAX_EVIDENCE_BYTES
            || sha256_hex(&bytes) != sha256
        {
            return Err(ComplianceError::new("证据附件文件大小或哈希校验失败"));
        }
    }

    let primary = &citation_rows[0];
    let confidence = match confidence {
        None => None,
        Some(value) if value.is_finite() && (0.0..=100.0).contains(&value) => Some(value),
        Some(_) => return Err(ComplianceError::new("推理日志置信度无效")),
    };
    let matched: Vec<MatchedArticle> = match matched_articles {
        Some(value) => serde_json::from_str(&value).unwrap_or_default(),
        None => Vec::new(),
    };
    let matched_similarity = matched
        .iter()
        .find(|item| item.article_id == primary.id)
        .and_then(|item| item.similarity);
    let similarity = primary.similarity.or(matched_similarity).filter(|value| {
        value.is_finite() && (0.0..=100.0).contains(value)
    });
    let logic = normalize_logic_chain(logic_chain.as_deref());
    let now = now_ms();
    let conclusion = suggestion.conclusion;
    let generated_at = suggestion.generated_at;
    let provenance_model = suggestion.model_used.to_string();
    let changed = conn.execute(
        "UPDATE articles SET
            is_compliant = ?, assessment_status = ?, judgment_method = 'manual',
            judgment_time = ?, judgment_confidence = NULL,
            reasoning_source_article_id = ?, reasoning_source_regulation_name = ?,
            reasoning_source_article_number = ?, reasoning_similarity = ?,
            reasoning_logic_chain = ?, reasoning_confidence = ?, reasoning_model_used = ?,
            reasoning_timestamp = ?
         WHERE id = ?",
        rusqlite::params![
            if conclusion { 1 } else { 0 },
            if conclusion { "compliant" } else { "non_compliant" },
            now,
            primary.id,
            primary.regulation_name,
            primary.article_number,
            similarity,
            logic,
            confidence,
            provenance_model,
            generated_at,
            target_id,
        ],
    )?;
    if changed != 1 {
        return Err(ComplianceError::new("更新目标条款失败"));
    }
    let mut audit = provenance;
    audit.as_object_mut().expect("object").insert(
        "userAdoption".to_string(),
        serde_json::json!({
            "action": "accepted",
            "conclusion": conclusion,
            "adoptedAt": now,
        }),
    );
    let logged = conn.execute(
        "UPDATE reasoning_logs SET user_action = 'accepted', override_value = NULL,
            override_reason = NULL, provenance_json = ? WHERE id = ?",
        rusqlite::params![audit.to_string(), log_id],
    )?;
    if logged != 1 {
        return Err(ComplianceError::new("写入推理建议采纳记录失败"));
    }
    update_regulation_stats(conn, &regulation_file_id)?;
    get_article_by_id(conn, &target_id)?.ok_or_else(|| ComplianceError::new("读取更新后的条款失败"))
}
