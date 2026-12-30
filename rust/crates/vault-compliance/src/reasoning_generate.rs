//! 生成一条待人工处理的推理建议，并写入推理日志。
//!
//! 离线路径只用关键词文本重合，不产生合规结论。嵌入保持不可用。
//! 已配置模型时，调用方传入模型 JSON；本模块不发 HTTP。

use rusqlite::Connection;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::articles::{get_all_judged_articles, get_article_by_id};
use crate::compliance::{
    get_assessment_status, AssessmentStatus, ComplianceArticleLike, LegacyCompliant,
};
use crate::db::{now_ms, sha256_hex};
use crate::error::{ComplianceError, Result};
use crate::evidence::{list_article_evidence, ArticleEvidence};
use crate::keyword_ranking::{extract_terms, rank_by_keyword};
use crate::reasoning_logs::save_reasoning_log;
use crate::search::{search_articles, SearchArticlesOptions};
use crate::types::{MatchedArticle, ReasoningLog, RegulationArticle};

pub const GROUNDED_PROMPT_VERSION: &str = "grounded-compliance-v1";

const MAX_CANDIDATES: usize = 10;
const SEARCH_PAGE_LIMIT: i64 = 200;
const MAX_SEARCH_TERMS: usize = 8;
const MAX_EVIDENCE: usize = 10;
const LOCAL_MODEL_ID: &str = "keyword-retrieval-v1";

/// 生成推理建议的输入。`model_response` 只在 `api_enabled` 时使用。
#[derive(Debug, Clone)]
pub struct GenerateReasoningInput {
    pub company_id: String,
    pub article_id: String,
    pub api_enabled: bool,
    pub model_id: Option<String>,
    pub model_response: Option<String>,
}

/// 已保存的推理建议。`conclusion` 为空表示还不能当作合规结论。
#[derive(Debug, Clone, PartialEq)]
pub struct GeneratedReasoning {
    pub log_id: String,
    pub conclusion: Option<bool>,
    pub text_retrieval_score: i64,
    pub logic_chain: Vec<String>,
    pub missing_information: Vec<String>,
    pub recommended_actions: Vec<String>,
    pub requires_manual_review: bool,
    pub model_used: String,
    pub model_id: String,
    pub generated_at: i64,
}

struct RankedCandidate {
    article: RegulationArticle,
    regulation_name: String,
    score: i64,
}

struct ModelDraft {
    candidate_conclusion: Option<bool>,
    citation_article_ids: Vec<String>,
    evidence_ids: Vec<String>,
    logic_chain: Vec<String>,
    missing_information: Vec<String>,
    recommended_actions: Vec<String>,
}

/// 生成建议并调用 `save_reasoning_log`。失败时不留下半成品日志。
pub fn generate_reasoning_suggestion(
    conn: &Connection,
    input: &GenerateReasoningInput,
) -> Result<GeneratedReasoning> {
    if input.company_id.trim().is_empty() {
        return Err(ComplianceError::new("企业会话与当前数据库不匹配"));
    }
    let target = get_article_by_id(conn, &input.article_id)?
        .ok_or_else(|| ComplianceError::new("未找到目标条款"))?;
    let generated_at = now_ms();
    let log_id = Uuid::new_v4().to_string();
    let model_used = if input.api_enabled { "api" } else { "local" };
    let model_id = if input.api_enabled {
        safe_model_id(input.model_id.as_deref())
    } else {
        LOCAL_MODEL_ID.to_string()
    };

    let mut missing = Vec::new();
    let mut logic_chain = Vec::new();
    let mut citations = Vec::new();
    let mut evidence = Vec::new();
    let mut conclusion = None;
    let mut recommended_actions = Vec::new();

    let ranked = match find_assessed_candidates(conn, &target) {
        Ok(items) => items,
        Err(error) => {
            missing.push(format!(
                "未能读取当前企业全库候选条款：{}",
                clip(&error.to_string(), 500)
            ));
            Vec::new()
        }
    };

    let target_evidence = match list_article_evidence(conn, &input.company_id, &target.id) {
        Ok(items) => items.into_iter().take(MAX_EVIDENCE).collect::<Vec<_>>(),
        Err(error) => {
            missing.push(format!(
                "未能读取目标条款的证据附件元数据：{}",
                clip(&error.to_string(), 500)
            ));
            Vec::new()
        }
    };
    let fact_evidence: Vec<ArticleEvidence> = target_evidence
        .iter()
        .filter(|item| !item.note.trim().is_empty())
        .cloned()
        .collect();
    if ranked.is_empty() {
        missing.push("当前企业法规库没有可引用的已判定候选条款。".to_string());
    }
    if fact_evidence.is_empty() {
        missing.push("没有带人工说明的目标条款证据；附件本身不能证明落实情况。".to_string());
    }

    if model_used == "local" {
        citations = ranked
            .iter()
            .take(3)
            .map(citation_from_candidate)
            .collect::<Result<Vec<_>>>()?;
        logic_chain.extend(ranked.iter().take(3).map(|item| {
            format!(
                "关键词检索候选：{} {}（文本相关度 {}%，仅用于检索）。",
                item.regulation_name, item.article.article_number, item.score
            )
        }));
        logic_chain.push("离线关键词检索不评价企业事实，也不会生成合规或不合规结论。".to_string());
        missing.push(
            "当前选择离线模式，尚无可用于形成建议的本地语义模型；建议由人工核对。".to_string(),
        );
    } else if !ranked.is_empty() && !fact_evidence.is_empty() {
        match input.model_response.as_deref() {
            None => {
                missing.push("模型请求或结构校验失败：模型没有返回 JSON 文本".to_string());
                logic_chain.push(
                    "模型输出未通过 JSON schema 和当前企业来源 ID 校验，未采纳其内容。".to_string(),
                );
            }
            Some(response) => match parse_model_response(response) {
                Err(error) => {
                    missing.push(format!("模型请求或结构校验失败：{}", clip(&error, 500)));
                    logic_chain.push(
                        "模型输出未通过 JSON schema 和当前企业来源 ID 校验，未采纳其内容。"
                            .to_string(),
                    );
                }
                Ok(parsed) => {
                    let allowed_citations: Vec<&str> =
                        ranked.iter().map(|item| item.article.id.as_str()).collect();
                    let allowed_evidence: Vec<&str> =
                        fact_evidence.iter().map(|item| item.id.as_str()).collect();
                    let citation_ids_valid = !parsed.citation_article_ids.is_empty()
                        && unique(&parsed.citation_article_ids)
                        && parsed
                            .citation_article_ids
                            .iter()
                            .all(|id| allowed_citations.contains(&id.as_str()));
                    let evidence_ids_valid = !parsed.evidence_ids.is_empty()
                        && unique(&parsed.evidence_ids)
                        && parsed
                            .evidence_ids
                            .iter()
                            .all(|id| allowed_evidence.contains(&id.as_str()));
                    if !citation_ids_valid {
                        missing
                            .push("模型引用了未提供的条款，或没有提供可核对的引用。".to_string());
                    } else if !evidence_ids_valid {
                        missing.push(
                            "模型引用了未提供的企业事实证据，或没有提供可核对的证据。".to_string(),
                        );
                    } else {
                        citations = parsed
                            .citation_article_ids
                            .iter()
                            .map(|id| {
                                let candidate = ranked
                                    .iter()
                                    .find(|item| item.article.id == *id)
                                    .expect("validated citation");
                                citation_from_candidate(candidate)
                            })
                            .collect::<Result<Vec<_>>>()?;
                        evidence = fact_evidence
                            .iter()
                            .filter(|item| parsed.evidence_ids.iter().any(|id| id == &item.id))
                            .cloned()
                            .collect();
                        logic_chain.extend(parsed.logic_chain.iter().cloned());
                        if parsed.candidate_conclusion.is_none() {
                            missing.extend(parsed.missing_information.iter().cloned());
                        } else {
                            conclusion = parsed.candidate_conclusion;
                            missing.extend(parsed.missing_information.iter().cloned());
                        }
                        if logic_chain.is_empty() {
                            missing.push("模型没有说明建议依据，需人工复核。".to_string());
                        }
                        if evidence.is_empty() {
                            conclusion = None;
                            missing.push("模型没有引用带人工说明的目标证据。".to_string());
                        }
                        if citations.is_empty() {
                            conclusion = None;
                            missing.push("模型没有引用当前企业可核验的已判定条款。".to_string());
                        }
                        recommended_actions = parsed.recommended_actions;
                        if logic_chain.is_empty() {
                            conclusion = None;
                        }
                    }
                }
            },
        }
    }

    if conclusion.is_none() && missing.is_empty() {
        missing.push("缺少足够的企业事实或可核对依据。".to_string());
    }

    let provenance = json!({
        "version": 1,
        "promptVersion": GROUNDED_PROMPT_VERSION,
        "modelId": model_id,
        "modelUsed": model_used,
        "companyId": input.company_id,
        "target": {
            "articleId": target.id,
            "contentHash": sha256_hex(target.content.as_bytes()),
            "content": target.content,
        },
        "citations": citations,
        "evidence": evidence.iter().map(evidence_snapshot).collect::<Vec<_>>(),
        "suggestion": {
            "conclusion": conclusion,
            "missingInformation": bounded_strings(&missing, 30),
            "recommendedActions": bounded_strings(&recommended_actions, 30),
        },
        "generatedAt": generated_at,
        "inputScope": {
            "candidateArticleIds": ranked.iter().map(|item| item.article.id.clone()).collect::<Vec<_>>(),
            "evidenceIds": target_evidence.iter().map(|item| item.id.clone()).collect::<Vec<_>>(),
            "externalProvider": model_used == "api",
        },
    });

    let matched_articles = citations
        .iter()
        .map(|citation| MatchedArticle {
            article_id: citation["articleId"].as_str().unwrap_or("").to_string(),
            regulation_name: citation["regulationName"].as_str().map(str::to_string),
            article_number: citation["articleNumber"].as_str().map(str::to_string),
            content: citation["content"].as_str().map(str::to_string),
            similarity: citation["textScore"].as_f64(),
            is_compliant: Some(json!(
                citation["assessmentStatus"].as_str() == Some("compliant")
            )),
        })
        .collect();

    let log = ReasoningLog {
        id: log_id.clone(),
        timestamp: generated_at,
        target_article_id: target.id.clone(),
        target_article_content: target.content.clone(),
        model_used: model_used.to_string(),
        matched_articles,
        conclusion: Some(match conclusion {
            Some(true) => "AI建议：合规（待人工确认）".to_string(),
            Some(false) => "AI建议：不合规（待人工确认）".to_string(),
            None => "待人工复核".to_string(),
        }),
        confidence: Some(0.0),
        logic_chain: bounded_strings(&logic_chain, 30),
        requires_manual_review: true,
        user_action: None,
        override_value: None,
        override_reason: None,
        provenance: Some(provenance),
    };
    save_reasoning_log(conn, &log)?;

    Ok(GeneratedReasoning {
        log_id,
        conclusion,
        text_retrieval_score: citations
            .first()
            .and_then(|item| item.get("textScore"))
            .and_then(Value::as_i64)
            .or_else(|| ranked.first().map(|item| item.score))
            .unwrap_or(0),
        logic_chain: log.logic_chain,
        missing_information: bounded_strings(&missing, 30),
        recommended_actions: bounded_strings(&recommended_actions, 30),
        requires_manual_review: true,
        model_used: model_used.to_string(),
        model_id,
        generated_at,
    })
}

fn find_assessed_candidates(
    conn: &Connection,
    target: &RegulationArticle,
) -> Result<Vec<RankedCandidate>> {
    let mut terms = extract_terms(
        &format!(
            "{} {}",
            target.title.as_deref().unwrap_or(""),
            target.content
        ),
        80,
    );
    terms.sort_by(|left, right| {
        right
            .chars()
            .count()
            .cmp(&left.chars().count())
            .then_with(|| left.cmp(right))
    });
    terms.truncate(MAX_SEARCH_TERMS);
    if terms.is_empty() {
        return Ok(Vec::new());
    }

    let mut pool = Vec::<RegulationArticle>::new();
    let mut names = std::collections::HashMap::<String, String>::new();
    for term in &terms {
        let page = search_articles(
            conn,
            term,
            &SearchArticlesOptions {
                page: Some(1),
                limit: Some(SEARCH_PAGE_LIMIT),
                assessed_only: Some(true),
                ..SearchArticlesOptions::default()
            },
        )?;
        for hit in page.items {
            if hit.article.id == target.id {
                continue;
            }
            let status = article_status(&hit.article);
            if status != AssessmentStatus::Compliant && status != AssessmentStatus::NonCompliant {
                continue;
            }
            names.insert(hit.article.id.clone(), hit.regulation_name);
            if !pool.iter().any(|item| item.id == hit.article.id) {
                pool.push(hit.article);
            }
        }
    }
    if pool.is_empty() {
        for article in get_all_judged_articles(conn)? {
            if article.id == target.id {
                continue;
            }
            let status = article_status(&article);
            if status != AssessmentStatus::Compliant && status != AssessmentStatus::NonCompliant {
                continue;
            }
            names.insert(
                article.id.clone(),
                article
                    .regulation_name
                    .clone()
                    .unwrap_or_else(|| "未知法规".to_string()),
            );
            pool.push(article);
        }
    }

    let ranked = rank_by_keyword(target, &pool);
    Ok(ranked
        .into_iter()
        .take(MAX_CANDIDATES)
        .map(|item| RankedCandidate {
            regulation_name: names
                .get(&item.article.id)
                .cloned()
                .or(item.article.regulation_name.clone())
                .unwrap_or_else(|| "未知法规".to_string()),
            score: item.score,
            article: item.article,
        })
        .collect())
}

fn citation_from_candidate(candidate: &RankedCandidate) -> Result<Value> {
    let status = article_status(&candidate.article);
    if status != AssessmentStatus::Compliant && status != AssessmentStatus::NonCompliant {
        return Err(ComplianceError::new("引用条款状态不再是最终评价"));
    }
    Ok(json!({
        "articleId": candidate.article.id,
        "contentHash": sha256_hex(candidate.article.content.as_bytes()),
        "regulationName": candidate.regulation_name,
        "articleNumber": candidate.article.article_number,
        "title": candidate.article.title,
        "content": candidate.article.content,
        "assessmentStatus": status.as_str(),
        "textScore": candidate.score,
        "sourceAnchor": candidate.article.source_anchor,
    }))
}

fn evidence_snapshot(item: &ArticleEvidence) -> Value {
    json!({
        "id": item.id,
        "articleId": item.article_id,
        "fileName": item.file_name,
        "sha256": item.sha256,
        "byteSize": item.byte_size,
        "mimeType": item.mime_type,
        "note": item.note,
        "noteSource": "manual-attachment-note",
        "createdAt": item.created_at,
    })
}

fn article_status(article: &RegulationArticle) -> AssessmentStatus {
    get_assessment_status(&ComplianceArticleLike {
        assessment_status: None,
        is_compliant: Some(match article.is_compliant {
            crate::compliance::IsCompliant::True => LegacyCompliant::Bool(true),
            crate::compliance::IsCompliant::False => LegacyCompliant::Bool(false),
            crate::compliance::IsCompliant::NotApplicable => LegacyCompliant::NotApplicable,
            crate::compliance::IsCompliant::Unassessed => LegacyCompliant::Null,
        }),
        judgment_method: Some(article.judgment_method.as_str().to_string()),
    })
}

fn parse_model_response(value: &str) -> std::result::Result<ModelDraft, String> {
    if value.trim().is_empty() {
        return Err("模型没有返回 JSON 文本".to_string());
    }
    let parsed: Value =
        serde_json::from_str(value).map_err(|_| "模型返回的内容不是有效 JSON".to_string())?;
    let object = parsed
        .as_object()
        .ok_or_else(|| "模型返回的内容不是有效 JSON".to_string())?;
    let candidate_conclusion = match object.get("candidateConclusion") {
        Some(Value::Bool(flag)) => Some(*flag),
        Some(Value::Null) => None,
        _ => return Err("模型返回的内容不是有效 JSON".to_string()),
    };
    Ok(ModelDraft {
        candidate_conclusion,
        citation_article_ids: string_list(object.get("citationArticleIds"), 10, 256)?,
        evidence_ids: string_list(object.get("evidenceIds"), 10, 256)?,
        logic_chain: string_list(object.get("logicChain"), 30, 4000)?,
        missing_information: string_list(object.get("missingInformation"), 30, 2000)?,
        recommended_actions: string_list(object.get("recommendedActions"), 30, 2000)?,
    })
}

fn string_list(
    value: Option<&Value>,
    max_items: usize,
    max_chars: usize,
) -> std::result::Result<Vec<String>, String> {
    let items = value
        .and_then(Value::as_array)
        .ok_or_else(|| "模型返回的内容不是有效 JSON".to_string())?;
    if items.len() > max_items {
        return Err("模型返回的内容不是有效 JSON".to_string());
    }
    let mut out = Vec::new();
    for item in items {
        let text = item
            .as_str()
            .ok_or_else(|| "模型返回的内容不是有效 JSON".to_string())?;
        if text.is_empty() || text.chars().count() > max_chars {
            return Err("模型返回的内容不是有效 JSON".to_string());
        }
        out.push(text.to_string());
    }
    Ok(out)
}

fn unique(values: &[String]) -> bool {
    let mut seen = std::collections::HashSet::new();
    values.iter().all(|item| seen.insert(item))
}

fn bounded_strings(values: &[String], count: usize) -> Vec<String> {
    values
        .iter()
        .take(count)
        .map(|value| clip(value, 2000))
        .collect()
}

fn clip(value: &str, max_chars: usize) -> String {
    value.chars().take(max_chars).collect()
}

fn safe_model_id(value: Option<&str>) -> String {
    match value.map(str::trim).filter(|item| !item.is_empty()) {
        Some(text) => clip(text, 200),
        None => "configured-api".to_string(),
    }
}
