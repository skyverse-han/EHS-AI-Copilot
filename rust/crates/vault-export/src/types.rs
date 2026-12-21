use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AssessmentStatus {
    Unassessed,
    Compliant,
    NonCompliant,
    NotApplicable,
}

impl AssessmentStatus {
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "unassessed" => Some(Self::Unassessed),
            "compliant" => Some(Self::Compliant),
            "non_compliant" => Some(Self::NonCompliant),
            "not_applicable" => Some(Self::NotApplicable),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Unassessed => "unassessed",
            Self::Compliant => "compliant",
            Self::NonCompliant => "non_compliant",
            Self::NotApplicable => "not_applicable",
        }
    }
}

/// Legacy `isCompliant` projection. Four-state `assessment_status` wins when set.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LegacyCompliant {
    Yes,
    No,
    NotApplicable,
    Unset,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum SourceAnchor {
    #[serde(rename = "pdf")]
    Pdf {
        #[serde(rename = "pageStart")]
        page_start: u32,
        #[serde(rename = "pageEnd")]
        page_end: u32,
        #[serde(rename = "textStart")]
        text_start: u32,
        #[serde(rename = "textEnd")]
        text_end: u32,
    },
    #[serde(rename = "docx")]
    Docx {
        #[serde(rename = "paragraphStart")]
        paragraph_start: u32,
        #[serde(rename = "paragraphEnd")]
        paragraph_end: u32,
        #[serde(rename = "textStart")]
        text_start: u32,
        #[serde(rename = "textEnd")]
        text_end: u32,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct NonComplianceDetail {
    pub description: String,
    pub remediation_plan: String,
    pub responsible_person: String,
    pub deadline: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ReasoningHint {
    pub similarity: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct RegulationArticle {
    pub id: String,
    pub regulation_file_id: String,
    pub article_number: String,
    pub title: String,
    pub content: String,
    pub assessment_status: Option<String>,
    pub is_compliant: LegacyCompliant,
    pub judgment_method: Option<String>,
    pub judgment_time: Option<i64>,
    pub judgment_confidence: Option<f64>,
    pub notes: Option<String>,
    pub non_compliance: Option<NonComplianceDetail>,
    pub source_anchor: Option<SourceAnchor>,
    pub reasoning: Option<ReasoningHint>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct RegulationFile {
    pub id: String,
    pub file_name: String,
    pub file_type: String,
    pub upload_time: i64,
    pub regulation_name: String,
    pub publish_org: Option<String>,
    pub publish_date: Option<String>,
    pub effective_date: Option<String>,
    pub category_name: Option<String>,
    pub article_count: i64,
    pub compliant_count: i64,
    pub non_compliant_count: i64,
    pub not_applicable_count: i64,
    pub unjudged_count: i64,
    pub auto_judged_count: i64,
    pub manual_judged_count: i64,
    pub compliance_rate: f64,
}

impl RegulationFile {
    pub fn named(id: impl Into<String>, name: impl Into<String>) -> Self {
        Self {
            id: id.into(),
            file_name: String::new(),
            file_type: "pdf".into(),
            upload_time: 0,
            regulation_name: name.into(),
            publish_org: None,
            publish_date: None,
            effective_date: None,
            category_name: None,
            article_count: 0,
            compliant_count: 0,
            non_compliant_count: 0,
            not_applicable_count: 0,
            unjudged_count: 0,
            auto_judged_count: 0,
            manual_judged_count: 0,
            compliance_rate: 0.0,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EnterpriseInfo {
    pub name: String,
    pub industry: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RemediationRef {
    pub id: String,
    pub title: String,
    pub status: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GroundingEvidence {
    pub id: String,
    pub article_id: String,
    pub regulation_file_id: String,
    pub regulation_name: String,
    pub article_number: String,
    pub source_anchor: Option<SourceAnchor>,
    pub file_name: String,
    pub sha256: String,
    pub byte_size: i64,
    pub note: String,
    pub created_at: i64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct GroundingCitation {
    pub article_id: String,
    pub content_hash: String,
    pub regulation_name: String,
    pub article_number: String,
    pub source_anchor: Option<SourceAnchor>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct GroundingSuggestion {
    pub log_id: String,
    pub target_article_id: String,
    pub target_regulation_name: String,
    pub target_article_number: String,
    pub conclusion: Option<bool>,
    pub citations: Vec<GroundingCitation>,
    pub evidence_ids: Vec<String>,
    pub missing_information: Vec<String>,
    pub recommended_actions: Vec<String>,
    pub model_id: String,
    pub model_used: String,
    pub generated_at: i64,
    pub user_action: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct GroundingContext {
    pub evidence: Vec<GroundingEvidence>,
    pub suggestions: Vec<GroundingSuggestion>,
    pub omitted_suggestion_count: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScopeFile {
    pub title: String,
    pub label: Option<String>,
    pub document_number: Option<String>,
    pub publish_date: Option<String>,
    pub effective_date: Option<String>,
    pub expires_on: Option<String>,
    pub legal_status: Option<String>,
    pub jurisdiction: Option<String>,
    pub file_id: String,
    pub explanation: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RegulationScopeSnapshot {
    pub as_of: String,
    pub files: Vec<ScopeFile>,
    pub reason: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VersionMeta {
    pub label: String,
    pub document_number: Option<String>,
    pub jurisdiction: Option<String>,
    pub legal_status: String,
    pub expires_on: Option<String>,
}

pub fn legal_status_label(status: &str) -> &str {
    match status {
        "unknown" => "未注明",
        "not_yet_effective" => "尚未生效",
        "in_force" => "有效",
        "superseded" => "已被替代",
        "repealed" => "已废止",
        _ => "未注明",
    }
}
