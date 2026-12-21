use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::error::{invalid, AppError};

pub const MAX_TEXT: usize = 10_000;
pub const MAX_NOTE: usize = 20_000;
pub const MAX_PROCESS: usize = 20_000;
pub const MAX_SHORT: usize = 1_000;
pub const MAX_LIST: usize = 500;
pub const MAX_ID: usize = 512;
pub const MAX_EVIDENCE_BYTES: usize = 20 * 1024 * 1024;
pub const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Company {
    pub id: String,
    pub name: String,
    pub industry: String,
    pub scale: String,
    pub contact_person: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RiskCompanyProfile {
    pub id: String,
    pub name: String,
    pub industry: String,
    pub scale: String,
    pub process_desc: String,
    pub special_equipment: Vec<String>,
    pub chemicals: Vec<String>,
    pub risk_tags: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Activity {
    pub id: i64,
    pub company_id: String,
    pub name: String,
    pub activity_type: String,
    pub sort_order: i64,
    pub status: String,
    pub source: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct RiskItem {
    pub id: i64,
    pub activity_id: i64,
    pub company_id: String,
    pub hazard_source: String,
    pub hazard_category: String,
    pub accident_type: String,
    pub eval_method: String,
    pub lec_l: Option<f64>,
    pub lec_e: Option<f64>,
    pub lec_c: Option<f64>,
    pub lec_d: Option<f64>,
    pub matrix_likelihood: Option<String>,
    pub matrix_severity: Option<String>,
    pub matrix_level: Option<String>,
    pub risk_level: String,
    pub legal_basis: Option<String>,
    pub ai_adjusted: i64,
    pub adjust_reason: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ControlMeasure {
    pub id: i64,
    pub risk_item_id: i64,
    pub hierarchy: String,
    pub control_level: String,
    pub content: String,
    pub responsible_role: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InspectionItem {
    pub id: i64,
    pub risk_item_id: i64,
    pub company_id: String,
    pub frequency: String,
    pub control_level: String,
    pub content: String,
    pub standard: String,
    pub method: Option<String>,
    pub responsible_role: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Article {
    pub id: String,
    pub regulation_file_id: String,
    pub article_number: String,
    pub title: String,
    pub content: String,
    pub content_hash: String,
    pub regulation_name: String,
    pub is_compliant: Option<i64>,
    pub assessment_status: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceSnapshot {
    pub title: String,
    pub content: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectionExecution {
    pub id: String,
    pub company_id: String,
    pub inspection_item_id: i64,
    pub result: String,
    pub inspector: String,
    pub note: String,
    pub inspected_at: i64,
    pub source_snapshot: SourceSnapshot,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RecordInspectionInput {
    pub inspection_item_id: i64,
    pub result: String,
    pub inspector: String,
    pub note: String,
    pub inspected_at: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateRemediationInput {
    pub request_id: String,
    pub source_kind: String,
    pub source_id: String,
    pub title: String,
    pub description: String,
    pub responsible_person: String,
    pub deadline: String,
    pub plan: String,
    pub actor: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemediationEvent {
    pub id: String,
    pub actor: String,
    pub action: String,
    pub note: String,
    pub from_status: Option<String>,
    pub to_status: String,
    pub created_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemediationEvidence {
    pub id: String,
    pub order_id: String,
    pub file_name: String,
    pub sha256: String,
    pub byte_size: u64,
    pub note: String,
    pub created_at: i64,
    #[serde(skip)]
    pub removed_at: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemediationOrder {
    pub id: String,
    pub company_id: String,
    pub source_kind: String,
    pub source_id: String,
    pub source_snapshot: SourceSnapshot,
    pub title: String,
    pub description: String,
    pub responsible_person: String,
    pub deadline: String,
    pub plan: String,
    pub status: String,
    pub revision: i64,
    pub created_at: i64,
    pub updated_at: i64,
    pub events: Vec<RemediationEvent>,
    pub evidence: Vec<RemediationEvidence>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RemediationOrderSummary {
    pub id: String,
    pub title: String,
    pub responsible_person: String,
    pub deadline: String,
    pub status: String,
    pub revision: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TransitionRemediationInput {
    pub id: String,
    pub expected_revision: i64,
    pub action: String,
    pub actor: String,
    pub note: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AddRemediationEvidenceInput {
    pub order_id: String,
    pub expected_revision: i64,
    pub file_name: String,
    pub bytes: Vec<u8>,
    pub note: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RemediationEvidenceRead {
    pub file_name: String,
    pub bytes: Vec<u8>,
    pub sha256: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RemediationRequest {
    pub company_id: String,
    pub request_id: String,
    pub order_id: String,
    pub input_json: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct RiskAdoption {
    pub candidate_id: String,
    pub company_id: String,
    pub activity_id: i64,
    pub activity_hash: String,
    pub risk_id: i64,
    pub suggestion_json: String,
    pub citations_json: String,
    pub prompt_version: String,
    pub model: String,
    pub lec_l: f64,
    pub lec_e: f64,
    pub lec_c: f64,
    pub lec_d: f64,
    pub risk_level: String,
    pub adopted_at: i64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct FollowupAdoption {
    pub candidate_id: String,
    pub company_id: String,
    pub kind: String,
    pub risk_id: i64,
    pub item_id: i64,
    pub control_measure_id: Option<i64>,
    pub suggestion_json: String,
    pub source_json: String,
    pub source_hash: String,
    pub citations_json: String,
    pub prompt_version: String,
    pub model: String,
    pub adopted_at: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RiskLevel {
    Red,
    Orange,
    Yellow,
    Blue,
}

impl RiskLevel {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Red => "red",
            Self::Orange => "orange",
            Self::Yellow => "yellow",
            Self::Blue => "blue",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RiskCandidateCitation {
    pub article_id: String,
    pub regulation_name: String,
    pub article_number: String,
    pub excerpt: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CitationSnapshot {
    pub citation: RiskCandidateCitation,
    pub hash: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RiskCandidate {
    pub id: String,
    pub activity_id: i64,
    pub hazard_source: String,
    pub hazard_category: String,
    pub accident_type: String,
    pub verification: String,
    pub citations: Vec<RiskCandidateCitation>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct AdoptRiskCandidateResult {
    pub risk_id: i64,
    pub activity_id: i64,
    pub lec_d: f64,
    pub risk_level: String,
}

#[derive(Debug, Clone)]
pub struct AiSettings {
    pub api_enabled: bool,
    pub api_base_url: String,
    pub api_model: String,
    pub credential: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CompanySession {
    pub company_id: String,
    pub revision: u64,
}

pub fn object<'a>(value: &'a Value) -> Result<&'a Map<String, Value>, AppError> {
    value.as_object().ok_or_else(|| invalid("请求参数无效"))
}

pub fn reject_unknown(obj: &Map<String, Value>, allowed: &[&str]) -> Result<(), AppError> {
    if obj.keys().any(|key| !allowed.contains(&key.as_str())) {
        return Err(invalid("请求参数无效"));
    }
    Ok(())
}

pub fn chars_len(value: &str) -> usize {
    value.chars().count()
}

pub fn trimmed_text(value: &str, max: usize) -> Result<String, AppError> {
    let trimmed = value.trim();
    let len = chars_len(trimmed);
    if len < 1 || len > max {
        return Err(invalid("请求参数无效"));
    }
    Ok(trimmed.to_string())
}

pub fn bounded_string(value: &str, max: usize) -> Result<String, AppError> {
    if chars_len(value) > max {
        return Err(invalid("请求参数无效"));
    }
    Ok(value.to_string())
}

fn require<'a>(obj: &'a Map<String, Value>, key: &str) -> Result<&'a Value, AppError> {
    obj.get(key).ok_or_else(|| invalid("请求参数无效"))
}

fn require_str<'a>(obj: &'a Map<String, Value>, key: &str) -> Result<&'a str, AppError> {
    require(obj, key)?
        .as_str()
        .ok_or_else(|| invalid("请求参数无效"))
}

pub fn valid_deadline(value: &str) -> bool {
    let Ok(date) = chrono::NaiveDate::parse_from_str(value, "%Y-%m-%d") else {
        return false;
    };
    date.format("%Y-%m-%d").to_string() == value
}

pub fn parse_profile(value: &Value) -> Result<RiskCompanyProfile, AppError> {
    let obj = object(value)?;
    reject_unknown(
        obj,
        &[
            "id",
            "name",
            "industry",
            "scale",
            "processDesc",
            "specialEquipment",
            "chemicals",
            "riskTags",
        ],
    )?;
    let id = require_str(obj, "id")?;
    if id.is_empty() || chars_len(id) > MAX_ID {
        return Err(invalid("请求参数无效"));
    }
    let name = trimmed_text(require_str(obj, "name")?, MAX_TEXT)?;
    let industry = bounded_string(require_str(obj, "industry")?, MAX_SHORT)?;
    let scale = bounded_string(require_str(obj, "scale")?, MAX_SHORT)?;
    let process_desc = bounded_string(require_str(obj, "processDesc")?, MAX_PROCESS)?;
    let special_equipment = parse_text_list(require(obj, "specialEquipment")?)?;
    let chemicals = parse_text_list(require(obj, "chemicals")?)?;
    let risk_tags = parse_text_list(require(obj, "riskTags")?)?;
    Ok(RiskCompanyProfile {
        id: id.to_string(),
        name,
        industry,
        scale,
        process_desc,
        special_equipment,
        chemicals,
        risk_tags,
    })
}

fn parse_text_list(value: &Value) -> Result<Vec<String>, AppError> {
    let items = value.as_array().ok_or_else(|| invalid("请求参数无效"))?;
    if items.len() > MAX_LIST {
        return Err(invalid("请求参数无效"));
    }
    items
        .iter()
        .map(|item| {
            trimmed_text(
                item.as_str().ok_or_else(|| invalid("请求参数无效"))?,
                MAX_TEXT,
            )
        })
        .collect()
}

pub fn parse_record_inspection(value: &Value) -> Result<RecordInspectionInput, AppError> {
    let obj = object(value)?;
    reject_unknown(
        obj,
        &[
            "inspectionItemId",
            "result",
            "inspector",
            "note",
            "inspectedAt",
        ],
    )?;
    let inspection_item_id = require(obj, "inspectionItemId")?
        .as_i64()
        .filter(|id| *id > 0)
        .ok_or_else(|| invalid("请求参数无效"))?;
    let result = require_str(obj, "result")?;
    if result != "passed" && result != "issue" {
        return Err(invalid("请求参数无效"));
    }
    let inspector = trimmed_text(require_str(obj, "inspector")?, MAX_TEXT)?;
    let note = require_str(obj, "note")?.trim();
    if chars_len(note) > MAX_NOTE {
        return Err(invalid("请求参数无效"));
    }
    if result == "issue" && note.is_empty() {
        return Err(invalid("发现问题必须填写说明"));
    }
    let inspected_at = match obj.get("inspectedAt") {
        None => None,
        Some(raw) => Some(
            raw.as_i64()
                .filter(|n| *n > 0)
                .ok_or_else(|| invalid("请求参数无效"))?,
        ),
    };
    Ok(RecordInspectionInput {
        inspection_item_id,
        result: result.to_string(),
        inspector,
        note: note.to_string(),
        inspected_at,
    })
}

pub fn parse_create_remediation(value: &Value) -> Result<CreateRemediationInput, AppError> {
    let obj = object(value)?;
    reject_unknown(
        obj,
        &[
            "requestId",
            "sourceKind",
            "sourceId",
            "title",
            "description",
            "responsiblePerson",
            "deadline",
            "plan",
            "actor",
        ],
    )?;
    let request_id = require_str(obj, "requestId")?;
    let source_id = require_str(obj, "sourceId")?;
    if request_id.is_empty()
        || chars_len(request_id) > MAX_ID
        || source_id.is_empty()
        || chars_len(source_id) > MAX_ID
    {
        return Err(invalid("请求参数无效"));
    }
    let source_kind = require_str(obj, "sourceKind")?;
    if source_kind != "article" && source_kind != "inspection" {
        return Err(invalid("请求参数无效"));
    }
    let deadline = require_str(obj, "deadline")?;
    if !valid_deadline(deadline) {
        return Err(invalid("期限无效"));
    }
    Ok(CreateRemediationInput {
        request_id: request_id.to_string(),
        source_kind: source_kind.to_string(),
        source_id: source_id.to_string(),
        title: trimmed_text(require_str(obj, "title")?, MAX_TEXT)?,
        description: trimmed_text(require_str(obj, "description")?, MAX_TEXT)?,
        responsible_person: trimmed_text(require_str(obj, "responsiblePerson")?, MAX_TEXT)?,
        deadline: deadline.to_string(),
        plan: trimmed_text(require_str(obj, "plan")?, MAX_TEXT)?,
        actor: trimmed_text(require_str(obj, "actor")?, MAX_TEXT)?,
    })
}

pub fn parse_transition(value: &Value) -> Result<TransitionRemediationInput, AppError> {
    let obj = object(value)?;
    reject_unknown(obj, &["id", "expectedRevision", "action", "actor", "note"])?;
    let id = require_str(obj, "id")?;
    if id.is_empty() || chars_len(id) > MAX_ID {
        return Err(invalid("请求参数无效"));
    }
    let expected_revision = require(obj, "expectedRevision")?
        .as_i64()
        .filter(|n| *n > 0)
        .ok_or_else(|| invalid("请求参数无效"))?;
    let action = require_str(obj, "action")?;
    if !matches!(action, "start" | "submit" | "close" | "return") {
        return Err(invalid("请求参数无效"));
    }
    let note = require_str(obj, "note")?.trim();
    if chars_len(note) > MAX_NOTE {
        return Err(invalid("请求参数无效"));
    }
    Ok(TransitionRemediationInput {
        id: id.to_string(),
        expected_revision,
        action: action.to_string(),
        actor: trimmed_text(require_str(obj, "actor")?, MAX_TEXT)?,
        note: note.to_string(),
    })
}

pub fn valid_file_name(value: &str) -> bool {
    let len = chars_len(value);
    len >= 1
        && len <= 255
        && value != "."
        && value != ".."
        && !value
            .chars()
            .any(|ch| ch == '\\' || ch == '/' || ch.is_control())
}

pub fn activity_type_ok(value: &str) -> bool {
    matches!(value, "regular" | "unusual" | "emergency")
}

pub fn activity_status_ok(value: &str) -> bool {
    matches!(value, "draft" | "confirmed")
}

pub fn activity_source_ok(value: &str) -> bool {
    matches!(value, "ai" | "manual")
}

pub fn hazard_category_ok(value: &str) -> bool {
    matches!(value, "energy" | "material" | "behavior" | "environment")
}

pub fn eval_method_ok(value: &str) -> bool {
    matches!(value, "lec" | "matrix")
}

pub fn risk_level_ok(value: &str) -> bool {
    matches!(value, "red" | "orange" | "yellow" | "blue")
}

pub fn hierarchy_ok(value: &str) -> bool {
    matches!(
        value,
        "eliminate" | "substitute" | "engineering" | "administrative" | "ppe"
    )
}

pub fn control_level_ok(value: &str) -> bool {
    matches!(value, "company" | "workshop" | "team" | "post")
}

pub fn frequency_ok(value: &str) -> bool {
    matches!(
        value,
        "daily" | "weekly" | "monthly" | "quarterly" | "yearly"
    )
}

pub fn normalize_legal_basis(value: Option<&str>) -> Vec<String> {
    let Some(raw) = value else { return Vec::new() };
    if raw.trim().is_empty() {
        return Vec::new();
    }
    if let Ok(parsed) = serde_json::from_str::<Value>(raw) {
        if let Some(items) = parsed.as_array() {
            if items.iter().all(|item| item.is_string()) {
                return items
                    .iter()
                    .filter_map(|item| item.as_str().map(str::to_string))
                    .collect();
            }
        }
    }
    vec![raw.to_string()]
}

pub fn slice_chars(value: &str, start: usize, end: usize) -> String {
    value
        .chars()
        .skip(start)
        .take(end.saturating_sub(start))
        .collect()
}

pub fn char_index(haystack: &str, needle: &str) -> Option<usize> {
    haystack
        .find(needle)
        .map(|byte| haystack[..byte].chars().count())
}
