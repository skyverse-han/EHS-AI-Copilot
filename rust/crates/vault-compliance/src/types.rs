use serde::{Deserialize, Serialize};

use crate::compliance::IsCompliant;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum JudgmentMethod {
    Manual,
    Auto,
    PendingReview,
}

impl JudgmentMethod {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Manual => "manual",
            Self::Auto => "auto",
            Self::PendingReview => "pending_review",
        }
    }

    pub fn parse(value: &str) -> Self {
        match value {
            "manual" => Self::Manual,
            "auto" => Self::Auto,
            _ => Self::PendingReview,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NonComplianceDetail {
    pub description: String,
    pub remediation_plan: String,
    pub responsible_person: String,
    pub deadline: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ArticleReasoning {
    pub source_article_id: String,
    pub source_regulation_name: Option<String>,
    pub source_article_number: Option<String>,
    pub similarity: Option<f64>,
    pub logic_chain: Option<String>,
    pub confidence: Option<f64>,
    pub model_used: Option<String>,
    pub timestamp: Option<i64>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct RegulationArticle {
    pub id: String,
    pub regulation_file_id: String,
    pub article_number: String,
    pub title: Option<String>,
    pub content: String,
    pub content_hash: String,
    pub source_anchor: Option<serde_json::Value>,
    pub is_compliant: IsCompliant,
    pub judgment_method: JudgmentMethod,
    pub judgment_time: Option<i64>,
    pub judgment_confidence: Option<f64>,
    pub notes: Option<String>,
    pub non_compliance_detail: Option<NonComplianceDetail>,
    pub reasoning_result: Option<ArticleReasoning>,
    pub regulation_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MatchedArticle {
    pub article_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub regulation_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub article_number: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub content: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub similarity: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub is_compliant: Option<serde_json::Value>,
}

#[derive(Debug, Clone)]
pub struct ReasoningLog {
    pub id: String,
    pub timestamp: i64,
    pub target_article_id: String,
    pub target_article_content: String,
    pub model_used: String,
    pub matched_articles: Vec<MatchedArticle>,
    pub conclusion: Option<String>,
    pub confidence: Option<f64>,
    pub logic_chain: Vec<String>,
    pub requires_manual_review: bool,
    pub user_action: Option<String>,
    pub override_value: Option<bool>,
    pub override_reason: Option<String>,
    pub provenance: Option<serde_json::Value>,
}

#[derive(Debug, Clone)]
pub struct ArticleStatusUpdate {
    pub article_id: Option<String>,
    pub id: Option<String>,
    pub is_compliant: Option<IsCompliant>,
    pub status: Option<crate::compliance::AssessmentStatus>,
    pub method: Option<String>,
    pub judgment_method: Option<String>,
    pub confidence: Option<f64>,
    pub judgment_confidence: Option<f64>,
    pub notes: Option<String>,
    pub non_compliance_detail: Option<NonComplianceDetail>,
}

/// 从数据库行还原条款时使用的列。检索可以在映射前删掉大字段。
#[derive(Debug, Clone)]
pub(crate) struct ArticleColumns {
    pub id: String,
    pub regulation_file_id: String,
    pub article_number: String,
    pub title: Option<String>,
    pub content: String,
    pub content_hash: Option<String>,
    pub is_compliant: Option<i64>,
    pub assessment_status: Option<String>,
    pub judgment_method: Option<String>,
    pub judgment_time: Option<i64>,
    pub judgment_confidence: Option<f64>,
    pub notes: Option<String>,
    pub source_anchor: Option<String>,
    pub non_compliance_description: Option<String>,
    pub non_compliance_remediation_plan: Option<String>,
    pub non_compliance_responsible_person: Option<String>,
    pub non_compliance_deadline: Option<String>,
    pub reasoning_source_article_id: Option<String>,
    pub reasoning_source_regulation_name: Option<String>,
    pub reasoning_source_article_number: Option<String>,
    pub reasoning_similarity: Option<f64>,
    pub reasoning_logic_chain: Option<String>,
    pub reasoning_confidence: Option<f64>,
    pub reasoning_model_used: Option<String>,
    pub reasoning_timestamp: Option<i64>,
    pub regulation_name: Option<String>,
    pub score: Option<f64>,
}

/// JavaScript `value || null`：空串、0 和非有限数都变成 NULL。
pub(crate) fn falsy_text(value: Option<&str>) -> Option<String> {
    match value {
        Some(text) if !text.is_empty() => Some(text.to_string()),
        _ => None,
    }
}

pub(crate) fn falsy_f64(value: Option<f64>) -> Option<f64> {
    match value {
        Some(number) if number != 0.0 && number.is_finite() => Some(number),
        _ => None,
    }
}
