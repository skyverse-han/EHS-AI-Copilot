use std::collections::HashMap;
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::date::is_expires_on;
use crate::error::{utf16_len, RegulationError};
use crate::model::{ChangeKind, LegalStatus, ReviewStatus};
use crate::schema::prepare;
use crate::text::{comparable_article_text, js_trim, normalize_number};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RegulationVersionMetadata {
    pub series_id: String,
    pub sequence: i64,
    pub label: String,
    pub legal_status: LegalStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expires_on: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub document_number: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub jurisdiction: Option<String>,
    pub is_latest: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RegulationVersionFile {
    pub id: String,
    pub title: String,
    pub file_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub publish_org: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub publish_date: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effective_date: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<RegulationVersionMetadata>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LinkRegulationVersionsInput {
    pub older_file_id: String,
    pub newer_file_id: String,
    pub older_label: Option<String>,
    pub newer_label: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UpdateRegulationVersionMetadataInput {
    pub file_id: String,
    pub label: String,
    pub legal_status: LegalStatus,
    pub expires_on: Option<String>,
    pub document_number: Option<String>,
    pub jurisdiction: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RegulationVersionComparison {
    pub id: String,
    pub older_file_id: String,
    pub newer_file_id: String,
    pub unchanged_count: i64,
    pub change_count: i64,
    pub pending_count: i64,
    pub created_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RegulationVersionChange {
    pub id: String,
    pub article_number: String,
    pub kind: ChangeKind,
    pub status: ReviewStatus,
    pub note: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reviewed_at: Option<i64>,
    pub impact_count: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RegulationVersionArticle {
    pub article_id: String,
    pub file_id: String,
    pub number: String,
    pub title: String,
    pub content: String,
    pub assessment_status: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RegulationVersionImpact {
    pub kind: String,
    pub entity_id: String,
    pub title: String,
    pub article_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RegulationVersionChangeDetail {
    pub change: RegulationVersionChange,
    pub before: Vec<RegulationVersionArticle>,
    pub after: Vec<RegulationVersionArticle>,
    pub impacts: Vec<RegulationVersionImpact>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SetRegulationVersionReviewInput {
    pub change_id: String,
    pub status: ReviewStatus,
    pub note: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RegulationVersionOverview {
    pub files: Vec<RegulationVersionFile>,
    pub comparisons: Vec<RegulationVersionComparison>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RegulationVersionComparisonDetail {
    pub comparison: RegulationVersionComparison,
    pub changes: Vec<RegulationVersionChange>,
}

struct ParsedLink {
    older: String,
    newer: String,
    older_label: Option<String>,
    newer_label: Option<String>,
}

struct ArticlePair {
    number: String,
    before: Vec<RegulationVersionArticle>,
    after: Vec<RegulationVersionArticle>,
}

enum PairClass {
    Unchanged,
    Change(ChangeKind),
}

const COMPARISON_SQL: &str = "
SELECT comp.id, comp.older_file_id, comp.newer_file_id, comp.unchanged_count, comp.created_at,
  (SELECT COUNT(*) FROM regulation_version_changes WHERE comparison_id = comp.id),
  (SELECT COUNT(*) FROM regulation_version_changes WHERE comparison_id = comp.id AND review_status = 'pending')
FROM regulation_version_comparisons comp
";

const IMPACT_SQL: &str = "
WITH source_articles AS (
  SELECT CAST(value AS TEXT) AS id FROM json_each(?1)
),
references_found(kind, entityId, title, articleId) AS (
  SELECT 'reasoning', log.id,
    COALESCE(NULLIF(subject.title, ''), subject.article_number, '条款推理记录'),
    log.target_article_id
  FROM reasoning_logs log
  LEFT JOIN articles subject ON subject.id = log.target_article_id
  JOIN source_articles source ON source.id = log.target_article_id
  UNION ALL
  SELECT 'reasoning', log.id,
    COALESCE(NULLIF(subject.title, ''), subject.article_number, '条款推理记录'),
    source.id
  FROM reasoning_logs log
  LEFT JOIN articles subject ON subject.id = log.target_article_id
  JOIN json_each(CASE WHEN json_valid(log.matched_articles) THEN log.matched_articles END) citation
  JOIN source_articles source
    ON source.id = CASE WHEN citation.type = 'object' THEN json_extract(citation.value, '$.articleId') END
  UNION ALL
  SELECT 'risk', CAST(risk.id AS TEXT), risk.hazard_source, source.id
  FROM risk_candidate_adoptions adoption
  JOIN dp_risk_items risk ON risk.id = adoption.risk_id AND risk.company_id = adoption.company_id
  JOIN json_each(CASE WHEN json_valid(adoption.citations_json) THEN adoption.citations_json END) citation
  JOIN source_articles source
    ON source.id = CASE WHEN citation.type = 'object' THEN json_extract(citation.value, '$.articleId') END
  UNION ALL
  SELECT CASE adoption.kind WHEN 'control' THEN 'measure' ELSE 'inspection' END,
    CAST(adoption.item_id AS TEXT), COALESCE(measure.content, inspection.content), source.id
  FROM risk_followup_adoptions adoption
  JOIN dp_risk_items risk ON risk.id = adoption.risk_id AND risk.company_id = adoption.company_id
  LEFT JOIN dp_control_measures measure ON adoption.kind = 'control'
    AND measure.id = adoption.item_id AND measure.risk_item_id = risk.id
  LEFT JOIN dp_inspection_items inspection ON adoption.kind = 'inspection'
    AND inspection.id = adoption.item_id AND inspection.risk_item_id = risk.id
  JOIN json_each(CASE WHEN json_valid(adoption.citations_json) THEN adoption.citations_json END) citation
  JOIN source_articles source
    ON source.id = CASE WHEN citation.type = 'object' THEN json_extract(citation.value, '$.articleId') END
  WHERE measure.id IS NOT NULL OR inspection.id IS NOT NULL
  UNION ALL
  SELECT 'training', job.id,
    COALESCE(NULLIF(CASE WHEN json_valid(job.input) THEN json_extract(job.input, '$.topic') END, ''), '安全培训任务'),
    source.id
  FROM st_training_jobs job
  JOIN json_each(CASE WHEN json_valid(job.stage2_output) THEN job.stage2_output END, '$.regulations') citation
  JOIN source_articles source
    ON source.id = CASE WHEN citation.type = 'object' THEN json_extract(citation.value, '$.articleId') END
)
SELECT DISTINCT kind, entityId, title, articleId
FROM references_found
ORDER BY kind, entityId, articleId
";

pub fn get_regulation_version_overview(
    conn: &Connection,
) -> Result<RegulationVersionOverview, RegulationError> {
    prepare(conn)?;
    let mut files = conn.prepare(
        "SELECT file.id, file.regulation_name, file.file_name, file.publish_org, file.publish_date,
            file.effective_date, file.source_url, member.series_id, member.sequence, member.label,
            member.legal_status, member.expires_on, member.document_number, member.jurisdiction,
            NOT EXISTS (
              SELECT 1 FROM regulation_version_members later
              WHERE later.series_id = member.series_id AND later.sequence > member.sequence
            )
         FROM regulation_files file
         LEFT JOIN regulation_version_members member ON member.file_id = file.id
         ORDER BY file.upload_time DESC, file.id",
    )?;
    let files = files
        .query_map([], |row| {
            let series_id: Option<String> = row.get(7)?;
            let version = match series_id {
                Some(series_id) => Some(RegulationVersionMetadata {
                    series_id,
                    sequence: row.get(8)?,
                    label: row.get(9)?,
                    legal_status: LegalStatus::parse(&row.get::<_, String>(10)?)
                        .unwrap_or(LegalStatus::Unknown),
                    expires_on: row.get(11)?,
                    document_number: row.get(12)?,
                    jurisdiction: row.get(13)?,
                    is_latest: row.get::<_, i64>(14)? == 1,
                }),
                None => None,
            };
            Ok(RegulationVersionFile {
                id: row.get(0)?,
                title: row.get(1)?,
                file_name: row.get(2)?,
                publish_org: row.get(3)?,
                publish_date: row.get(4)?,
                effective_date: row.get(5)?,
                source_url: row.get(6)?,
                version,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    let mut comparisons = conn.prepare(&format!(
        "{COMPARISON_SQL} ORDER BY comp.created_at DESC, comp.rowid DESC"
    ))?;
    let comparisons = comparisons
        .query_map([], map_comparison)?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(RegulationVersionOverview { files, comparisons })
}

pub fn get_regulation_version_metadata(
    conn: &Connection,
    file_id: &str,
) -> Result<Option<RegulationVersionMetadata>, RegulationError> {
    prepare(conn)?;
    load_metadata(conn, file_id)
}

pub fn link_regulation_versions(
    conn: &mut Connection,
    input: &LinkRegulationVersionsInput,
) -> Result<RegulationVersionComparison, RegulationError> {
    prepare(conn)?;
    let parsed = parse_link(input)?;
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let comparison = link_tx(&tx, &parsed)?;
    tx.commit()?;
    Ok(comparison)
}

pub fn update_regulation_version_metadata(
    conn: &Connection,
    input: &UpdateRegulationVersionMetadataInput,
) -> Result<RegulationVersionMetadata, RegulationError> {
    prepare(conn)?;
    let file_id = require_id(&input.file_id)?;
    let label = require_label(&input.label)?;
    let expires_on = optional_expires(input.expires_on.as_deref())?;
    let document_number = optional_text(input.document_number.as_deref())?;
    let jurisdiction = optional_text(input.jurisdiction.as_deref())?;
    let changed = conn.execute(
        "UPDATE regulation_version_members
         SET label = ?1, legal_status = ?2, expires_on = ?3, document_number = ?4, jurisdiction = ?5
         WHERE file_id = ?6",
        params![
            label,
            input.legal_status.as_str(),
            expires_on,
            document_number,
            jurisdiction,
            file_id
        ],
    )?;
    if changed == 0 {
        return Err(RegulationError::not_found("该法规尚未关联版本"));
    }
    load_metadata(conn, &file_id)?.ok_or_else(|| RegulationError::not_found("该法规尚未关联版本"))
}

pub fn get_regulation_version_comparison(
    conn: &Connection,
    comparison_id: &str,
) -> Result<RegulationVersionComparisonDetail, RegulationError> {
    prepare(conn)?;
    let comparison = load_comparison(conn, comparison_id)?;
    let mut statement = conn.prepare(
        "SELECT id, number, kind, review_status, review_note, reviewed_at, impact_count
         FROM regulation_version_changes WHERE comparison_id = ?1 ORDER BY position",
    )?;
    let changes = statement
        .query_map(params![comparison_id], map_change)?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(RegulationVersionComparisonDetail {
        comparison,
        changes,
    })
}

pub fn get_regulation_version_change(
    conn: &Connection,
    change_id: &str,
) -> Result<RegulationVersionChangeDetail, RegulationError> {
    prepare(conn)?;
    let row = conn
        .query_row(
            "SELECT id, number, kind, review_status, review_note, reviewed_at, impact_count,
                before_json, after_json, impacts_json
             FROM regulation_version_changes WHERE id = ?1",
            params![change_id],
            |row| {
                Ok((
                    map_change(row)?,
                    row.get::<_, String>(7)?,
                    row.get::<_, String>(8)?,
                    row.get::<_, String>(9)?,
                ))
            },
        )
        .optional()?
        .ok_or_else(|| RegulationError::not_found("未找到此条款变动"))?;
    Ok(RegulationVersionChangeDetail {
        change: row.0,
        before: parse_json(&row.1)?,
        after: parse_json(&row.2)?,
        impacts: parse_json(&row.3)?,
    })
}

pub fn set_regulation_version_review(
    conn: &Connection,
    input: &SetRegulationVersionReviewInput,
) -> Result<RegulationVersionChange, RegulationError> {
    prepare(conn)?;
    let change_id = require_id(&input.change_id)?;
    let note = review_note(&input.note)?;
    let reviewed_at = match input.status {
        ReviewStatus::Reviewed => Some(unix_millis()),
        ReviewStatus::Pending => None,
    };
    conn.query_row(
        "UPDATE regulation_version_changes
         SET review_status = ?1, review_note = ?2, reviewed_at = ?3
         WHERE id = ?4
         RETURNING id, number, kind, review_status, review_note, reviewed_at, impact_count",
        params![input.status.as_str(), note, reviewed_at, change_id],
        map_change,
    )
    .optional()?
    .ok_or_else(|| RegulationError::not_found("未找到此条款变动"))
}

fn link_tx(
    conn: &Connection,
    input: &ParsedLink,
) -> Result<RegulationVersionComparison, RegulationError> {
    if let Some(id) = conn
        .query_row(
            "SELECT id FROM regulation_version_comparisons WHERE older_file_id = ?1 AND newer_file_id = ?2",
            params![input.older, input.newer],
            |row| row.get::<_, String>(0),
        )
        .optional()?
    {
        return load_comparison(conn, &id);
    }
    let older_exists = file_exists(conn, &input.older)?;
    let newer_exists = file_exists(conn, &input.newer)?;
    if !older_exists || !newer_exists {
        return Err(RegulationError::not_found("未找到所选法规"));
    }
    let older = load_metadata(conn, &input.older)?;
    if load_metadata(conn, &input.newer)?.is_some() {
        return Err(RegulationError::invalid(
            "新版已加入版本系列，请选择未关联的法规",
        ));
    }
    if let Some(older) = &older {
        if !older.is_latest {
            return Err(RegulationError::invalid(
                "请选择版本系列中最新的成员作为旧版",
            ));
        }
    }
    let series_id = older
        .as_ref()
        .map(|item| item.series_id.clone())
        .unwrap_or_else(|| Uuid::new_v4().to_string());
    let sequence = older.as_ref().map(|item| item.sequence).unwrap_or(1) + 1;
    if older.is_none() {
        let label = input
            .older_label
            .clone()
            .unwrap_or_else(|| "第 1 版".to_string());
        insert_member(conn, &input.older, &series_id, 1, &label)?;
    }
    let newer_label = input
        .newer_label
        .clone()
        .unwrap_or_else(|| format!("第 {sequence} 版"));
    insert_member(conn, &input.newer, &series_id, sequence, &newer_label)?;

    let before = list_articles(conn, &input.older)?;
    let after = list_articles(conn, &input.newer)?;
    let pairs = build_pairs(&before, &after);
    let classified = pairs
        .into_iter()
        .map(|pair| {
            let class = classify_pair(&pair);
            (pair, class)
        })
        .collect::<Vec<_>>();
    let change_count = classified
        .iter()
        .filter(|(_, class)| matches!(class, PairClass::Change(_)))
        .count();
    let unchanged = i64::try_from(classified.len() - change_count).unwrap_or(0);
    let source_articles = classified
        .iter()
        .filter(|(_, class)| matches!(class, PairClass::Change(_)))
        .flat_map(|(pair, _)| pair.before.iter().cloned())
        .collect::<Vec<_>>();
    let impacts = impacts_for_articles(conn, &source_articles)?;
    let id = Uuid::new_v4().to_string();
    conn.execute(
        "INSERT INTO regulation_version_comparisons(id, older_file_id, newer_file_id, unchanged_count, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![id, input.older, input.newer, unchanged, unix_millis()],
    )?;
    let mut position = 0i64;
    for (pair, class) in &classified {
        let PairClass::Change(kind) = class else {
            continue;
        };
        let references = pair
            .before
            .iter()
            .flat_map(|article| {
                impacts
                    .get(&article.article_id)
                    .cloned()
                    .unwrap_or_default()
            })
            .collect::<Vec<_>>();
        conn.execute(
            "INSERT INTO regulation_version_changes
                (id, comparison_id, position, number, kind, before_json, after_json, impacts_json, impact_count)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                Uuid::new_v4().to_string(),
                id,
                position,
                pair.number,
                kind.as_str(),
                to_json(&pair.before)?,
                to_json(&pair.after)?,
                to_json(&references)?,
                i64::try_from(references.len()).unwrap_or(0),
            ],
        )?;
        position += 1;
    }
    load_comparison(conn, &id)
}

fn insert_member(
    conn: &Connection,
    file_id: &str,
    series_id: &str,
    sequence: i64,
    label: &str,
) -> Result<(), RegulationError> {
    conn.execute(
        "INSERT INTO regulation_version_members(file_id, series_id, sequence, label) VALUES (?1, ?2, ?3, ?4)",
        params![file_id, series_id, sequence, label],
    )?;
    Ok(())
}

fn file_exists(conn: &Connection, file_id: &str) -> Result<bool, RegulationError> {
    let found = conn
        .query_row(
            "SELECT 1 FROM regulation_files WHERE id = ?1",
            params![file_id],
            |row| row.get::<_, i64>(0),
        )
        .optional()?;
    Ok(found.is_some())
}

fn load_metadata(
    conn: &Connection,
    file_id: &str,
) -> Result<Option<RegulationVersionMetadata>, RegulationError> {
    conn.query_row(
        "SELECT member.series_id, member.sequence, member.label, member.legal_status, member.expires_on,
            member.document_number, member.jurisdiction,
            NOT EXISTS (
              SELECT 1 FROM regulation_version_members later
              WHERE later.series_id = member.series_id AND later.sequence > member.sequence
            )
         FROM regulation_version_members member WHERE member.file_id = ?1",
        params![file_id],
        |row| {
            let status: String = row.get(3)?;
            Ok(RegulationVersionMetadata {
                series_id: row.get(0)?,
                sequence: row.get(1)?,
                label: row.get(2)?,
                legal_status: LegalStatus::parse(&status).unwrap_or(LegalStatus::Unknown),
                expires_on: row.get(4)?,
                document_number: row.get(5)?,
                jurisdiction: row.get(6)?,
                is_latest: row.get::<_, i64>(7)? == 1,
            })
        },
    )
    .optional()
    .map_err(RegulationError::from)
}

fn load_comparison(
    conn: &Connection,
    id: &str,
) -> Result<RegulationVersionComparison, RegulationError> {
    conn.query_row(
        &format!("{COMPARISON_SQL} WHERE comp.id = ?1"),
        params![id],
        map_comparison,
    )
    .optional()?
    .ok_or_else(|| RegulationError::not_found("未找到此版本比较"))
}

fn map_comparison(row: &rusqlite::Row<'_>) -> rusqlite::Result<RegulationVersionComparison> {
    Ok(RegulationVersionComparison {
        id: row.get(0)?,
        older_file_id: row.get(1)?,
        newer_file_id: row.get(2)?,
        unchanged_count: row.get(3)?,
        created_at: row.get(4)?,
        change_count: row.get(5)?,
        pending_count: row.get(6)?,
    })
}

fn map_change(row: &rusqlite::Row<'_>) -> rusqlite::Result<RegulationVersionChange> {
    let kind: String = row.get(2)?;
    let status: String = row.get(3)?;
    Ok(RegulationVersionChange {
        id: row.get(0)?,
        article_number: row.get(1)?,
        kind: ChangeKind::parse(&kind).unwrap_or(ChangeKind::Ambiguous),
        status: ReviewStatus::parse(&status).unwrap_or(ReviewStatus::Pending),
        note: row.get(4)?,
        reviewed_at: row.get(5)?,
        impact_count: row.get(6)?,
    })
}

fn list_articles(
    conn: &Connection,
    file_id: &str,
) -> Result<Vec<RegulationVersionArticle>, RegulationError> {
    let mut statement = conn.prepare(
        "SELECT id, regulation_file_id, article_number, COALESCE(title, ''), content, assessment_status
         FROM articles WHERE regulation_file_id = ?1 ORDER BY rowid",
    )?;
    let articles = statement
        .query_map(params![file_id], |row| {
            Ok(RegulationVersionArticle {
                article_id: row.get(0)?,
                file_id: row.get(1)?,
                number: row.get(2)?,
                title: row.get(3)?,
                content: row.get(4)?,
                assessment_status: row.get(5)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(articles)
}

fn build_pairs(
    before: &[RegulationVersionArticle],
    after: &[RegulationVersionArticle],
) -> Vec<ArticlePair> {
    let mut pairs = Vec::new();
    let mut index = HashMap::<String, usize>::new();
    for (side, articles) in [before, after].into_iter().enumerate() {
        for article in articles {
            let key = normalize_number(&article.number);
            let slot = if let Some(&slot) = index.get(&key) {
                slot
            } else {
                let slot = pairs.len();
                pairs.push(ArticlePair {
                    number: js_trim(&article.number).to_string(),
                    before: Vec::new(),
                    after: Vec::new(),
                });
                index.insert(key, slot);
                slot
            };
            if side == 0 {
                pairs[slot].before.push(article.clone());
            } else {
                pairs[slot].after.push(article.clone());
            }
        }
    }
    pairs
}

fn classify_pair(pair: &ArticlePair) -> PairClass {
    if pair.number.is_empty() || pair.before.len() > 1 || pair.after.len() > 1 {
        return PairClass::Change(ChangeKind::Ambiguous);
    }
    if pair.before.is_empty() {
        return PairClass::Change(ChangeKind::Added);
    }
    if pair.after.is_empty() {
        return PairClass::Change(ChangeKind::Removed);
    }
    let same_title = comparable_article_text(&pair.before[0].title)
        == comparable_article_text(&pair.after[0].title);
    let same_content = comparable_article_text(&pair.before[0].content)
        == comparable_article_text(&pair.after[0].content);
    if same_title && same_content {
        PairClass::Unchanged
    } else {
        PairClass::Change(ChangeKind::Changed)
    }
}

fn impacts_for_articles(
    conn: &Connection,
    articles: &[RegulationVersionArticle],
) -> Result<HashMap<String, Vec<RegulationVersionImpact>>, RegulationError> {
    let mut impacts = HashMap::<String, Vec<RegulationVersionImpact>>::new();
    if articles.is_empty() {
        return Ok(impacts);
    }
    for article in articles {
        let mut list = Vec::new();
        if article.assessment_status != "unassessed" {
            list.push(RegulationVersionImpact {
                kind: "assessment".to_string(),
                entity_id: article.article_id.clone(),
                article_id: article.article_id.clone(),
                title: assessment_title(article),
            });
        }
        impacts.insert(article.article_id.clone(), list);
    }
    let ids = serde_json::to_string(
        &articles
            .iter()
            .map(|article| &article.article_id)
            .collect::<Vec<_>>(),
    )
    .map_err(|_| RegulationError::invalid("条款差异无法写入"))?;
    let mut statement = conn.prepare(IMPACT_SQL)?;
    let rows = statement.query_map(params![ids], |row| {
        Ok((
            row.get::<_, Option<String>>(0)?,
            row.get::<_, Option<String>>(1)?,
            row.get::<_, Option<String>>(2)?,
            row.get::<_, Option<String>>(3)?,
        ))
    })?;
    for row in rows {
        let (kind, entity_id, title, article_id) = row?;
        if let (Some(kind), Some(entity_id), Some(article_id)) = (kind, entity_id, article_id) {
            if let Some(list) = impacts.get_mut(&article_id) {
                list.push(RegulationVersionImpact {
                    kind,
                    entity_id,
                    title: title.unwrap_or_default(),
                    article_id,
                });
            }
        }
    }
    Ok(impacts)
}

fn assessment_title(article: &RegulationVersionArticle) -> String {
    let parts = [article.number.as_str(), article.title.as_str()]
        .into_iter()
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>();
    if parts.is_empty() {
        "已评价条款".to_string()
    } else {
        parts.join(" ")
    }
}

fn parse_link(input: &LinkRegulationVersionsInput) -> Result<ParsedLink, RegulationError> {
    let older = require_id(&input.older_file_id)?;
    let newer = require_id(&input.newer_file_id)?;
    if older == newer {
        return Err(RegulationError::invalid("请选择两份不同的法规"));
    }
    Ok(ParsedLink {
        older,
        newer,
        older_label: optional_label(input.older_label.as_deref())?,
        newer_label: optional_label(input.newer_label.as_deref())?,
    })
}

fn require_id(value: &str) -> Result<String, RegulationError> {
    let trimmed = js_trim(value);
    if trimmed.is_empty() || utf16_len(trimmed) > 256 {
        return Err(invalid_request());
    }
    Ok(trimmed.to_string())
}

fn require_label(value: &str) -> Result<String, RegulationError> {
    let trimmed = js_trim(value);
    if trimmed.is_empty() || utf16_len(trimmed) > 200 {
        return Err(invalid_request());
    }
    Ok(trimmed.to_string())
}

fn optional_label(value: Option<&str>) -> Result<Option<String>, RegulationError> {
    let Some(value) = value else { return Ok(None) };
    let trimmed = js_trim(value);
    if utf16_len(trimmed) > 200 {
        return Err(invalid_request());
    }
    Ok(if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    })
}

fn optional_text(value: Option<&str>) -> Result<Option<String>, RegulationError> {
    let Some(value) = value else { return Ok(None) };
    let trimmed = js_trim(value);
    if utf16_len(trimmed) > 300 {
        return Err(invalid_request());
    }
    Ok(if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    })
}

fn optional_expires(value: Option<&str>) -> Result<Option<String>, RegulationError> {
    let Some(value) = value else { return Ok(None) };
    let trimmed = js_trim(value);
    if trimmed.is_empty() {
        return Ok(None);
    }
    if !is_expires_on(trimmed) {
        return Err(invalid_request());
    }
    Ok(Some(trimmed.to_string()))
}

fn review_note(value: &str) -> Result<String, RegulationError> {
    let trimmed = js_trim(value);
    if utf16_len(trimmed) > 10_000 {
        return Err(invalid_request());
    }
    Ok(trimmed.to_string())
}

fn invalid_request() -> RegulationError {
    RegulationError::invalid("法规版本请求参数无效")
}

fn unix_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

fn to_json<T: Serialize>(value: &T) -> Result<String, RegulationError> {
    serde_json::to_string(value).map_err(|_| RegulationError::invalid("条款差异无法写入"))
}

fn parse_json<T: for<'de> Deserialize<'de>>(value: &str) -> Result<T, RegulationError> {
    serde_json::from_str(value).map_err(|_| RegulationError::invalid("条款变动记录已损坏"))
}
