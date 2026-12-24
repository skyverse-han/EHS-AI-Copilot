use rusqlite::{Connection, OptionalExtension};

use crate::compliance::{
    assessment_status_to_legacy_value, get_assessment_status, map_is_compliant_from_db,
    AssessmentStatus, ComplianceArticleLike, IsCompliant, LegacyCompliant,
};
use crate::db::{now_ms, SqlVal};
use crate::error::Result;
use crate::regulation_files::update_regulation_stats;
use crate::search::refresh_article_search_index;
use crate::types::{
    falsy_f64, falsy_text, ArticleColumns, ArticleReasoning, ArticleStatusUpdate, JudgmentMethod,
    NonComplianceDetail, RegulationArticle,
};

pub(crate) fn columns_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<ArticleColumns> {
    let score = match row.as_ref().column_index("score") {
        Ok(index) => row.get(index)?,
        Err(_) => None,
    };
    let regulation_name = match row.as_ref().column_index("regulation_name") {
        Ok(index) => row.get(index)?,
        Err(_) => None,
    };
    Ok(ArticleColumns {
        id: row.get("id")?,
        regulation_file_id: row.get("regulation_file_id")?,
        article_number: row.get("article_number")?,
        title: row.get("title")?,
        content: row.get("content")?,
        content_hash: row.get("content_hash")?,
        is_compliant: row.get("is_compliant")?,
        assessment_status: row.get("assessment_status")?,
        judgment_method: row.get("judgment_method")?,
        judgment_time: row.get("judgment_time")?,
        judgment_confidence: row.get("judgment_confidence")?,
        notes: row.get("notes")?,
        source_anchor: row.get("source_anchor")?,
        non_compliance_description: row.get("non_compliance_description")?,
        non_compliance_remediation_plan: row.get("non_compliance_remediation_plan")?,
        non_compliance_responsible_person: row.get("non_compliance_responsible_person")?,
        non_compliance_deadline: row.get("non_compliance_deadline")?,
        reasoning_source_article_id: row.get("reasoning_source_article_id")?,
        reasoning_source_regulation_name: row.get("reasoning_source_regulation_name")?,
        reasoning_source_article_number: row.get("reasoning_source_article_number")?,
        reasoning_similarity: row.get("reasoning_similarity")?,
        reasoning_logic_chain: row.get("reasoning_logic_chain")?,
        reasoning_confidence: row.get("reasoning_confidence")?,
        reasoning_model_used: row.get("reasoning_model_used")?,
        reasoning_timestamp: row.get("reasoning_timestamp")?,
        regulation_name,
        score,
    })
}

pub(crate) fn article_from_columns(row: &ArticleColumns) -> RegulationArticle {
    let like = ComplianceArticleLike {
        assessment_status: row.assessment_status.clone(),
        is_compliant: row.is_compliant.map(LegacyCompliant::Int),
        judgment_method: row.judgment_method.clone(),
    };
    let status = get_assessment_status(&like);
    let mut article = RegulationArticle {
        id: row.id.clone(),
        regulation_file_id: row.regulation_file_id.clone(),
        article_number: row.article_number.clone(),
        title: row.title.clone(),
        content: row.content.clone(),
        content_hash: row.content_hash.clone().unwrap_or_default(),
        source_anchor: None,
        is_compliant: map_is_compliant_from_db(
            row.is_compliant,
            row.judgment_method.as_deref(),
            Some(status.as_str()),
        ),
        judgment_method: JudgmentMethod::parse(row.judgment_method.as_deref().unwrap_or("")),
        judgment_time: row.judgment_time,
        judgment_confidence: row.judgment_confidence,
        notes: row.notes.clone(),
        non_compliance_detail: None,
        reasoning_result: None,
        regulation_name: row.regulation_name.clone(),
    };
    if let Some(anchor) = row.source_anchor.as_deref() {
        if let Ok(parsed) = serde_json::from_str(anchor) {
            article.source_anchor = Some(parsed);
        }
    }
    if let Some(description) = row
        .non_compliance_description
        .clone()
        .filter(|value| !value.is_empty())
    {
        article.non_compliance_detail = Some(NonComplianceDetail {
            description,
            remediation_plan: row.non_compliance_remediation_plan.clone().unwrap_or_default(),
            responsible_person: row
                .non_compliance_responsible_person
                .clone()
                .unwrap_or_default(),
            deadline: row.non_compliance_deadline.clone().unwrap_or_default(),
        });
    }
    if let Some(source_id) = row
        .reasoning_source_article_id
        .clone()
        .filter(|value| !value.is_empty())
    {
        article.reasoning_result = Some(ArticleReasoning {
            source_article_id: source_id,
            source_regulation_name: row.reasoning_source_regulation_name.clone(),
            source_article_number: row.reasoning_source_article_number.clone(),
            similarity: row.reasoning_similarity,
            logic_chain: row.reasoning_logic_chain.clone(),
            confidence: row.reasoning_confidence,
            model_used: row.reasoning_model_used.clone(),
            timestamp: row.reasoning_timestamp,
        });
    }
    article
}

fn like_from_article(article: &RegulationArticle) -> ComplianceArticleLike {
    ComplianceArticleLike {
        assessment_status: None,
        is_compliant: Some(match article.is_compliant {
            IsCompliant::True => LegacyCompliant::Bool(true),
            IsCompliant::False => LegacyCompliant::Bool(false),
            IsCompliant::NotApplicable => LegacyCompliant::NotApplicable,
            IsCompliant::Unassessed => LegacyCompliant::Null,
        }),
        judgment_method: Some(article.judgment_method.as_str().to_string()),
    }
}

fn stored_method(status: AssessmentStatus, method: JudgmentMethod) -> JudgmentMethod {
    if status == AssessmentStatus::Unassessed {
        JudgmentMethod::PendingReview
    } else if matches!(method, JudgmentMethod::Manual | JudgmentMethod::Auto) {
        method
    } else {
        JudgmentMethod::PendingReview
    }
}

pub fn get_articles_by_regulation_id(
    conn: &Connection,
    regulation_file_id: &str,
) -> Result<Vec<RegulationArticle>> {
    let mut stmt = conn.prepare(
        "SELECT * FROM articles WHERE regulation_file_id = ? ORDER BY rowid",
    )?;
    let rows = stmt.query_map([regulation_file_id], columns_from_row)?;
    rows.map(|row| Ok(article_from_columns(&row?)))
        .collect()
}

pub fn get_article_by_id(conn: &Connection, id: &str) -> Result<Option<RegulationArticle>> {
    let row = conn
        .query_row("SELECT * FROM articles WHERE id = ?", [id], columns_from_row)
        .optional()?;
    Ok(row.map(|columns| article_from_columns(&columns)))
}

pub fn insert_article(conn: &Connection, article: &RegulationArticle) -> Result<()> {
    let status = get_assessment_status(&like_from_article(article));
    let method = stored_method(status, article.judgment_method);
    conn.execute(
        "INSERT INTO articles (
            id, regulation_file_id, article_number, title, content, content_hash,
            is_compliant, assessment_status, judgment_method, judgment_time, judgment_confidence, notes, source_anchor,
            non_compliance_description, non_compliance_remediation_plan,
            non_compliance_responsible_person, non_compliance_deadline,
            reasoning_source_article_id, reasoning_source_regulation_name,
            reasoning_source_article_number, reasoning_similarity,
            reasoning_logic_chain, reasoning_confidence, reasoning_model_used,
            reasoning_timestamp
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        rusqlite::params_from_iter([
            SqlVal::Text(article.id.clone()),
            SqlVal::Text(article.regulation_file_id.clone()),
            SqlVal::Text(article.article_number.clone()),
            article
                .title
                .clone()
                .map(SqlVal::Text)
                .unwrap_or(SqlVal::Null),
            SqlVal::Text(article.content.clone()),
            SqlVal::Text(article.content_hash.clone()),
            assessment_status_to_legacy_value(status)
                .map(SqlVal::Int)
                .unwrap_or(SqlVal::Null),
            SqlVal::Text(status.as_str().to_string()),
            SqlVal::Text(method.as_str().to_string()),
            article.judgment_time.map(SqlVal::Int).unwrap_or(SqlVal::Null),
            article
                .judgment_confidence
                .map(SqlVal::Real)
                .unwrap_or(SqlVal::Null),
            falsy_text(article.notes.as_deref())
                .map(SqlVal::Text)
                .unwrap_or(SqlVal::Null),
            match article.source_anchor.as_ref() {
                Some(anchor) => SqlVal::Text(anchor.to_string()),
                None => SqlVal::Null,
            },
            falsy_text(article.non_compliance_detail.as_ref().map(|item| item.description.as_str()))
                .map(SqlVal::Text)
                .unwrap_or(SqlVal::Null),
            falsy_text(
                article
                    .non_compliance_detail
                    .as_ref()
                    .map(|item| item.remediation_plan.as_str()),
            )
            .map(SqlVal::Text)
            .unwrap_or(SqlVal::Null),
            falsy_text(
                article
                    .non_compliance_detail
                    .as_ref()
                    .map(|item| item.responsible_person.as_str()),
            )
            .map(SqlVal::Text)
            .unwrap_or(SqlVal::Null),
            falsy_text(article.non_compliance_detail.as_ref().map(|item| item.deadline.as_str()))
                .map(SqlVal::Text)
                .unwrap_or(SqlVal::Null),
            falsy_text(
                article
                    .reasoning_result
                    .as_ref()
                    .map(|item| item.source_article_id.as_str()),
            )
            .map(SqlVal::Text)
            .unwrap_or(SqlVal::Null),
            falsy_text(
                article
                    .reasoning_result
                    .as_ref()
                    .and_then(|item| item.source_regulation_name.as_deref()),
            )
            .map(SqlVal::Text)
            .unwrap_or(SqlVal::Null),
            falsy_text(
                article
                    .reasoning_result
                    .as_ref()
                    .and_then(|item| item.source_article_number.as_deref()),
            )
            .map(SqlVal::Text)
            .unwrap_or(SqlVal::Null),
            falsy_f64(article.reasoning_result.as_ref().and_then(|item| item.similarity))
                .map(SqlVal::Real)
                .unwrap_or(SqlVal::Null),
            falsy_text(
                article
                    .reasoning_result
                    .as_ref()
                    .and_then(|item| item.logic_chain.as_deref()),
            )
            .map(SqlVal::Text)
            .unwrap_or(SqlVal::Null),
            falsy_f64(article.reasoning_result.as_ref().and_then(|item| item.confidence))
                .map(SqlVal::Real)
                .unwrap_or(SqlVal::Null),
            falsy_text(
                article
                    .reasoning_result
                    .as_ref()
                    .and_then(|item| item.model_used.as_deref()),
            )
            .map(SqlVal::Text)
            .unwrap_or(SqlVal::Null),
            article
                .reasoning_result
                .as_ref()
                .and_then(|item| item.timestamp)
                .map(SqlVal::Int)
                .unwrap_or(SqlVal::Null),
        ]),
    )?;
    refresh_article_search_index(conn, &article.id)?;
    Ok(())
}

pub fn update_article_status(
    conn: &Connection,
    article_id: &str,
    is_compliant: IsCompliant,
    method: JudgmentMethod,
    confidence: Option<f64>,
) -> Result<()> {
    let status = match is_compliant {
        IsCompliant::True => AssessmentStatus::Compliant,
        IsCompliant::False => AssessmentStatus::NonCompliant,
        IsCompliant::NotApplicable => AssessmentStatus::NotApplicable,
        IsCompliant::Unassessed => AssessmentStatus::Unassessed,
    };
    let judgment_method = if status == AssessmentStatus::Unassessed {
        JudgmentMethod::PendingReview
    } else {
        method
    };
    conn.execute(
        "UPDATE articles SET
            is_compliant = ?, assessment_status = ?, judgment_method = ?, judgment_time = ?, judgment_confidence = ?
         WHERE id = ?",
        rusqlite::params![
            assessment_status_to_legacy_value(status),
            status.as_str(),
            judgment_method.as_str(),
            now_ms(),
            falsy_f64(confidence),
            article_id,
        ],
    )?;
    if let Some(file_id) = conn
        .query_row(
            "SELECT regulation_file_id FROM articles WHERE id = ?",
            [article_id],
            |row| row.get::<_, String>(0),
        )
        .optional()?
    {
        update_regulation_stats(conn, &file_id)?;
    }
    Ok(())
}

fn normalise_status(value: Option<IsCompliant>, explicit: Option<AssessmentStatus>) -> AssessmentStatus {
    if let Some(status) = explicit {
        return status;
    }
    match value {
        Some(IsCompliant::True) => AssessmentStatus::Compliant,
        Some(IsCompliant::False) => AssessmentStatus::NonCompliant,
        Some(IsCompliant::NotApplicable) => AssessmentStatus::NotApplicable,
        _ => AssessmentStatus::Unassessed,
    }
}

pub fn batch_update_article_status(
    conn: &Connection,
    article_ids: &[String],
    is_compliant: IsCompliant,
    method: Option<&str>,
    confidence: Option<f64>,
) -> Result<usize> {
    let mut seen = std::collections::HashSet::new();
    let ids: Vec<&str> = article_ids
        .iter()
        .filter(|id| !id.is_empty() && seen.insert(id.as_str()))
        .map(String::as_str)
        .collect();
    if ids.is_empty() {
        return Ok(0);
    }
    let status = normalise_status(Some(is_compliant), None);
    let source = match method {
        Some("auto") => "auto",
        Some("manual") => "manual",
        _ => "pending_review",
    };
    let now = now_ms();
    crate::db::with_write_tx(conn, |conn| {
        let mut file_ids = Vec::new();
        for id in &ids {
            let file_id: Option<String> = conn
                .query_row(
                    "SELECT regulation_file_id FROM articles WHERE id = ?",
                    [id],
                    |row| row.get(0),
                )
                .optional()?;
            let Some(file_id) = file_id else {
                continue;
            };
            if !file_ids.iter().any(|existing: &String| existing == &file_id) {
                file_ids.push(file_id);
            }
            conn.execute(
                "UPDATE articles SET
                    is_compliant = ?, assessment_status = ?, judgment_method = ?,
                    judgment_time = ?, judgment_confidence = ?
                 WHERE id = ?",
                rusqlite::params![
                    assessment_status_to_legacy_value(status),
                    status.as_str(),
                    if status == AssessmentStatus::Unassessed {
                        "pending_review"
                    } else {
                        source
                    },
                    now,
                    falsy_f64(confidence),
                    id,
                ],
            )?;
        }
        for file_id in file_ids {
            update_regulation_stats(conn, &file_id)?;
        }
        Ok(())
    })?;
    let mut count = 0;
    for id in ids {
        let exists: Option<i64> = conn
            .query_row("SELECT 1 FROM articles WHERE id = ?", [id], |row| row.get(0))
            .optional()?;
        if exists.is_some() {
            count += 1;
        }
    }
    Ok(count)
}

fn resolve_update_id(update: &ArticleStatusUpdate) -> Option<String> {
    if let Some(article_id) = update.article_id.as_ref().filter(|value| !value.is_empty()) {
        return Some(article_id.clone());
    }
    update.id.clone()
}

pub fn batch_update_articles(conn: &Connection, updates: &[ArticleStatusUpdate]) -> Result<usize> {
    let rows: Vec<&ArticleStatusUpdate> = updates
        .iter()
        .filter(|update| resolve_update_id(update).is_some())
        .collect();
    if rows.is_empty() {
        return Ok(0);
    }
    crate::db::with_write_tx(conn, |conn| {
        let mut updated = 0usize;
        for update in &rows {
            let article_id = resolve_update_id(update).expect("filtered");
            let status = normalise_status(update.is_compliant, update.status);
            let requested = update
                .method
                .as_deref()
                .or(update.judgment_method.as_deref());
            let method = if requested == Some("auto") || requested == Some("manual") {
                requested.unwrap()
            } else {
                "pending_review"
            };
            let stored_method = if status == AssessmentStatus::Unassessed {
                "pending_review"
            } else {
                method
            };
            let detail = update.non_compliance_detail.as_ref();
            updated += conn.execute(
                "UPDATE articles SET
                    is_compliant = ?, assessment_status = ?, judgment_method = ?,
                    judgment_time = ?, judgment_confidence = ?, notes = ?,
                    non_compliance_description = ?, non_compliance_remediation_plan = ?,
                    non_compliance_responsible_person = ?, non_compliance_deadline = ?
                 WHERE id = ?",
                rusqlite::params![
                    assessment_status_to_legacy_value(status),
                    status.as_str(),
                    stored_method,
                    now_ms(),
                    update.confidence.or(update.judgment_confidence),
                    update.notes.clone(),
                    detail.map(|item| item.description.clone()),
                    detail.map(|item| item.remediation_plan.clone()),
                    detail.map(|item| item.responsible_person.clone()),
                    detail.map(|item| item.deadline.clone()),
                    article_id,
                ],
            )?;
        }
        let ids: Vec<String> = rows.iter().filter_map(|update| resolve_update_id(update)).collect();
        let placeholders = vec!["?"; ids.len()].join(",");
        let mut stmt = conn.prepare(&format!(
            "SELECT DISTINCT regulation_file_id FROM articles WHERE id IN ({placeholders})"
        ))?;
        let file_ids: Vec<String> = stmt
            .query_map(rusqlite::params_from_iter(ids.iter()), |row| row.get(0))?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        for file_id in file_ids {
            update_regulation_stats(conn, &file_id)?;
        }
        Ok(updated)
    })
}

pub fn update_article_note(conn: &Connection, article_id: &str, notes: &str) -> Result<()> {
    conn.execute(
        "UPDATE articles SET notes = ? WHERE id = ?",
        [notes, article_id],
    )?;
    Ok(())
}

pub fn update_article_content(conn: &Connection, article_id: &str, content: &str) -> Result<()> {
    let content = content.trim();
    if content.is_empty() {
        return Err(crate::error::ComplianceError::new("请填写条款内容"));
    }
    let hash = crate::db::sha256_hex(content.as_bytes());
    let changed = conn.execute(
        "UPDATE articles SET content = ?, content_hash = ? WHERE id = ?",
        rusqlite::params![content, hash, article_id],
    )?;
    if changed == 0 {
        return Err(crate::error::ComplianceError::new("条款不存在"));
    }
    refresh_article_search_index(conn, article_id)?;
    Ok(())
}

pub fn update_article_non_compliance(
    conn: &Connection,
    article_id: &str,
    detail: &NonComplianceDetail,
) -> Result<()> {
    conn.execute(
        "UPDATE articles SET
            non_compliance_description = ?, non_compliance_remediation_plan = ?,
            non_compliance_responsible_person = ?, non_compliance_deadline = ?
         WHERE id = ?",
        rusqlite::params![
            detail.description,
            detail.remediation_plan,
            detail.responsible_person,
            detail.deadline,
            article_id,
        ],
    )?;
    Ok(())
}

pub fn update_article_reasoning(
    conn: &Connection,
    article_id: &str,
    reasoning: &ArticleReasoning,
) -> Result<()> {
    conn.execute(
        "UPDATE articles SET
            reasoning_source_article_id = ?, reasoning_source_regulation_name = ?,
            reasoning_source_article_number = ?, reasoning_similarity = ?,
            reasoning_logic_chain = ?, reasoning_confidence = ?,
            reasoning_model_used = ?, reasoning_timestamp = ?
         WHERE id = ?",
        rusqlite::params![
            reasoning.source_article_id,
            reasoning.source_regulation_name,
            reasoning.source_article_number,
            reasoning.similarity,
            reasoning.logic_chain,
            reasoning.confidence,
            reasoning.model_used,
            now_ms(),
            article_id,
        ],
    )?;
    Ok(())
}

pub fn get_all_judged_articles(conn: &Connection) -> Result<Vec<RegulationArticle>> {
    let mut stmt = conn.prepare(
        "SELECT a.*, r.regulation_name FROM articles a
         JOIN regulation_files r ON a.regulation_file_id = r.id
         WHERE COALESCE(a.assessment_status,
           CASE WHEN a.judgment_method = 'not_applicable' THEN 'not_applicable'
                WHEN a.is_compliant = 1 THEN 'compliant'
                WHEN a.is_compliant = 0 THEN 'non_compliant'
                ELSE 'unassessed' END
         ) IN ('compliant', 'non_compliant', 'not_applicable')
         ORDER BY a.judgment_time DESC",
    )?;
    let rows = stmt.query_map([], columns_from_row)?;
    rows.map(|row| Ok(article_from_columns(&row?))).collect()
}

pub fn batch_insert_articles(conn: &Connection, articles: &[RegulationArticle]) -> Result<()> {
    crate::db::with_write_tx(conn, |conn| {
        for article in articles {
            let anchor = article
                .source_anchor
                .as_ref()
                .map(serde_json::Value::to_string);
            conn.execute(
                "INSERT INTO articles (
                    id, regulation_file_id, article_number, title, content, content_hash,
                    is_compliant, assessment_status, judgment_method, judgment_time, judgment_confidence, source_anchor
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                rusqlite::params![
                    article.id,
                    article.regulation_file_id,
                    article.article_number,
                    article.title,
                    article.content,
                    article.content_hash.as_str(),
                    Option::<i64>::None,
                    "unassessed",
                    "pending_review",
                    Option::<i64>::None,
                    Option::<f64>::None,
                    anchor,
                ],
            )?;
            refresh_article_search_index(conn, &article.id)?;
        }
        Ok(())
    })
}
