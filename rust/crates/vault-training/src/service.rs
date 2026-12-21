use crate::error::{ErrorCode, TrainingError};
use crate::export::generate_training_package;
use crate::jobs::{
    apply_chapter_save, apply_job_patch, can_run_stage, collect_training_sources,
    read_source_snapshot, resolve_requested_source, ChapterSave,
};
use crate::prompts::{
    build_stage1_prompt, build_stage3_prompt, build_stage4_prompt, build_stage5_quiz_prompt,
};
use crate::sqlite::TrainingDb;
use crate::types::{
    is_safe_revision, parse_job_id, validate_job_input, ActiveChapter, ChapterActivity, JobPatch,
    JobStatus, RegulationScopeInput, Stage3Output, Stage5Outputs, TrainingJob, TrainingSource,
};
use crate::validate::{
    chapter_from_json, parse_training_output, stage3_from_json, validate_outline, validate_stage1,
};
use serde_json::Value;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

pub trait TrainingModel {
    fn complete(&mut self, prompt: &str) -> Result<String, TrainingError>;
}

pub struct TrainingService {
    db: TrainingDb,
    company_id: Option<String>,
    current: Option<TrainingJob>,
    loading: bool,
    error: Option<String>,
    prefill: Option<TrainingSource>,
    draft_revision: u64,
    active_chapter: Option<ActiveChapter>,
    export_path: Option<String>,
    last_package: Option<Vec<u8>>,
}

impl TrainingService {
    pub fn open(path: impl AsRef<Path>) -> Result<Self, TrainingError> {
        Ok(Self {
            db: TrainingDb::open(path)?,
            company_id: None,
            current: None,
            loading: false,
            error: None,
            prefill: None,
            draft_revision: 0,
            active_chapter: None,
            export_path: None,
            last_package: None,
        })
    }

    pub fn schema_version(&self) -> Result<Option<String>, TrainingError> {
        self.db.schema_version()
    }

    pub fn preview_regulation_scope(
        &self,
        as_of: &str,
    ) -> Result<crate::types::RegulationScopePreview, TrainingError> {
        self.db.preview_regulation_scope(as_of)
    }

    pub fn set_company_id(&mut self, company_id: Option<String>) {
        self.company_id = company_id.filter(|id| !id.is_empty());
    }

    pub fn set_export_path(&mut self, path: impl Into<String>) {
        self.export_path = Some(path.into());
    }

    pub fn set_prefill(&mut self, source: Option<TrainingSource>) {
        if self.loading {
            return;
        }
        self.prefill = source;
        self.current = None;
        self.draft_revision = self.draft_revision.saturating_add(1);
        self.active_chapter = None;
        self.error = None;
    }

    pub fn is_loading(&self) -> bool {
        self.loading
    }

    pub fn error(&self) -> Option<&str> {
        self.error.as_deref()
    }

    pub fn draft_revision(&self) -> u64 {
        self.draft_revision
    }

    pub fn active_chapter(&self) -> Option<ActiveChapter> {
        self.active_chapter
    }

    pub fn current_job(&self) -> Option<&TrainingJob> {
        self.current.as_ref()
    }

    pub fn training_job(&self, id: &str) -> Result<Option<TrainingJob>, TrainingError> {
        let id = parse_job_id(id)?;
        self.db.job(&id)
    }

    pub fn training_jobs(&self) -> Result<Vec<TrainingJob>, TrainingError> {
        self.db.jobs()
    }

    pub fn last_package(&self) -> Option<&[u8]> {
        self.last_package.as_deref()
    }

    pub fn create_training_job(
        &mut self,
        input: crate::types::TrainingJobInput,
        legacy_risk_id: Option<i64>,
        source: Option<TrainingSource>,
    ) -> Result<TrainingJob, TrainingError> {
        let input = validate_job_input(&input)?;
        let source = resolve_requested_source(legacy_risk_id, source)?;
        let snapshot = match &source {
            Some(source) => Some(read_source_snapshot(
                &self.db,
                self.company_id.as_deref(),
                source,
            )?),
            None => None,
        };
        let now = now_ms();
        let source_risk_item_id = snapshot.as_ref().and_then(|item| match &item.source {
            TrainingSource::Risk { id } => Some(*id),
            TrainingSource::Remediation { .. } => None,
        });
        let job = TrainingJob {
            id: uuid::Uuid::new_v4().to_string(),
            created_at: now,
            updated_at: now,
            input,
            source_risk_item_id,
            source_snapshot: snapshot,
            outline_revision: 0,
            chapter_checkpoints: None,
            stage: 1,
            status: JobStatus::Pending,
            error_message: None,
            stage1_output: None,
            stage2_output: None,
            stage3_output: None,
            stage4_output: None,
            stage5_outputs: None,
            user_edits: None,
            token_usage: None,
        };
        self.db.insert_job(&job)?;
        self.current = Some(job.clone());
        Ok(job)
    }

    pub fn update_training_job(
        &mut self,
        id: &str,
        patch: JobPatch,
    ) -> Result<TrainingJob, TrainingError> {
        let id = parse_job_id(id)?;
        let current = self.stored(&id)?;
        let mut next = apply_job_patch(&current, patch)?;
        next.updated_at = now_ms();
        self.replace(next.clone())?;
        Ok(next)
    }

    pub fn save_training_chapter(
        &mut self,
        id: &str,
        index: u32,
        outline_revision: u64,
        content: &Value,
    ) -> Result<TrainingJob, TrainingError> {
        let content = chapter_from_json(content)?;
        let id = parse_job_id(id)?;
        let current = self.stored(&id)?;
        match apply_chapter_save(&current, index, outline_revision, content)? {
            ChapterSave::Unchanged => Ok(current),
            ChapterSave::Updated(mut job) => {
                job.updated_at = now_ms();
                self.replace(job.clone())?;
                Ok(job)
            }
        }
    }

    pub fn collect_training_sources(
        &self,
        id: &str,
        scope: Option<&RegulationScopeInput>,
    ) -> Result<crate::types::Stage2Output, TrainingError> {
        let id = parse_job_id(id)?;
        let job = self.stored(&id)?;
        collect_training_sources(&self.db, &job, scope)
    }

    pub fn export_training_package(
        &mut self,
        id: &str,
        outline_revision: u64,
        quiz: &Value,
        package_path: &str,
    ) -> Result<(TrainingJob, Vec<u8>), TrainingError> {
        if !is_safe_revision(outline_revision) {
            return Err(TrainingError::invalid("培训任务参数无效"));
        }
        let id = parse_job_id(id)?;
        let job = self.stored(&id)?;
        if job.outline_revision != outline_revision {
            return Err(TrainingError::invalid("培训大纲已变更，请重新生成后导出"));
        }
        let stage3_len = job
            .stage3_output
            .as_ref()
            .map(|output| output.outline.chapters.len());
        let stage4_len = job
            .stage4_output
            .as_ref()
            .map(|output| output.chapters.len());
        if stage3_len.is_none() || stage4_len.is_none() || stage3_len != stage4_len {
            return Err(TrainingError::invalid("请先完成全部培训章节"));
        }
        let bytes = generate_training_package(&job, quiz)?;
        let updated = self.update_training_job(
            &id,
            JobPatch {
                expected_outline_revision: Some(outline_revision),
                stage: Some(5),
                status: Some(JobStatus::Completed),
                error_message: Some(String::new()),
                stage5_outputs: Some(Stage5Outputs {
                    package_path: Some(package_path.to_string()),
                    pptx_path: None,
                    html_path: None,
                    script_path: None,
                    quiz_path: None,
                }),
                ..JobPatch::default()
            },
        )?;
        self.last_package = Some(bytes.clone());
        Ok((updated, bytes))
    }

    pub fn delete_training_job(&mut self, id: &str) -> Result<(), TrainingError> {
        if self.loading {
            return Ok(());
        }
        self.db.delete_job(id)?;
        if self.current.as_ref().is_some_and(|job| job.id == id) {
            self.current = None;
        }
        Ok(())
    }

    pub fn load_job(&mut self, id: &str) -> Result<(), TrainingError> {
        if self.loading {
            return Ok(());
        }
        self.loading = true;
        self.error = None;
        let loaded = (|| {
            let id = parse_job_id(id)?;
            self.db
                .job(&id)?
                .ok_or_else(|| TrainingError::new(ErrorCode::FileNotFound, "此培训任务已不存在。"))
        })();
        self.loading = false;
        match loaded {
            Ok(job) => {
                self.prefill = None;
                self.active_chapter = None;
                self.current = Some(job);
                Ok(())
            }
            Err(error) => {
                self.error = Some(error.message.clone());
                Err(error)
            }
        }
    }

    pub fn recover_training_jobs(&mut self) -> Result<(), TrainingError> {
        self.db.recover_running(now_ms())?;
        if let Some(current) = &self.current {
            self.current = self.db.job(&current.id)?;
        }
        Ok(())
    }

    pub fn start_training<M: TrainingModel>(
        &mut self,
        model: &mut M,
        input: crate::types::TrainingJobInput,
    ) -> Result<(), TrainingError> {
        if self.loading {
            return Ok(());
        }
        self.loading = true;
        self.error = None;
        let source = self.prefill.clone();
        let created = self.create_training_job(input, None, source);
        let result = created.and_then(|job| {
            self.prefill = None;
            self.execute_stage(model, &job.id, 1, None)
        });
        self.loading = false;
        if let Err(error) = result {
            self.error = Some(error.message.clone());
            return Err(error);
        }
        Ok(())
    }

    pub fn run_stage<M: TrainingModel>(
        &mut self,
        model: &mut M,
        job_id: &str,
        stage: u32,
        scope: Option<&RegulationScopeInput>,
    ) -> Result<bool, TrainingError> {
        if !can_run_stage(self.loading, self.current_job(), job_id, stage) {
            return Ok(false);
        }
        self.loading = true;
        self.error = None;
        let result = self.execute_stage(model, job_id, stage, scope);
        self.loading = false;
        result.map(|()| true)
    }

    pub fn update_stage3_output(
        &mut self,
        job_id: &str,
        outline: Stage3Output,
    ) -> Result<bool, TrainingError> {
        if self.loading {
            return Ok(false);
        }
        self.loading = true;
        self.error = None;
        let result = self.apply_stage3(job_id, outline);
        self.loading = false;
        if let Err(error) = &result {
            self.error = Some(error.message.clone());
        }
        result
    }

    fn apply_stage3(&mut self, job_id: &str, outline: Stage3Output) -> Result<bool, TrainingError> {
        let Some(job) = self.current_job().cloned() else {
            return Ok(false);
        };
        if job.id != job_id || job.stage3_output.is_none() {
            return Ok(false);
        }
        validate_outline(&outline, job.input.duration)?;
        self.update_training_job(
            job_id,
            JobPatch {
                expected_outline_revision: Some(job.outline_revision),
                stage3_output: Some(outline),
                ..JobPatch::default()
            },
        )?;
        self.active_chapter = None;
        Ok(true)
    }

    fn execute_stage<M: TrainingModel>(
        &mut self,
        model: &mut M,
        job_id: &str,
        stage: u32,
        scope: Option<&RegulationScopeInput>,
    ) -> Result<(), TrainingError> {
        let original = self.stored(&parse_job_id(job_id)?)?;
        let job = self.update_training_job(
            &original.id,
            JobPatch {
                expected_outline_revision: Some(original.outline_revision),
                stage: Some(stage),
                status: Some(JobStatus::Running),
                error_message: Some(String::new()),
                ..JobPatch::default()
            },
        )?;
        self.active_chapter = None;
        match self.dispatch(model, stage, job, scope) {
            Ok(()) => Ok(()),
            Err(error) => self.record_stage_failure(job_id, stage, error),
        }
    }

    fn record_stage_failure(
        &mut self,
        job_id: &str,
        stage: u32,
        error: TrainingError,
    ) -> Result<(), TrainingError> {
        let Ok(id) = parse_job_id(job_id) else {
            return Err(error);
        };
        let Ok(job) = self.stored(&id) else {
            return Err(error);
        };
        let canceled = error.code == ErrorCode::UserCanceled;
        let patch = JobPatch {
            expected_outline_revision: Some(job.outline_revision),
            stage: Some(stage),
            status: Some(if canceled {
                JobStatus::Paused
            } else {
                JobStatus::Failed
            }),
            error_message: Some(if canceled {
                String::new()
            } else {
                error.message.clone()
            }),
            ..JobPatch::default()
        };
        match self.update_training_job(&id, patch) {
            Ok(_) => {
                if let Some(active) = self.active_chapter.as_mut() {
                    active.status = ChapterActivity::Failed;
                }
                Ok(())
            }
            Err(_) => Err(error),
        }
    }

    fn dispatch<M: TrainingModel>(
        &mut self,
        model: &mut M,
        stage: u32,
        job: TrainingJob,
        scope: Option<&RegulationScopeInput>,
    ) -> Result<(), TrainingError> {
        match stage {
            1 => {
                let text = model.complete(&build_stage1_prompt(&job))?;
                let output = validate_stage1(&parse_training_output(&text)?)?;
                self.update_training_job(
                    &job.id,
                    JobPatch {
                        expected_outline_revision: Some(job.outline_revision),
                        stage1_output: Some(output),
                        status: Some(JobStatus::Paused),
                        ..JobPatch::default()
                    },
                )?;
                Ok(())
            }
            2 => {
                let output = collect_training_sources(&self.db, &job, scope)?;
                self.update_training_job(
                    &job.id,
                    JobPatch {
                        expected_outline_revision: Some(job.outline_revision),
                        stage2_output: Some(output),
                        status: Some(JobStatus::Paused),
                        ..JobPatch::default()
                    },
                )?;
                Ok(())
            }
            3 => {
                let stage1 = job.stage1_output.clone().ok_or_else(|| {
                    TrainingError::invalid("模型返回的学习目标、知识点或检索关键词不完整。")
                })?;
                let stage2 = job
                    .stage2_output
                    .clone()
                    .ok_or_else(|| TrainingError::invalid("未找到相关的本地法规条款。"))?;
                let text = model.complete(&build_stage3_prompt(&job, &stage1, &stage2))?;
                let output = stage3_from_json(&parse_training_output(&text)?)?;
                validate_outline(&output, job.input.duration)?;
                self.update_training_job(
                    &job.id,
                    JobPatch {
                        expected_outline_revision: Some(job.outline_revision),
                        stage3_output: Some(output),
                        status: Some(JobStatus::Paused),
                        ..JobPatch::default()
                    },
                )?;
                Ok(())
            }
            4 => {
                let chapters = job
                    .stage3_output
                    .clone()
                    .ok_or_else(|| TrainingError::invalid("培训章节不在当前大纲中"))?
                    .outline
                    .chapters;
                let stage2 = job
                    .stage2_output
                    .clone()
                    .ok_or_else(|| TrainingError::invalid("未找到相关的本地法规条款。"))?;
                let mut job = job;
                for (index, chapter) in chapters.iter().enumerate() {
                    let index = index as u32;
                    if job
                        .chapter_checkpoints
                        .as_ref()
                        .is_some_and(|map| map.contains_key(&index))
                    {
                        continue;
                    }
                    self.active_chapter = Some(ActiveChapter {
                        index,
                        status: ChapterActivity::Generating,
                    });
                    let text = model.complete(&build_stage4_prompt(&job, &stage2, chapter))?;
                    let value = parse_training_output(&text)?;
                    job =
                        self.save_training_chapter(&job.id, index, job.outline_revision, &value)?;
                }
                self.active_chapter = None;
                if job.stage4_output.is_none() {
                    return Err(TrainingError::invalid("章节尚未完整保存，请重试。"));
                }
                Ok(())
            }
            5 => {
                let stage3 = job
                    .stage3_output
                    .clone()
                    .ok_or_else(|| TrainingError::invalid("请先完成全部培训章节"))?;
                let stage4 = job
                    .stage4_output
                    .clone()
                    .ok_or_else(|| TrainingError::invalid("请先完成全部培训章节"))?;
                let text = model.complete(&build_stage5_quiz_prompt(&job, &stage3, &stage4))?;
                let quiz = parse_training_output(&text)?;
                let path = self
                    .export_path
                    .clone()
                    .unwrap_or_else(|| "培训包.zip".into());
                self.export_training_package(&job.id, job.outline_revision, &quiz, &path)?;
                Ok(())
            }
            _ => Err(TrainingError::invalid("培训任务更新内容无效")),
        }
    }

    fn stored(&self, id: &str) -> Result<TrainingJob, TrainingError> {
        self.db
            .job(id)?
            .ok_or_else(|| TrainingError::new(ErrorCode::FileNotFound, "培训任务不存在"))
    }

    fn replace(&mut self, job: TrainingJob) -> Result<(), TrainingError> {
        self.db.update_job(&job)?;
        if self
            .current
            .as_ref()
            .is_some_and(|current| current.id == job.id)
        {
            self.current = Some(job);
        }
        Ok(())
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}
