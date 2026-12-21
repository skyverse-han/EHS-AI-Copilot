use crate::error::{ErrorCode, TrainingError};
use crate::jsutil::{js_json_string, js_trim};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::BTreeMap;

pub const MAX_SAFE_INTEGER: u64 = (1_u64 << 53) - 1;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TrainingAudience {
    NewEmployee,
    Operator,
    Manager,
}

impl TrainingAudience {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::NewEmployee => "new_employee",
            Self::Operator => "operator",
            Self::Manager => "manager",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::NewEmployee => "新员工",
            Self::Operator => "操作工",
            Self::Manager => "管理层",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "new_employee" => Some(Self::NewEmployee),
            "operator" => Some(Self::Operator),
            "manager" => Some(Self::Manager),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum JobStatus {
    Pending,
    Running,
    Paused,
    Completed,
    Failed,
}

impl JobStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Pending => "pending",
            Self::Running => "running",
            Self::Paused => "paused",
            Self::Completed => "completed",
            Self::Failed => "failed",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "pending" => Some(Self::Pending),
            "running" => Some(Self::Running),
            "paused" => Some(Self::Paused),
            "completed" => Some(Self::Completed),
            "failed" => Some(Self::Failed),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum TrainingSource {
    Risk { id: i64 },
    Remediation { id: String },
}

impl TrainingSource {
    pub fn kind_label(&self) -> &'static str {
        match self {
            Self::Risk { .. } => "风险条目",
            Self::Remediation { .. } => "整改工单",
        }
    }

    pub fn id_text(&self) -> String {
        match self {
            Self::Risk { id } => id.to_string(),
            Self::Remediation { id } => id.clone(),
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct TrainingSourceSnapshot {
    pub source: TrainingSource,
    pub title: String,
    pub description: String,
}

impl Serialize for TrainingSourceSnapshot {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        self.to_json().serialize(serializer)
    }
}

impl<'de> Deserialize<'de> for TrainingSourceSnapshot {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let value = Value::deserialize(deserializer)?;
        Self::from_json(&value).map_err(serde::de::Error::custom)
    }
}

impl TrainingSourceSnapshot {
    pub fn to_json(&self) -> Value {
        let mut map = Map::new();
        match &self.source {
            TrainingSource::Risk { id } => {
                map.insert("kind".into(), Value::String("risk".into()));
                map.insert("id".into(), Value::Number((*id).into()));
            }
            TrainingSource::Remediation { id } => {
                map.insert("kind".into(), Value::String("remediation".into()));
                map.insert("id".into(), Value::String(id.clone()));
            }
        }
        map.insert("title".into(), Value::String(self.title.clone()));
        map.insert(
            "description".into(),
            Value::String(self.description.clone()),
        );
        Value::Object(map)
    }

    pub fn from_json(value: &Value) -> Result<Self, TrainingError> {
        let object = value
            .as_object()
            .ok_or_else(|| TrainingError::invalid("培训来源无效"))?;
        let kind = object.get("kind").and_then(Value::as_str).unwrap_or("");
        let title = object
            .get("title")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let description = object
            .get("description")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let source = match kind {
            "risk" => {
                let id = object
                    .get("id")
                    .and_then(json_i64)
                    .ok_or_else(|| TrainingError::invalid("培训来源无效"))?;
                TrainingSource::Risk { id }
            }
            "remediation" => {
                let id = object
                    .get("id")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                TrainingSource::Remediation { id }
            }
            _ => return Err(TrainingError::invalid("培训来源无效")),
        };
        Ok(Self {
            source,
            title,
            description,
        })
    }

    pub fn prompt_material(&self) -> String {
        format!(
            "{{\"title\":{},\"description\":{}}}",
            js_json_string(&self.title),
            js_json_string(&self.description)
        )
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrainingJobInput {
    pub topic: String,
    pub audience: TrainingAudience,
    pub duration: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub industry: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub emphasis: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub audience_count: Option<u32>,
}

impl TrainingJobInput {
    pub fn parse(value: &Value) -> Result<Self, TrainingError> {
        let object = value
            .as_object()
            .ok_or_else(|| TrainingError::invalid("请填写有效的培训主题、受众、时长和人数"))?;
        let topic = required_string(object, "topic")?;
        let audience = object
            .get("audience")
            .and_then(Value::as_str)
            .and_then(TrainingAudience::parse)
            .ok_or_else(|| TrainingError::invalid("请填写有效的培训主题、受众、时长和人数"))?;
        let duration = object
            .get("duration")
            .and_then(json_u32)
            .filter(|value| matches!(value, 30 | 60 | 120 | 240))
            .ok_or_else(|| TrainingError::invalid("请填写有效的培训主题、受众、时长和人数"))?;
        let industry = optional_trimmed(object, "industry")?;
        let emphasis = optional_trimmed(object, "emphasis")?;
        let audience_count = match object.get("audienceCount") {
            None => None,
            Some(Value::Null) => {
                return Err(TrainingError::invalid(
                    "请填写有效的培训主题、受众、时长和人数",
                ))
            }
            Some(value) => {
                Some(json_u32(value).filter(|count| *count > 0).ok_or_else(|| {
                    TrainingError::invalid("请填写有效的培训主题、受众、时长和人数")
                })?)
            }
        };
        let input = Self {
            topic,
            audience,
            duration,
            industry,
            emphasis,
            audience_count,
        };
        validate_job_input(&input)
    }
}

pub fn validate_job_input(input: &TrainingJobInput) -> Result<TrainingJobInput, TrainingError> {
    let invalid = || TrainingError::invalid("请填写有效的培训主题、受众、时长和人数");
    let topic = js_trim(&input.topic);
    let topic_len = crate::jsutil::utf16_len(topic);
    if topic_len < 1 || topic_len > 10_000 {
        return Err(invalid());
    }
    if !matches!(input.duration, 30 | 60 | 120 | 240) {
        return Err(invalid());
    }
    let industry = normalize_optional(input.industry.as_deref(), 10_000)?;
    let emphasis = normalize_optional(input.emphasis.as_deref(), 10_000)?;
    if let Some(0) = input.audience_count {
        return Err(invalid());
    }
    Ok(TrainingJobInput {
        topic: topic.to_string(),
        audience: input.audience,
        duration: input.duration,
        industry,
        emphasis,
        audience_count: input.audience_count,
    })
}

fn normalize_optional(value: Option<&str>, max: usize) -> Result<Option<String>, TrainingError> {
    match value {
        None => Ok(None),
        Some(text) => {
            let trimmed = js_trim(text);
            if crate::jsutil::utf16_len(trimmed) > max {
                return Err(TrainingError::invalid(
                    "请填写有效的培训主题、受众、时长和人数",
                ));
            }
            Ok(Some(trimmed.to_string()))
        }
    }
}

fn required_string(object: &Map<String, Value>, key: &str) -> Result<String, TrainingError> {
    match object.get(key) {
        Some(Value::String(text)) => Ok(text.clone()),
        _ => Err(TrainingError::invalid(
            "请填写有效的培训主题、受众、时长和人数",
        )),
    }
}

fn optional_trimmed(
    object: &Map<String, Value>,
    key: &str,
) -> Result<Option<String>, TrainingError> {
    match object.get(key) {
        None => Ok(None),
        Some(Value::Null) => Err(TrainingError::invalid(
            "请填写有效的培训主题、受众、时长和人数",
        )),
        Some(Value::String(text)) => Ok(Some(text.clone())),
        Some(_) => Err(TrainingError::invalid(
            "请填写有效的培训主题、受众、时长和人数",
        )),
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Stage1Output {
    pub objectives: Vec<String>,
    pub knowledge_points: Vec<String>,
    pub search_keywords: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RegulationExcerpt {
    pub name: String,
    pub article: String,
    pub summary: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub article_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub content_hash: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub regulation_file_id: Option<String>,
}

impl RegulationExcerpt {
    pub fn is_verified(&self) -> bool {
        nonempty(self.article_id.as_deref()) && nonempty(self.content_hash.as_deref())
    }
}

fn nonempty(value: Option<&str>) -> bool {
    value.is_some_and(|text| !text.is_empty())
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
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
    pub legal_status: Option<String>,
    pub disposition: String,
    pub explanation: String,
}

impl RegulationScopeEntry {
    pub fn display_label(&self) -> &str {
        match self.label.as_deref() {
            Some(label) if !label.is_empty() => label,
            _ => "未关联版本",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RegulationScopeSnapshot {
    pub as_of: String,
    pub files: Vec<RegulationScopeEntry>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RegulationScopeInput {
    pub as_of: String,
    pub file_ids: Vec<String>,
    pub revision: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RegulationScopePreview {
    pub as_of: String,
    pub revision: String,
    pub entries: Vec<RegulationScopeEntry>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Stage2Output {
    pub regulations: Vec<RegulationExcerpt>,
    pub accident_cases: Vec<AccidentCase>,
    pub standards: Vec<StandardPoint>,
    pub structure_notes: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub regulation_scope: Option<RegulationScopeSnapshot>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccidentCase {
    pub title: String,
    pub summary: String,
    pub lesson: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StandardPoint {
    pub name: String,
    pub key_point: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OutlineChapter {
    pub title: String,
    pub duration: f64,
    pub objectives: Vec<String>,
    pub key_points: Vec<String>,
    pub interaction: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Stage3Output {
    pub outline: OutlineBody,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OutlineBody {
    pub chapters: Vec<OutlineChapter>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SlideContent {
    pub title: String,
    pub bullets: Vec<String>,
    pub speaker_note: String,
    pub visual_description: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChapterContent {
    pub slides: Vec<SlideContent>,
    pub interaction: Vec<String>,
    pub key_message: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Stage4Output {
    pub chapters: Vec<ChapterContent>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Stage5Outputs {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub package_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pptx_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub html_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub script_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub quiz_path: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct TrainingJob {
    pub id: String,
    pub created_at: u64,
    pub updated_at: u64,
    pub input: TrainingJobInput,
    pub source_risk_item_id: Option<i64>,
    pub source_snapshot: Option<TrainingSourceSnapshot>,
    pub outline_revision: u64,
    pub chapter_checkpoints: Option<BTreeMap<u32, ChapterContent>>,
    pub stage: u32,
    pub status: JobStatus,
    pub error_message: Option<String>,
    pub stage1_output: Option<Stage1Output>,
    pub stage2_output: Option<Stage2Output>,
    pub stage3_output: Option<Stage3Output>,
    pub stage4_output: Option<Stage4Output>,
    pub stage5_outputs: Option<Stage5Outputs>,
    pub user_edits: Option<Value>,
    pub token_usage: Option<Value>,
}

impl TrainingJob {
    pub fn to_json(&self) -> Value {
        let mut map = Map::new();
        map.insert("id".into(), Value::String(self.id.clone()));
        map.insert("createdAt".into(), json_u64(self.created_at));
        map.insert("updatedAt".into(), json_u64(self.updated_at));
        map.insert(
            "input".into(),
            serde_json::to_value(&self.input).unwrap_or(Value::Null),
        );
        if let Some(id) = self.source_risk_item_id {
            map.insert("sourceRiskItemId".into(), Value::Number(id.into()));
        }
        if let Some(snapshot) = &self.source_snapshot {
            map.insert("sourceSnapshot".into(), snapshot.to_json());
        }
        map.insert("outlineRevision".into(), json_u64(self.outline_revision));
        if let Some(checkpoints) = &self.chapter_checkpoints {
            map.insert(
                "chapterCheckpoints".into(),
                serde_json::to_value(checkpoints).unwrap_or(Value::Null),
            );
        }
        map.insert("stage".into(), json_u64(self.stage as u64));
        map.insert("status".into(), Value::String(self.status.as_str().into()));
        if let Some(message) = &self.error_message {
            if !message.is_empty() {
                map.insert("errorMessage".into(), Value::String(message.clone()));
            }
        }
        insert_option(&mut map, "stage1Output", &self.stage1_output);
        insert_option(&mut map, "stage2Output", &self.stage2_output);
        insert_option(&mut map, "stage3Output", &self.stage3_output);
        insert_option(&mut map, "stage4Output", &self.stage4_output);
        insert_option(&mut map, "stage5Outputs", &self.stage5_outputs);
        if let Some(edits) = &self.user_edits {
            map.insert("userEdits".into(), edits.clone());
        }
        if let Some(usage) = &self.token_usage {
            map.insert("tokenUsage".into(), usage.clone());
        }
        Value::Object(map)
    }
}

fn insert_option<T: Serialize>(map: &mut Map<String, Value>, key: &str, value: &Option<T>) {
    if let Some(value) = value {
        if let Ok(json) = serde_json::to_value(value) {
            map.insert(key.into(), json);
        }
    }
}

fn json_u64(value: u64) -> Value {
    if value <= i64::MAX as u64 {
        Value::Number((value as i64).into())
    } else {
        Value::Number(serde_json::Number::from(value))
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct TrainingJobRow {
    pub id: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub input: String,
    pub source_risk_item_id: Option<i64>,
    pub source_snapshot: Option<String>,
    pub stage: i64,
    pub status: String,
    pub error_message: Option<String>,
    pub stage1_output: Option<String>,
    pub stage2_output: Option<String>,
    pub stage3_output: Option<String>,
    pub stage4_output: Option<String>,
    pub stage5_outputs: Option<String>,
    pub user_edits: Option<String>,
    pub token_usage: Option<String>,
    pub outline_revision: i64,
    pub chapter_checkpoints: Option<String>,
}

impl TrainingJob {
    pub fn to_row(&self) -> TrainingJobRow {
        let json = |value: &Option<Value>| value.as_ref().map(|item| item.to_string());
        TrainingJobRow {
            id: self.id.clone(),
            created_at: self.created_at as i64,
            updated_at: self.updated_at as i64,
            input: serde_json::to_string(&self.input).unwrap_or_else(|_| "{}".into()),
            source_risk_item_id: self.source_risk_item_id.filter(|id| *id != 0),
            source_snapshot: self
                .source_snapshot
                .as_ref()
                .map(|snapshot| snapshot.to_json().to_string()),
            stage: self.stage as i64,
            status: self.status.as_str().into(),
            error_message: self
                .error_message
                .clone()
                .filter(|message| !message.is_empty()),
            stage1_output: json_of(&self.stage1_output),
            stage2_output: json_of(&self.stage2_output),
            stage3_output: json_of(&self.stage3_output),
            stage4_output: json_of(&self.stage4_output),
            stage5_outputs: json_of(&self.stage5_outputs),
            user_edits: json(&self.user_edits),
            token_usage: json(&self.token_usage),
            outline_revision: self.outline_revision as i64,
            chapter_checkpoints: self
                .chapter_checkpoints
                .as_ref()
                .and_then(|map| serde_json::to_string(map).ok()),
        }
    }

    pub fn from_row(row: &TrainingJobRow) -> Result<Self, TrainingError> {
        let input: TrainingJobInput = serde_json::from_str(&row.input)
            .map_err(|_| TrainingError::invalid("培训任务更新内容无效"))?;
        let source_snapshot = match &row.source_snapshot {
            Some(text) => {
                let value: Value = serde_json::from_str(text)
                    .map_err(|_| TrainingError::invalid("培训来源无效"))?;
                Some(TrainingSourceSnapshot::from_json(&value)?)
            }
            None => None,
        };
        let status = JobStatus::parse(&row.status)
            .ok_or_else(|| TrainingError::invalid("培训任务更新内容无效"))?;
        Ok(Self {
            id: row.id.clone(),
            created_at: row.created_at.max(0) as u64,
            updated_at: row.updated_at.max(0) as u64,
            input,
            source_risk_item_id: row.source_risk_item_id.filter(|id| *id != 0),
            source_snapshot,
            outline_revision: row.outline_revision.max(0) as u64,
            chapter_checkpoints: parse_option(&row.chapter_checkpoints)?,
            stage: row.stage.max(0) as u32,
            status,
            error_message: row
                .error_message
                .clone()
                .filter(|message| !message.is_empty()),
            stage1_output: parse_option(&row.stage1_output)?,
            stage2_output: parse_option(&row.stage2_output)?,
            stage3_output: parse_option(&row.stage3_output)?,
            stage4_output: parse_option(&row.stage4_output)?,
            stage5_outputs: parse_option(&row.stage5_outputs)?,
            user_edits: parse_option(&row.user_edits)?,
            token_usage: parse_option(&row.token_usage)?,
        })
    }
}

fn json_of<T: Serialize>(value: &Option<T>) -> Option<String> {
    value
        .as_ref()
        .and_then(|item| serde_json::to_string(item).ok())
}

fn parse_option<T: for<'de> Deserialize<'de>>(
    value: &Option<String>,
) -> Result<Option<T>, TrainingError> {
    match value {
        None => Ok(None),
        Some(text) => serde_json::from_str(text)
            .map(Some)
            .map_err(|_| TrainingError::invalid("培训任务更新内容无效")),
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct JobPatch {
    pub expected_outline_revision: Option<u64>,
    pub stage: Option<u32>,
    pub status: Option<JobStatus>,
    pub error_message: Option<String>,
    pub stage1_output: Option<Stage1Output>,
    pub stage2_output: Option<Stage2Output>,
    pub stage3_output: Option<Stage3Output>,
    pub stage4_output: Option<Stage4Output>,
    pub stage5_outputs: Option<Stage5Outputs>,
    pub user_edits: Option<Value>,
    pub token_usage: Option<Value>,
}

impl Default for JobPatch {
    fn default() -> Self {
        Self {
            expected_outline_revision: None,
            stage: None,
            status: None,
            error_message: None,
            stage1_output: None,
            stage2_output: None,
            stage3_output: None,
            stage4_output: None,
            stage5_outputs: None,
            user_edits: None,
            token_usage: None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ChapterActivity {
    Generating,
    Failed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ActiveChapter {
    pub index: u32,
    pub status: ChapterActivity,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ArticleMatch {
    pub article_id: String,
    pub regulation_file_id: String,
    pub regulation_name: String,
    pub article_number: String,
    pub content: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct RiskSourceRecord {
    pub title: String,
    pub activity: String,
    pub accident: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct RemediationSourceRecord {
    pub title: String,
    pub description: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Quiz {
    pub single_choice: Vec<SingleChoice>,
    pub multi_choice: Vec<MultiChoice>,
    pub true_false: Vec<TrueFalse>,
    pub case_analysis: Vec<CaseAnalysis>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ChoiceOptions {
    #[serde(rename = "A")]
    pub a: String,
    #[serde(rename = "B")]
    pub b: String,
    #[serde(rename = "C")]
    pub c: String,
    #[serde(rename = "D")]
    pub d: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct MultiOptions {
    #[serde(rename = "A")]
    pub a: String,
    #[serde(rename = "B")]
    pub b: String,
    #[serde(rename = "C")]
    pub c: String,
    #[serde(rename = "D")]
    pub d: String,
    #[serde(rename = "E")]
    pub e: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct SingleChoice {
    pub question: String,
    pub options: ChoiceOptions,
    pub answer: String,
    pub explanation: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct MultiChoice {
    pub question: String,
    pub options: MultiOptions,
    pub answer: Vec<String>,
    pub explanation: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct TrueFalse {
    pub statement: String,
    pub answer: bool,
    pub explanation: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaseAnalysis {
    pub scenario: String,
    pub questions: Vec<String>,
    pub reference_answer: String,
}

pub fn json_i64(value: &Value) -> Option<i64> {
    match value {
        Value::Number(number) => number.as_i64().or_else(|| {
            number.as_f64().and_then(|float| {
                if float.is_finite()
                    && float.fract() == 0.0
                    && (i64::MIN as f64..=i64::MAX as f64).contains(&float)
                {
                    Some(float as i64)
                } else {
                    None
                }
            })
        }),
        _ => None,
    }
}

pub fn json_u32(value: &Value) -> Option<u32> {
    json_i64(value).and_then(|number| u32::try_from(number).ok())
}

pub fn parse_job_id(id: &str) -> Result<String, TrainingError> {
    let trimmed = js_trim(id);
    let len = crate::jsutil::utf16_len(trimmed);
    if len < 1 || len > 256 {
        return Err(TrainingError::new(
            ErrorCode::InvalidParams,
            "培训任务编号无效",
        ));
    }
    Ok(trimmed.to_string())
}

pub fn is_safe_revision(value: u64) -> bool {
    value <= MAX_SAFE_INTEGER
}
