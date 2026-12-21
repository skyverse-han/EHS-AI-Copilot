use crate::error::TrainingError;
use crate::jsutil::{is_js_ws, js_trim, utf16_len};
use crate::types::{
    is_safe_revision, ArticleMatch, JobPatch, JobStatus, RegulationExcerpt, RegulationScopeInput,
    RegulationScopeSnapshot, RemediationSourceRecord, RiskSourceRecord, Stage2Output, Stage4Output,
    TrainingJob, TrainingSource, TrainingSourceSnapshot, MAX_SAFE_INTEGER,
};
use crate::validate::{normalize_update_stage3, normalize_update_stage4};
use sha2::{Digest, Sha256};
use std::collections::HashSet;

pub trait TrainingCatalog {
    fn read_risk(
        &self,
        company_id: &str,
        id: i64,
    ) -> Result<Option<RiskSourceRecord>, TrainingError>;
    fn read_remediation(
        &self,
        company_id: &str,
        id: &str,
    ) -> Result<Option<RemediationSourceRecord>, TrainingError>;
    fn search_articles(
        &self,
        keyword: &str,
        limit: usize,
        regulation_file_ids: Option<&[String]>,
    ) -> Result<Vec<ArticleMatch>, TrainingError>;
    fn resolve_regulation_scope(
        &self,
        input: &RegulationScopeInput,
    ) -> Result<RegulationScopeSnapshot, TrainingError>;
}

pub fn resolve_requested_source(
    legacy_risk_id: Option<i64>,
    source: Option<TrainingSource>,
) -> Result<Option<TrainingSource>, TrainingError> {
    if let Some(id) = legacy_risk_id {
        if !positive_risk_id(id) {
            return Err(TrainingError::invalid("培训来源风险编号无效"));
        }
    }
    let source = source.map(normalize_source);
    if let Some(source) = &source {
        match source {
            TrainingSource::Risk { id } if !positive_risk_id(*id) => {
                return Err(TrainingError::invalid("培训来源无效"))
            }
            TrainingSource::Remediation { id } if utf16_len(id) < 1 || utf16_len(id) > 256 => {
                return Err(TrainingError::invalid("培训来源无效"));
            }
            _ => {}
        }
    }
    match (legacy_risk_id, source) {
        (Some(id), Some(TrainingSource::Risk { id: source_id })) if id == source_id => {
            Ok(Some(TrainingSource::Risk { id }))
        }
        (Some(_), Some(_)) => Err(TrainingError::invalid("培训来源风险编号不一致")),
        (Some(id), None) => Ok(Some(TrainingSource::Risk { id })),
        (None, Some(source)) => Ok(Some(source)),
        (None, None) => Ok(None),
    }
}

fn positive_risk_id(id: i64) -> bool {
    id > 0 && (id as u64) <= MAX_SAFE_INTEGER
}

fn normalize_source(source: TrainingSource) -> TrainingSource {
    match source {
        TrainingSource::Remediation { id } => TrainingSource::Remediation {
            id: js_trim(&id).to_string(),
        },
        other => other,
    }
}

pub fn read_source_snapshot<C: TrainingCatalog + ?Sized>(
    catalog: &C,
    company_id: Option<&str>,
    source: &TrainingSource,
) -> Result<TrainingSourceSnapshot, TrainingError> {
    let company_id = company_id
        .filter(|id| !id.is_empty())
        .ok_or_else(|| TrainingError::invalid("请先选择当前企业"))?;
    match source {
        TrainingSource::Risk { id } => {
            let row = catalog.read_risk(company_id, *id)?.ok_or_else(|| {
                TrainingError::invalid("培训来源必须是当前企业已确认作业活动中的风险条目")
            })?;
            Ok(TrainingSourceSnapshot {
                source: source.clone(),
                title: row.title,
                description: format!("作业活动：{}；事故类型：{}", row.activity, row.accident),
            })
        }
        TrainingSource::Remediation { id } => {
            let row = catalog
                .read_remediation(company_id, id)?
                .ok_or_else(|| TrainingError::invalid("培训来源必须是当前企业已保存的整改工单"))?;
            Ok(TrainingSourceSnapshot {
                source: source.clone(),
                title: row.title,
                description: row.description,
            })
        }
    }
}

pub fn apply_job_patch(
    current: &TrainingJob,
    patch: JobPatch,
) -> Result<TrainingJob, TrainingError> {
    if let Some(revision) = patch.expected_outline_revision {
        if !is_safe_revision(revision) || revision != current.outline_revision {
            return Err(TrainingError::invalid("培训大纲已变更，请刷新任务后重试"));
        }
    }
    if let Some(stage) = patch.stage {
        if !(1..=5).contains(&stage) {
            return Err(TrainingError::invalid("培训任务更新内容无效"));
        }
    }
    let stage3 = patch
        .stage3_output
        .as_ref()
        .map(normalize_update_stage3)
        .transpose()?;
    let stage4 = patch
        .stage4_output
        .as_ref()
        .map(normalize_update_stage4)
        .transpose()?;
    let stage1_changed = changed(&patch.stage1_output, &current.stage1_output);
    let stage2_changed = changed(&patch.stage2_output, &current.stage2_output);
    let stage3_changed = changed(&stage3, &current.stage3_output);
    let stage4_changed = changed(&stage4, &current.stage4_output);

    let mut job = current.clone();
    if let Some(stage) = patch.stage {
        job.stage = stage;
    }
    if let Some(status) = patch.status {
        job.status = status;
    }
    if let Some(message) = patch.error_message {
        job.error_message = (!message.is_empty()).then_some(message);
    }
    if let Some(value) = patch.stage1_output {
        job.stage1_output = Some(value);
    }
    if let Some(value) = patch.stage2_output {
        job.stage2_output = Some(value);
    }
    if let Some(value) = stage3 {
        job.stage3_output = Some(value);
    }
    if let Some(value) = stage4 {
        job.stage4_output = Some(value);
    }
    if let Some(value) = patch.stage5_outputs {
        job.stage5_outputs = Some(value);
    }
    if let Some(value) = patch.user_edits {
        job.user_edits = Some(value);
    }
    if let Some(value) = patch.token_usage {
        job.token_usage = Some(value);
    }

    let earliest = [stage1_changed, stage2_changed, stage3_changed]
        .into_iter()
        .position(|changed| changed);
    if let Some(earliest) = earliest {
        if earliest < 2 {
            job.stage3_output = None;
        }
        if earliest < 1 {
            job.stage2_output = None;
        }
        job.chapter_checkpoints = None;
        job.stage4_output = None;
        job.stage5_outputs = None;
        job.user_edits = None;
        if let Some(serde_json::Value::Object(usage)) = job.token_usage.as_mut() {
            usage.remove("total");
            if earliest < 1 {
                usage.remove("stage2");
            }
            if earliest < 2 {
                usage.remove("stage3");
            }
            usage.remove("stage4");
            usage.remove("stage5");
        }
        job.outline_revision = current.outline_revision.saturating_add(1);
        job.stage = job.stage.min(earliest as u32 + 2);
        if job.status == JobStatus::Completed {
            job.status = JobStatus::Paused;
        }
    } else if stage4_changed {
        if current.chapter_checkpoints.is_some() {
            return Err(TrainingError::invalid("请按章节保存当前大纲的培训内容"));
        }
        job.outline_revision = current.outline_revision.saturating_add(1);
        job.stage5_outputs = None;
        if job.status == JobStatus::Completed {
            job.status = JobStatus::Paused;
        }
    }
    Ok(job)
}

fn changed<T: PartialEq>(patch: &Option<T>, current: &Option<T>) -> bool {
    patch
        .as_ref()
        .is_some_and(|value| current.as_ref() != Some(value))
}

pub enum ChapterSave {
    Unchanged,
    Updated(TrainingJob),
}

pub fn apply_chapter_save(
    job: &TrainingJob,
    index: u32,
    outline_revision: u64,
    content: crate::types::ChapterContent,
) -> Result<ChapterSave, TrainingError> {
    if !is_safe_revision(outline_revision) || outline_revision != job.outline_revision {
        return Err(TrainingError::invalid("培训大纲已变更，请刷新任务后重试"));
    }
    let Some(chapters) = job
        .stage3_output
        .as_ref()
        .map(|output| &output.outline.chapters)
    else {
        return Err(TrainingError::invalid("培训章节不在当前大纲中"));
    };
    if chapters.get(index as usize).is_none() {
        return Err(TrainingError::invalid("培训章节不在当前大纲中"));
    }
    if job.stage4_output.is_some()
        || job
            .chapter_checkpoints
            .as_ref()
            .is_some_and(|map| map.contains_key(&index))
    {
        return Ok(ChapterSave::Unchanged);
    }
    let mut checkpoints = job.chapter_checkpoints.clone().unwrap_or_default();
    checkpoints.insert(index, content);
    let complete =
        (0..chapters.len()).all(|chapter_index| checkpoints.contains_key(&(chapter_index as u32)));
    let mut next = job.clone();
    if complete {
        let ordered = (0..chapters.len())
            .map(|chapter_index| checkpoints[&(chapter_index as u32)].clone())
            .collect();
        next.stage4_output = Some(Stage4Output { chapters: ordered });
        next.stage = 5;
        next.status = JobStatus::Paused;
        next.error_message = None;
    }
    next.chapter_checkpoints = Some(checkpoints);
    Ok(ChapterSave::Updated(next))
}

pub fn collect_keywords(job: &TrainingJob) -> Vec<String> {
    let mut candidates = vec![job.input.topic.clone()];
    candidates.extend(split_topic(&job.input.topic));
    if let Some(stage1) = &job.stage1_output {
        candidates.extend(stage1.search_keywords.iter().cloned());
    }
    let mut keywords = Vec::new();
    for candidate in candidates {
        let value = js_trim(&candidate);
        if value.is_empty()
            || utf16_len(value) > 120
            || keywords.iter().any(|existing: &String| existing == value)
        {
            continue;
        }
        keywords.push(value.to_string());
        if keywords.len() == 12 {
            break;
        }
    }
    keywords
}

fn split_topic(topic: &str) -> Vec<String> {
    let mut words = Vec::new();
    let mut word = String::new();
    for ch in topic.chars() {
        if is_topic_separator(ch) {
            if !word.is_empty() {
                words.push(std::mem::take(&mut word));
            }
        } else {
            word.push(ch);
        }
    }
    if !word.is_empty() {
        words.push(word);
    }
    words
}

fn is_topic_separator(ch: char) -> bool {
    is_js_ws(ch)
        || matches!(
            ch,
            '、' | '，' | ',' | '。' | '；' | ';' | '：' | ':' | '（' | '）' | '(' | ')'
        )
}

pub fn collect_training_sources<C: TrainingCatalog + ?Sized>(
    catalog: &C,
    job: &TrainingJob,
    scope: Option<&RegulationScopeInput>,
) -> Result<Stage2Output, TrainingError> {
    let regulation_scope = match scope {
        Some(input) => Some(catalog.resolve_regulation_scope(input)?),
        None => None,
    };
    let file_ids = regulation_scope.as_ref().map(|snapshot| {
        snapshot
            .files
            .iter()
            .map(|file| file.file_id.clone())
            .collect::<Vec<_>>()
    });
    let mut regulations = Vec::new();
    let mut seen = HashSet::new();
    for keyword in collect_keywords(job) {
        let hits = catalog.search_articles(&keyword, 6, file_ids.as_deref())?;
        for hit in hits.into_iter().take(6) {
            if js_trim(&hit.content).is_empty() || !seen.insert(hit.article_id.clone()) {
                continue;
            }
            regulations.push(RegulationExcerpt {
                name: hit.regulation_name,
                article: hit.article_number,
                summary: hit.content.chars().take(400).collect(),
                article_id: Some(hit.article_id),
                content_hash: Some(content_hash(&hit.content)),
                regulation_file_id: Some(hit.regulation_file_id),
            });
            if regulations.len() == 6 {
                break;
            }
        }
        if regulations.len() == 6 {
            break;
        }
    }
    let note = if regulations.is_empty() {
        "未找到相关的本地法规条款。".to_string()
    } else {
        format!("在当前企业法规库中找到 {} 条相关条款。", regulations.len())
    };
    Ok(Stage2Output {
        regulations,
        accident_cases: Vec::new(),
        standards: Vec::new(),
        structure_notes: vec![note],
        regulation_scope,
    })
}

pub fn content_hash(content: &str) -> String {
    format!("{:x}", Sha256::digest(content.as_bytes()))
}

pub fn next_training_stage(job: &TrainingJob) -> u32 {
    if job.stage1_output.is_none() {
        1
    } else if job.stage2_output.is_none() {
        2
    } else if job.stage3_output.is_none() {
        3
    } else if job.stage4_output.is_some() {
        5
    } else {
        4
    }
}

pub fn can_run_stage(
    loading: bool,
    current: Option<&TrainingJob>,
    job_id: &str,
    stage: u32,
) -> bool {
    if loading {
        return false;
    }
    let Some(job) = current else {
        return false;
    };
    job.id == job_id && job.stage5_outputs.is_none() && stage == next_training_stage(job)
}
