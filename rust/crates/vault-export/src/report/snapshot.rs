use std::collections::{HashMap, HashSet};

use rusqlite::{params, Connection};
use serde_json::Value;

use crate::compliance::{calculate_compliance_stats, get_assessment_status, suggestion_counts_in_evaluation};
use crate::db::{table_exists, CURRENT_SCHEMA_VERSION};
use crate::report::generator::{
    generate_enterprise_report, generate_single_regulation_report, render_scope_appendix, render_version_appendix,
    ReportRemediations,
};
use crate::types::{
    AssessmentStatus, EnterpriseInfo, GroundingCitation, GroundingContext, GroundingEvidence, GroundingSuggestion,
    LegacyCompliant, NonComplianceDetail, ReasoningHint, RegulationArticle, RegulationFile, RegulationScopeSnapshot,
    RemediationRef, SourceAnchor, VersionMeta,
};
use crate::util::{now_ms, sha256_text};

pub const MAX_SUGGESTIONS: usize = 500;

#[derive(Debug)]
pub struct ReportError {
    pub code: &'static str,
    pub message: String,
}

impl std::fmt::Display for ReportError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.message)
    }
}

impl std::error::Error for ReportError {}

impl ReportError {
    fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self { code, message: message.into() }
    }
}

pub const INVALID_PARAMS: &str = "INVALID_PARAMS";
pub const DB_NOT_READY: &str = "DB_NOT_READY";
pub const FILE_NOT_FOUND: &str = "FILE_NOT_FOUND";

#[derive(Debug, Clone)]
pub struct ReportBuildInput<'a> {
    pub company_id: &'a str,
    pub kind: ReportKind,
    pub regulation_file_id: Option<&'a str>,
    pub file_ids: Option<&'a [String]>,
    pub scope: Option<&'a RegulationScopeSnapshot>,
    pub enterprise: EnterpriseInfo,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReportKind {
    Single,
    Enterprise,
}

#[derive(Debug, Clone)]
pub struct ComplianceReportSnapshot {
    pub kind: ReportKind,
    pub title: String,
    pub content: String,
    pub files: Vec<RegulationFile>,
    pub articles: Vec<RegulationArticle>,
    pub context: GroundingContext,
}

#[derive(Debug, Clone)]
pub struct ComplianceExportSnapshot {
    pub files: Vec<RegulationFile>,
    pub articles: Vec<RegulationArticle>,
    pub articles_by_file_id: HashMap<String, Vec<RegulationArticle>>,
    pub context: GroundingContext,
}

pub fn hash_report_source_text(content: &str) -> String {
    sha256_text(content)
}

pub fn build_compliance_report_snapshot(
    conn: &Connection,
    input: ReportBuildInput<'_>,
) -> Result<ComplianceReportSnapshot, ReportError> {
    in_company(conn, input.company_id, || {
        if let Some(scope) = input.scope {
            let scoped: Vec<&str> = scope.files.iter().map(|file| file.file_id.as_str()).collect();
            let outside = match input.kind {
                ReportKind::Single => scoped.len() != 1 || scoped.first().copied() != input.regulation_file_id,
                ReportKind::Enterprise => input
                    .file_ids
                    .is_some_and(|ids| scoped.iter().any(|id| !ids.iter().any(|item| item == id))),
            };
            if outside {
                return Err(ReportError::new(INVALID_PARAMS, "确认的法规依据超出本次报告范围"));
            }
        }
        let requested: Option<Vec<String>> = if input.kind == ReportKind::Single {
            input.regulation_file_id.map(|id| vec![id.to_string()])
        } else if let Some(scope) = input.scope {
            Some(scope.files.iter().map(|file| file.file_id.clone()).collect())
        } else {
            input.file_ids.map(|ids| ids.to_vec())
        };
        let scope_resolved = input.scope.is_some();
        let collected = collect_regulations(conn, requested.as_deref(), scope_resolved)?;
        let mut appendix = String::new();
        if let Some(scope) = input.scope {
            appendix.push_str(&render_scope_appendix(scope, &collected.articles));
        } else {
            appendix.push_str(&render_version_appendix(&version_rows(conn, &collected.files)?));
        }
        let context = collect_grounding(conn, input.company_id, &collected.files, &collected.articles)?;
        let remediations = collect_remediations(conn, input.company_id, &collected.articles)?;
        let _ = CURRENT_SCHEMA_VERSION;
        if input.kind == ReportKind::Single {
            let file_id = input.regulation_file_id.unwrap_or("");
            let file = collected
                .files
                .iter()
                .find(|file| file.id == file_id)
                .ok_or_else(|| ReportError::new(FILE_NOT_FOUND, "法规文件不存在"))?;
            let file_articles = collected.articles_by_file_id.get(&file.id).cloned().unwrap_or_default();
            let content = generate_single_regulation_report(file, &file_articles, &input.enterprise, Some(&context), Some(&remediations))
                + &appendix;
            return Ok(ComplianceReportSnapshot {
                kind: ReportKind::Single,
                title: format!("合规报告 - {}", file.regulation_name),
                content,
                files: collected.files,
                articles: collected.articles,
                context,
            });
        }
        let name = if input.enterprise.name.is_empty() { "当前企业" } else { input.enterprise.name.as_str() };
        let content = generate_enterprise_report(&collected.files, &collected.articles, &input.enterprise, Some(&context), Some(&remediations))
            + &appendix;
        Ok(ComplianceReportSnapshot {
            kind: ReportKind::Enterprise,
            title: format!("企业整体合规报告 - {name}"),
            content,
            files: collected.files,
            articles: collected.articles,
            context,
        })
    })
}

pub fn build_compliance_export_snapshot(
    conn: &Connection,
    company_id: &str,
    file_ids: Option<&[String]>,
) -> Result<ComplianceExportSnapshot, ReportError> {
    in_company(conn, company_id, || {
        let collected = collect_regulations(conn, file_ids, false)?;
        let context = collect_grounding(conn, company_id, &collected.files, &collected.articles)?;
        Ok(ComplianceExportSnapshot {
            files: collected.files,
            articles: collected.articles,
            articles_by_file_id: collected.articles_by_file_id,
            context,
        })
    })
}

fn in_company<T>(conn: &Connection, company_id: &str, build: impl FnOnce() -> Result<T, ReportError>) -> Result<T, ReportError> {
    if company_id.trim().is_empty() {
        return Err(ReportError::new(INVALID_PARAMS, "当前企业 ID 无效"));
    }
    let found: Option<String> = conn
        .query_row("SELECT id FROM companies WHERE id = ?1", [company_id], |row| row.get(0))
        .ok();
    if found.is_none() {
        return Err(ReportError::new(DB_NOT_READY, "当前数据库不属于活动企业"));
    }
    let tx = conn.unchecked_transaction().map_err(|e| ReportError::new(DB_NOT_READY, e.to_string()))?;
    let value = build()?;
    tx.commit().map_err(|e| ReportError::new(DB_NOT_READY, e.to_string()))?;
    Ok(value)
}

struct Collected {
    files: Vec<RegulationFile>,
    articles_by_file_id: HashMap<String, Vec<RegulationArticle>>,
    articles: Vec<RegulationArticle>,
}

fn collect_regulations(conn: &Connection, requested: Option<&[String]>, scope_resolved: bool) -> Result<Collected, ReportError> {
    if !scope_resolved {
        if let Some(ids) = requested {
            if ids.len() > 1000 || ids.iter().any(|id| id.trim().is_empty()) {
                return Err(ReportError::new(INVALID_PARAMS, "法规文件范围无效"));
            }
        }
    }
    let all = load_files(conn)?;
    let files = if let Some(ids) = requested {
        let mut seen = HashSet::new();
        let mut files = Vec::new();
        for id in ids {
            if !seen.insert(id.clone()) {
                continue;
            }
            let Some(file) = all.iter().find(|file| file.id == *id) else {
                return Err(ReportError::new(FILE_NOT_FOUND, "指定的法规文件不存在"));
            };
            files.push(file.clone());
        }
        files
    } else {
        all
    };
    let mut articles_by_file_id = HashMap::new();
    let mut articles = Vec::new();
    let mut files_out = Vec::new();
    for mut file in files {
        let rows = load_articles(conn, &file.id)?;
        let stats = calculate_compliance_stats(&rows);
        file.article_count = stats.total;
        file.compliant_count = stats.compliant;
        file.non_compliant_count = stats.non_compliant;
        file.not_applicable_count = stats.not_applicable;
        file.unjudged_count = stats.unjudged;
        file.auto_judged_count = stats.auto_judged;
        file.manual_judged_count = stats.manual_judged;
        file.compliance_rate = stats.compliance_rate;
        articles.extend(rows.iter().cloned());
        articles_by_file_id.insert(file.id.clone(), rows);
        files_out.push(file);
    }
    Ok(Collected { files: files_out, articles_by_file_id, articles })
}

fn load_files(conn: &Connection) -> Result<Vec<RegulationFile>, ReportError> {
    let mut stmt = conn
        .prepare(
            "SELECT rf.id, rf.file_name, rf.file_type, rf.upload_time, rf.regulation_name, rf.publish_org,
                    rf.publish_date, rf.effective_date, c.name
             FROM regulation_files rf
             LEFT JOIN categories c ON rf.category_id = c.id
             ORDER BY rf.upload_time DESC",
        )
        .map_err(sql_err)?;
    let rows = stmt
        .query_map([], |row| {
            Ok(RegulationFile {
                id: row.get(0)?,
                file_name: row.get(1)?,
                file_type: row.get(2)?,
                upload_time: row.get(3)?,
                regulation_name: row.get(4)?,
                publish_org: row.get(5)?,
                publish_date: row.get(6)?,
                effective_date: row.get(7)?,
                category_name: row.get(8)?,
                article_count: 0,
                compliant_count: 0,
                non_compliant_count: 0,
                not_applicable_count: 0,
                unjudged_count: 0,
                auto_judged_count: 0,
                manual_judged_count: 0,
                compliance_rate: 0.0,
            })
        })
        .map_err(sql_err)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(sql_err)
}

fn load_articles(conn: &Connection, file_id: &str) -> Result<Vec<RegulationArticle>, ReportError> {
    let mut stmt = conn
        .prepare(
            "SELECT id, regulation_file_id, article_number, title, content, assessment_status, is_compliant,
                    judgment_method, judgment_time, judgment_confidence, notes, non_compliance_description,
                    non_compliance_remediation_plan, non_compliance_responsible_person, non_compliance_deadline,
                    source_anchor, reasoning_similarity
             FROM articles WHERE regulation_file_id = ?1 ORDER BY rowid",
        )
        .map_err(sql_err)?;
    let rows = stmt
        .query_map([file_id], |row| {
            let is_compliant: Option<i64> = row.get(6)?;
            let anchor: Option<String> = row.get(15)?;
            let similarity: Option<f64> = row.get(16)?;
            let description: Option<String> = row.get(11)?;
            let remediation_plan: Option<String> = row.get(12)?;
            let responsible_person: Option<String> = row.get(13)?;
            let deadline: Option<String> = row.get(14)?;
            Ok(RegulationArticle {
                id: row.get(0)?,
                regulation_file_id: row.get(1)?,
                article_number: row.get(2)?,
                title: row.get::<_, Option<String>>(3)?.unwrap_or_default(),
                content: row.get(4)?,
                assessment_status: row.get(5)?,
                is_compliant: match is_compliant {
                    Some(1) => LegacyCompliant::Yes,
                    Some(0) => LegacyCompliant::No,
                    _ => LegacyCompliant::Unset,
                },
                judgment_method: row.get(7)?,
                judgment_time: row.get(8)?,
                judgment_confidence: row.get(9)?,
                notes: row.get(10)?,
                non_compliance: description.map(|description| NonComplianceDetail {
                    description,
                    remediation_plan: remediation_plan.unwrap_or_default(),
                    responsible_person: responsible_person.unwrap_or_default(),
                    deadline: deadline.unwrap_or_default(),
                }),
                source_anchor: anchor.and_then(|text| serde_json::from_str::<SourceAnchor>(&text).ok()),
                reasoning: similarity.map(|similarity| ReasoningHint { similarity }),
            })
        })
        .map_err(sql_err)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(sql_err)
}

fn sql_err(err: rusqlite::Error) -> ReportError {
    ReportError::new(DB_NOT_READY, err.to_string())
}

fn version_rows(conn: &Connection, files: &[RegulationFile]) -> Result<Vec<(RegulationFile, VersionMeta)>, ReportError> {
    if !table_exists(conn, "regulation_version_members").unwrap_or(false) {
        return Ok(Vec::new());
    }
    let mut out = Vec::new();
    for file in files {
        let row = conn.query_row(
            "SELECT label, document_number, jurisdiction, legal_status, expires_on
             FROM regulation_version_members WHERE file_id = ?1",
            [&file.id],
            |row| {
                Ok(VersionMeta {
                    label: row.get(0)?,
                    document_number: row.get(1)?,
                    jurisdiction: row.get(2)?,
                    legal_status: row.get(3)?,
                    expires_on: row.get(4)?,
                })
            },
        );
        if let Ok(version) = row {
            out.push((file.clone(), version));
        }
    }
    Ok(out)
}

fn collect_remediations(conn: &Connection, company_id: &str, articles: &[RegulationArticle]) -> Result<ReportRemediations, ReportError> {
    let mut result = HashMap::new();
    let ids: Vec<&str> = articles
        .iter()
        .filter(|article| get_assessment_status(article) == AssessmentStatus::NonCompliant)
        .map(|article| article.id.as_str())
        .collect();
    if ids.is_empty() || !table_exists(conn, "remediation_orders").unwrap_or(false) {
        return Ok(result);
    }
    let placeholders = ids.iter().map(|_| "?").collect::<Vec<_>>().join(",");
    let sql = format!(
        "SELECT id, source_id, status, CASE WHEN json_valid(payload) THEN json_extract(payload, '$.title') END
         FROM remediation_orders
         WHERE company_id = ?1 AND source_kind = 'article' AND source_id IN ({placeholders})
         ORDER BY updated_at DESC, id"
    );
    let mut stmt = conn.prepare(&sql).map_err(sql_err)?;
    let mut params_vec: Vec<&dyn rusqlite::ToSql> = Vec::new();
    params_vec.push(&company_id);
    for id in &ids {
        params_vec.push(id);
    }
    let rows = stmt
        .query_map(params_vec.as_slice(), |row| {
            let title: Option<String> = row.get(3)?;
            let id: String = row.get(0)?;
            Ok((row.get::<_, String>(1)?, RemediationRef {
                title: title.unwrap_or_else(|| id.clone()),
                id,
                status: row.get(2)?,
            }))
        })
        .map_err(sql_err)?;
    for row in rows {
        let (article_id, order) = row.map_err(sql_err)?;
        result.entry(article_id).or_insert_with(Vec::new).push(order);
    }
    Ok(result)
}

fn collect_grounding(
    conn: &Connection,
    company_id: &str,
    files: &[RegulationFile],
    articles: &[RegulationArticle],
) -> Result<GroundingContext, ReportError> {
    let mut evidence = Vec::new();
    let mut logs = Vec::new();
    if articles.is_empty() {
        return Ok(GroundingContext::default());
    }
    for article in articles {
        let file = files.iter().find(|file| file.id == article.regulation_file_id);
        let mut stmt = conn
            .prepare(
                "SELECT e.id, e.article_id, e.file_name, e.sha256, e.byte_size, e.note, e.created_at,
                        a.regulation_file_id, a.article_number, a.source_anchor, r.regulation_name
                 FROM article_evidence e
                 JOIN articles a ON a.id = e.article_id
                 JOIN regulation_files r ON r.id = a.regulation_file_id
                 WHERE e.company_id = ?1 AND a.id = ?2
                 ORDER BY e.created_at DESC",
            )
            .map_err(sql_err)?;
        let rows = stmt
            .query_map(params![company_id, article.id], |row| {
                let anchor: Option<String> = row.get(9)?;
                let name: Option<String> = row.get(10)?;
                Ok(GroundingEvidence {
                    id: row.get(0)?,
                    article_id: row.get(1)?,
                    file_name: row.get(2)?,
                    sha256: row.get(3)?,
                    byte_size: row.get(4)?,
                    note: row.get::<_, Option<String>>(5)?.unwrap_or_default(),
                    created_at: row.get(6)?,
                    regulation_file_id: row.get(7)?,
                    article_number: row.get::<_, Option<String>>(8)?.unwrap_or_else(|| article.article_number.clone()),
                    source_anchor: anchor
                        .and_then(|text| serde_json::from_str(&text).ok())
                        .or_else(|| article.source_anchor.clone()),
                    regulation_name: name.or_else(|| file.map(|f| f.regulation_name.clone())).unwrap_or_else(|| "未知法规".into()),
                })
            })
            .map_err(sql_err)?;
        for row in rows {
            evidence.push(row.map_err(sql_err)?);
        }
        let mut log_stmt = conn
            .prepare(
                "SELECT id, timestamp, target_article_id, model_used, user_action, provenance_json
                 FROM reasoning_logs WHERE target_article_id = ?1 ORDER BY timestamp DESC",
            )
            .map_err(sql_err)?;
        let log_rows = log_stmt
            .query_map([&article.id], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, Option<String>>(4)?,
                    row.get::<_, Option<String>>(5)?,
                ))
            })
            .map_err(sql_err)?;
        for row in log_rows {
            logs.push(row.map_err(sql_err)?);
        }
    }
    logs.sort_by(|a, b| b.1.cmp(&a.1));
    let omitted = logs.len().saturating_sub(MAX_SUGGESTIONS) as u64;
    let mut suggestions = Vec::new();
    for (id, _ts, target_id, model_used, user_action, provenance) in logs.into_iter().take(MAX_SUGGESTIONS) {
        let Some(parsed) = parse_provenance(provenance.as_deref()) else { continue };
        if parsed.company_id.as_ref().is_some_and(|cid| cid != company_id) {
            continue;
        }
        let Some(target) = articles.iter().find(|article| article.id == target_id) else { continue };
        let Some(file) = files.iter().find(|file| file.id == target.regulation_file_id) else { continue };
        let _ = model_used;
        let _ = suggestion_counts_in_evaluation(user_action.as_deref());
        suggestions.push(GroundingSuggestion {
            log_id: id,
            target_article_id: target.id.clone(),
            target_regulation_name: file.regulation_name.clone(),
            target_article_number: target.article_number.clone(),
            conclusion: parsed.conclusion,
            citations: parsed.citations,
            evidence_ids: parsed.evidence_ids,
            missing_information: parsed.missing,
            recommended_actions: parsed.actions,
            model_id: parsed.model_id,
            model_used: parsed.model_used,
            generated_at: parsed.generated_at,
            user_action: user_action.filter(|action| !action.is_empty()),
        });
    }
    Ok(GroundingContext { evidence, suggestions, omitted_suggestion_count: omitted })
}

struct ParsedProvenance {
    company_id: Option<String>,
    conclusion: Option<bool>,
    citations: Vec<GroundingCitation>,
    evidence_ids: Vec<String>,
    missing: Vec<String>,
    actions: Vec<String>,
    model_id: String,
    model_used: String,
    generated_at: i64,
}

fn parse_provenance(raw: Option<&str>) -> Option<ParsedProvenance> {
    let value: Value = serde_json::from_str(raw?).ok()?;
    if value.get("version")?.as_i64()? != 1 {
        return None;
    }
    let model_used = value.get("modelUsed")?.as_str()?.to_string();
    if model_used != "local" && model_used != "api" {
        return None;
    }
    let model_id = value.get("modelId")?.as_str()?.to_string();
    if model_id.is_empty() {
        return None;
    }
    let suggestion = value.get("suggestion")?;
    let conclusion = match suggestion.get("conclusion")? {
        Value::Bool(v) => Some(*v),
        Value::Null => None,
        _ => return None,
    };
    let missing = string_list(suggestion.get("missingInformation")?)?;
    let actions = string_list(suggestion.get("recommendedActions")?)?;
    let citations = value.get("citations")?.as_array()?.iter().filter_map(parse_citation).collect::<Vec<_>>();
    if citations.len() != value.get("citations")?.as_array()?.len() {
        return None;
    }
    let evidence_ids = value
        .get("evidence")?
        .as_array()?
        .iter()
        .filter_map(|item| item.get("id").and_then(|id| id.as_str()).map(|id| id.to_string()))
        .collect::<Vec<_>>();
    Some(ParsedProvenance {
        company_id: value.get("companyId").and_then(|v| v.as_str().map(|s| s.to_string())),
        conclusion,
        citations,
        evidence_ids,
        missing,
        actions,
        model_id,
        model_used,
        generated_at: value.get("generatedAt")?.as_i64()?,
    })
}

fn string_list(value: &Value) -> Option<Vec<String>> {
    Some(value.as_array()?.iter().filter_map(|item| item.as_str().map(|s| s.to_string())).collect())
}

fn parse_citation(value: &Value) -> Option<GroundingCitation> {
    let anchor = value.get("sourceAnchor").and_then(|v| serde_json::from_value(v.clone()).ok());
    Some(GroundingCitation {
        article_id: value.get("articleId")?.as_str()?.to_string(),
        content_hash: value.get("contentHash")?.as_str()?.to_string(),
        regulation_name: value.get("regulationName")?.as_str().unwrap_or("").to_string(),
        article_number: value.get("articleNumber")?.as_str().unwrap_or("").to_string(),
        source_anchor: anchor,
    })
}

const UUID_RE: &str = r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$";

fn is_uuid(value: &str) -> bool {
    let bytes = value.as_bytes();
    if bytes.len() != 36 {
        return false;
    }
    let ok = |i: usize| bytes[i].is_ascii_hexdigit();
    let hyphen = |i: usize| bytes[i] == b'-';
    (0..8).all(ok)
        && hyphen(8)
        && (9..13).all(ok)
        && hyphen(13)
        && (b'1'..=b'8').contains(&bytes[14])
        && (15..18).all(ok)
        && hyphen(18)
        && matches!(bytes[19], b'8' | b'9' | b'a' | b'b' | b'A' | b'B')
        && (20..23).all(ok)
        && hyphen(23)
        && (24..36).all(ok)
        && regex_like(value)
}

fn regex_like(value: &str) -> bool {
    let _ = UUID_RE;
    value.len() == 36
}

/// Accept a structured suggestion into the article's four-state assessment.
/// Until this runs, the suggestion stays out of compliance counts.
pub fn adopt_reasoning_suggestion(conn: &Connection, data_path: &std::path::Path, log_id: &str) -> Result<RegulationArticle, ReportError> {
    if !is_uuid(log_id) {
        return Err(ReportError::new(INVALID_PARAMS, "推理日志 ID 无效"));
    }
    let tx = conn.unchecked_transaction().map_err(sql_err)?;
    let row = tx
        .query_row(
            "SELECT target_article_id, user_action, model_used, provenance_json, target_article_content, confidence, logic_chain
             FROM reasoning_logs WHERE id = ?1",
            [log_id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, Option<String>>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, Option<String>>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, Option<f64>>(5)?,
                    row.get::<_, Option<String>>(6)?,
                ))
            },
        )
        .map_err(|_| ReportError::new(FILE_NOT_FOUND, "推理日志不存在"))?;
    if row.1.as_deref() == Some("accepted") {
        let article = load_one(&tx, &row.0)?;
        tx.commit().map_err(sql_err)?;
        return Ok(article);
    }
    if row.1.is_some() {
        return Err(ReportError::new(INVALID_PARAMS, "该推理日志已被处理，不能重复采纳"));
    }
    let provenance: Value = serde_json::from_str(row.3.as_deref().unwrap_or("null"))
        .map_err(|_| ReportError::new(INVALID_PARAMS, "该推理日志没有可采纳的结构化来源记录"))?;
    if provenance.get("version").and_then(|v| v.as_i64()) != Some(1) {
        return Err(ReportError::new(INVALID_PARAMS, "该推理日志没有可采纳的结构化来源记录"));
    }
    let model_used = provenance.get("modelUsed").and_then(|v| v.as_str()).unwrap_or("");
    if model_used != row.2 {
        return Err(ReportError::new(INVALID_PARAMS, "推理日志模型与来源记录不一致"));
    }
    let conclusion = provenance
        .pointer("/suggestion/conclusion")
        .and_then(|v| v.as_bool())
        .ok_or_else(|| ReportError::new(INVALID_PARAMS, "只有明确的合规或不合规建议可以采纳"))?;
    let target_id = provenance.pointer("/target/articleId").and_then(|v| v.as_str()).unwrap_or("");
    let target_hash = provenance.pointer("/target/contentHash").and_then(|v| v.as_str()).unwrap_or("");
    let target_content = provenance.pointer("/target/content").and_then(|v| v.as_str()).unwrap_or("");
    let article_row: (String, String) = tx
        .query_row("SELECT id, content FROM articles WHERE id = ?1", [row.0.as_str()], |r| Ok((r.get(0)?, r.get(1)?)))
        .map_err(|_| ReportError::new(FILE_NOT_FOUND, "推理建议目标条款不存在"))?;
    if target_id != article_row.0 || target_content != article_row.1 || target_hash != sha256_text(&article_row.1) || row.4 != article_row.1 {
        return Err(ReportError::new(INVALID_PARAMS, "目标条款已变化，推理建议已过期"));
    }
    let citations = provenance.get("citations").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    if citations.is_empty() {
        return Err(ReportError::new(INVALID_PARAMS, "推理建议必须包含有效条款引用"));
    }
    let mut primary: Option<(String, String, String)> = None;
    for citation in &citations {
        let cited_id = citation.get("articleId").and_then(|v| v.as_str()).unwrap_or("");
        let cited: (String, String, String, Option<String>, Option<String>, Option<i64>) = tx
            .query_row(
                "SELECT a.content, a.article_number, r.regulation_name, a.assessment_status, a.judgment_method, a.is_compliant
                 FROM articles a JOIN regulation_files r ON r.id = a.regulation_file_id WHERE a.id = ?1",
                [cited_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
            )
            .map_err(|_| ReportError::new(INVALID_PARAMS, "引用条款已变化或不属于当前企业数据库"))?;
        if sha256_text(&cited.0) != citation.get("contentHash").and_then(|v| v.as_str()).unwrap_or("")
            || citation.get("content").and_then(|v| v.as_str()) != Some(cited.0.as_str())
        {
            return Err(ReportError::new(INVALID_PARAMS, "引用条款已变化或不属于当前企业数据库"));
        }
        let status = get_assessment_status(&RegulationArticle {
            id: cited_id.into(),
            regulation_file_id: String::new(),
            article_number: cited.1.clone(),
            title: String::new(),
            content: cited.0.clone(),
            assessment_status: cited.3.clone(),
            is_compliant: match cited.5 {
                Some(1) => LegacyCompliant::Yes,
                Some(0) => LegacyCompliant::No,
                _ => LegacyCompliant::Unset,
            },
            judgment_method: cited.4.clone(),
            judgment_time: None,
            judgment_confidence: None,
            notes: None,
            non_compliance: None,
            source_anchor: None,
            reasoning: None,
        });
        let expected = citation.get("assessmentStatus").and_then(|v| v.as_str()).unwrap_or("");
        if status.as_str() != expected {
            return Err(ReportError::new(INVALID_PARAMS, "引用条款评价状态已变化，推理建议已过期"));
        }
        if primary.is_none() {
            primary = Some((cited_id.to_string(), cited.2, cited.1));
        }
    }
    let evidence = provenance.get("evidence").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    if evidence.is_empty() {
        return Err(ReportError::new(INVALID_PARAMS, "推理建议必须包含当前企业证据"));
    }
    for item in &evidence {
        let evidence_id = item.get("id").and_then(|v| v.as_str()).unwrap_or("");
        let article_id = item.get("articleId").and_then(|v| v.as_str()).unwrap_or("");
        if article_id != article_row.0 {
            return Err(ReportError::new(INVALID_PARAMS, "证据附件未关联到目标条款"));
        }
        let stored: (String, String, i64, String) = tx
            .query_row(
                "SELECT sha256, note, byte_size, storage_name FROM article_evidence WHERE id = ?1 AND article_id = ?2",
                params![evidence_id, article_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .map_err(|_| ReportError::new(INVALID_PARAMS, "证据附件已变化或不属于当前企业"))?;
        if stored.0 != item.get("sha256").and_then(|v| v.as_str()).unwrap_or("") {
            return Err(ReportError::new(INVALID_PARAMS, "证据附件已变化或不属于当前企业"));
        }
        let note = item.get("note").and_then(|v| v.as_str()).unwrap_or("");
        if stored.1 != note || note.trim().is_empty() {
            return Err(ReportError::new(INVALID_PARAMS, "企业证据人工备注已变化或为空，推理建议已过期"));
        }
        let path = data_path.join("evidence").join(&stored.3);
        let bytes = std::fs::read(&path).map_err(|_| ReportError::new(INVALID_PARAMS, "证据附件文件大小或哈希校验失败"))?;
        if bytes.len() as i64 != stored.2 || sha256_text_bytes(&bytes) != stored.0 {
            return Err(ReportError::new(INVALID_PARAMS, "证据附件文件大小或哈希校验失败"));
        }
    }
    let (primary_id, primary_name, primary_number) = primary.ok_or_else(|| ReportError::new(INVALID_PARAMS, "推理建议必须包含有效条款引用"))?;
    let status = if conclusion { "compliant" } else { "non_compliant" };
    let legacy = if conclusion { 1 } else { 0 };
    let now = now_ms();
    let generated_at = provenance.get("generatedAt").and_then(|v| v.as_i64()).unwrap_or(now);
    tx.execute(
        "UPDATE articles SET is_compliant = ?1, assessment_status = ?2, judgment_method = 'manual',
            judgment_time = ?3, judgment_confidence = NULL, reasoning_source_article_id = ?4,
            reasoning_source_regulation_name = ?5, reasoning_source_article_number = ?6,
            reasoning_similarity = ?7, reasoning_logic_chain = ?8, reasoning_model_used = ?9,
            reasoning_timestamp = ?10 WHERE id = ?11",
        params![legacy, status, now, primary_id, primary_name, primary_number, row.5, row.6, model_used, generated_at, article_row.0],
    )
    .map_err(sql_err)?;
    let mut audit = provenance;
    if let Some(obj) = audit.as_object_mut() {
        obj.insert(
            "userAdoption".into(),
            serde_json::json!({ "action": "accepted", "conclusion": conclusion, "adoptedAt": now }),
        );
    }
    tx.execute(
        "UPDATE reasoning_logs SET user_action = 'accepted', override_value = NULL, override_reason = NULL, provenance_json = ?1 WHERE id = ?2",
        params![audit.to_string(), log_id],
    )
    .map_err(sql_err)?;
    let updated = load_one(&tx, &article_row.0)?;
    tx.commit().map_err(sql_err)?;
    let _ = suggestion_counts_in_evaluation(Some("accepted"));
    Ok(updated)
}

fn sha256_text_bytes(bytes: &[u8]) -> String {
    crate::util::sha256_hex(bytes)
}

fn load_one(conn: &Connection, id: &str) -> Result<RegulationArticle, ReportError> {
    let file_id: String = conn
        .query_row("SELECT regulation_file_id FROM articles WHERE id = ?1", [id], |row| row.get(0))
        .map_err(|_| ReportError::new(FILE_NOT_FOUND, "推理建议目标条款已不存在"))?;
    load_articles(conn, &file_id)?
        .into_iter()
        .find(|article| article.id == id)
        .ok_or_else(|| ReportError::new(FILE_NOT_FOUND, "读取更新后的条款失败"))
}
