//! 安全培训的应用状态。作业写入企业库的 `st_training_jobs`，不改 `schema_version`。
//! 阶段 1、大纲和题库优先走已配置模型。粘贴 JSON 仍走同一套校验。

use std::fs;
use std::path::PathBuf;

use serde_json::Value;
use vault_session::AppError;
use vault_training::{
    build_stage1_prompt, build_stage3_prompt, build_stage4_prompt, build_stage5_quiz_prompt,
    chapter_from_json, next_training_stage, parse_training_output, stage3_from_json, validate_outline,
    validate_quiz, validate_stage1, JobPatch, JobStatus, RegulationScopeEntry, RegulationScopeInput,
    Stage3Output, TrainingAudience, TrainingError, TrainingJob, TrainingJobInput, TrainingService,
    TrainingSource,
};

use crate::model::{ShellModel, WorkspaceModule};

pub(crate) struct TrainingDesk {
    service: Option<TrainingService>,
    loaded_for: Option<String>,
    loaded_path: Option<PathBuf>,
    pub jobs: Vec<TrainingJob>,
    pub current: Option<TrainingJob>,
    pub topic: String,
    pub audience: String,
    pub duration: String,
    pub industry: String,
    pub emphasis: String,
    pub audience_count: String,
    pub source: Option<TrainingSource>,
    pub source_line: String,
    pub stage1_json: String,
    pub stage3_json: String,
    pub chapter_index: String,
    pub chapter_json: String,
    pub held_revision: String,
    pub quiz_json: String,
    pub export_path: String,
    pub outline_title: String,
    pub scope_open: bool,
    pub as_of: String,
    pub scope_revision: String,
    pub scope_reason: String,
    pub scope_files: Vec<RegulationScopeEntry>,
    pub selected_file_ids: Vec<String>,
    pub error: Option<String>,
    pub notice: Option<String>,
    pub painted: Vec<String>,
}

impl Default for TrainingDesk {
    fn default() -> Self {
        Self {
            service: None,
            loaded_for: None,
            loaded_path: None,
            jobs: Vec::new(),
            current: None,
            topic: String::new(),
            audience: "operator".into(),
            duration: "60".into(),
            industry: String::new(),
            emphasis: String::new(),
            audience_count: String::new(),
            source: None,
            source_line: String::new(),
            stage1_json: String::new(),
            stage3_json: String::new(),
            chapter_index: "0".into(),
            chapter_json: String::new(),
            held_revision: String::new(),
            quiz_json: String::new(),
            export_path: String::new(),
            outline_title: String::new(),
            scope_open: false,
            as_of: String::new(),
            scope_revision: String::new(),
            scope_reason: String::new(),
            scope_files: Vec::new(),
            selected_file_ids: Vec::new(),
            error: None,
            notice: None,
            painted: Vec::new(),
        }
    }
}

impl ShellModel {
    pub fn open_training_module(&mut self) {
        self.module = WorkspaceModule::Training;
        self.error = None;
        self.training.error = None;
    }

    pub fn training_open(&self) -> bool {
        self.module == WorkspaceModule::Training
    }

    pub fn ensure_training_loaded(&mut self) {
        let id = self.active_company().map(|company| company.id);
        let path = self.runtime.db_data_path();
        if self.training.service.is_some()
            && self.training.loaded_for == id
            && self.training.loaded_path == path
        {
            return;
        }
        if let Err(error) = self.reload_training() {
            self.training.error = Some(error.message);
        }
    }

    pub fn training_error(&self) -> Option<&str> {
        self.training.error.as_deref()
    }

    pub fn training_notice(&self) -> Option<&str> {
        self.training.notice.as_deref()
    }

    pub fn painted_training_lines(&self) -> &[String] {
        &self.training.painted
    }

    pub fn training_schema_version(&mut self) -> Result<String, AppError> {
        self.reload_training()?;
        self.training_service()?
            .schema_version()
            .map_err(lift)?
            .ok_or_else(|| AppError::message("读不到 schema_version"))
    }

    pub fn start_new_training_draft(&mut self) {
        self.training.current = None;
        self.training.source = None;
        self.training.source_line.clear();
        self.training.topic.clear();
        self.training.notice = None;
        self.training.error = None;
        if let Some(service) = self.training.service.as_mut() {
            service.set_prefill(None);
        }
    }

    pub fn launch_training_from_risk(&mut self, risk_id: i64) -> Result<(), AppError> {
        self.ensure_risk_loaded();
        let title = self
            .risk
            .risks
            .iter()
            .find(|item| item.id == risk_id)
            .map(|item| item.hazard_source.clone())
            .unwrap_or_else(|| format!("风险条目 {risk_id}"));
        self.open_training_module();
        self.reload_training()?;
        self.training.topic = format!("{title}安全培训");
        self.training.source = Some(TrainingSource::Risk { id: risk_id });
        self.training.source_line = format!("从风险条目发起 · {title}");
        self.training.current = None;
        if let Some(service) = self.training.service.as_mut() {
            service.set_prefill(Some(TrainingSource::Risk { id: risk_id }));
        }
        Ok(())
    }

    pub fn launch_training_from_order(&mut self, order_id: &str) -> Result<(), AppError> {
        self.ensure_risk_loaded();
        let title = self
            .risk
            .orders
            .iter()
            .find(|item| item.id == order_id)
            .map(|item| item.title.clone())
            .unwrap_or_else(|| "整改工单".into());
        self.open_training_module();
        self.reload_training()?;
        self.training.topic = format!("{title}安全培训");
        self.training.source = Some(TrainingSource::Remediation {
            id: order_id.to_string(),
        });
        self.training.source_line = format!("从整改工单发起 · {title}");
        self.training.current = None;
        if let Some(service) = self.training.service.as_mut() {
            service.set_prefill(Some(TrainingSource::Remediation {
                id: order_id.to_string(),
            }));
        }
        Ok(())
    }

    pub fn create_training_from_form(&mut self) -> Result<String, AppError> {
        self.reload_training()?;
        let input = self.training_input()?;
        let source = self.training.source.clone();
        let job = self
            .training_service_mut()?
            .create_training_job(input, None, source)
            .map_err(|error| self.note_training(lift(error)))?;
        self.training.source = None;
        self.sync_training_job(job.clone());
        self.ok_training("已创建培训任务");
        Ok(job.id)
    }

    pub fn select_training_job(&mut self, id: &str) -> Result<(), AppError> {
        self.reload_training()?;
        self.training_service_mut()?
            .load_job(id)
            .map_err(|error| self.note_training(lift(error)))?;
        let job = self
            .training_service()?
            .current_job()
            .cloned()
            .ok_or_else(|| self.note_training(AppError::message("此培训任务已不存在。")))?;
        self.sync_training_job(job);
        Ok(())
    }

    pub fn delete_training_job(&mut self, id: &str) -> Result<(), AppError> {
        self.reload_training()?;
        self.training_service_mut()?
            .delete_training_job(id)
            .map_err(|error| self.note_training(lift(error)))?;
        if self
            .training
            .current
            .as_ref()
            .is_some_and(|job| job.id == id)
        {
            self.training.current = None;
        }
        self.refresh_training_jobs()?;
        self.ok_training("已删除培训任务");
        Ok(())
    }

    pub fn generate_training_stage1_from_model(&mut self) -> Result<(), AppError> {
        self.reload_training()?;
        let job = self.current_training_job()?;
        let prompt = build_stage1_prompt(&job);
        let text = self
            .complete_configured_model(&prompt)
            .map_err(|error| self.note_training(error))?;
        self.training.stage1_json = text;
        self.apply_training_stage1_json()
    }

    pub fn generate_training_stage3_from_model(&mut self) -> Result<(), AppError> {
        self.reload_training()?;
        let job = self.current_training_job()?;
        let stage1 = job
            .stage1_output
            .clone()
            .ok_or_else(|| self.note_training(AppError::message("请先完成需求解析")))?;
        let stage2 = job
            .stage2_output
            .clone()
            .ok_or_else(|| self.note_training(AppError::message("请先收集本地法规依据")))?;
        let prompt = build_stage3_prompt(&job, &stage1, &stage2);
        let text = self
            .complete_configured_model(&prompt)
            .map_err(|error| self.note_training(error))?;
        self.training.stage3_json = text;
        self.apply_training_stage3_json()
    }

    pub fn generate_training_chapters_from_model(&mut self) -> Result<(), AppError> {
        self.reload_training()?;
        let job = self.current_training_job()?;
        let outline = job
            .stage3_output
            .clone()
            .ok_or_else(|| self.note_training(AppError::message("请先完成培训大纲")))?;
        let stage2 = job
            .stage2_output
            .clone()
            .ok_or_else(|| self.note_training(AppError::message("请先收集本地法规依据")))?;
        for (index, chapter) in outline.outline.chapters.iter().enumerate() {
            let prompt = build_stage4_prompt(&job, &stage2, chapter);
            let text = self
                .complete_configured_model(&prompt)
                .map_err(|error| self.note_training(error))?;
            self.training.chapter_index = index.to_string();
            self.training.chapter_json = text;
            self.training.held_revision = job.outline_revision.to_string();
            self.save_training_chapter_from_form()?;
        }
        self.ok_training("已用模型生成培训章节");
        Ok(())
    }

    pub fn generate_training_quiz_from_model(&mut self) -> Result<(), AppError> {
        self.reload_training()?;
        let job = self.current_training_job()?;
        let stage3 = job
            .stage3_output
            .clone()
            .ok_or_else(|| self.note_training(AppError::message("请先完成全部培训章节")))?;
        let stage4 = job
            .stage4_output
            .clone()
            .ok_or_else(|| self.note_training(AppError::message("请先完成全部培训章节")))?;
        let prompt = build_stage5_quiz_prompt(&job, &stage3, &stage4);
        let text = self
            .complete_configured_model(&prompt)
            .map_err(|error| self.note_training(error))?;
        let value = parse_training_output(&text).map_err(|error| self.note_training(lift(error)))?;
        validate_quiz(&value).map_err(|error| self.note_training(lift(error)))?;
        self.training.quiz_json = text;
        self.ok_training("已用模型生成题库");
        Ok(())
    }

    pub fn apply_training_stage1_json(&mut self) -> Result<(), AppError> {
        self.reload_training()?;
        let job = self.current_training_job()?;
        let value = parse_training_output(&self.training.stage1_json)
            .map_err(|error| self.note_training(lift(error)))?;
        let output =
            validate_stage1(&value).map_err(|error| self.note_training(lift(error)))?;
        let updated = self
            .training_service_mut()?
            .update_training_job(
                &job.id,
                JobPatch {
                    expected_outline_revision: Some(job.outline_revision),
                    stage: Some(1),
                    status: Some(JobStatus::Paused),
                    stage1_output: Some(output),
                    error_message: Some(String::new()),
                    ..JobPatch::default()
                },
            )
            .map_err(|error| self.note_training(lift(error)))?;
        self.sync_training_job(updated);
        self.ok_training("已保存需求解析");
        Ok(())
    }

    pub fn open_training_scope(&mut self) -> Result<(), AppError> {
        self.reload_training()?;
        if self.training.as_of.trim().is_empty() {
            self.training.as_of = "2025-12-31".into();
        }
        let as_of = self.training.as_of.trim().to_string();
        let preview = self
            .training_service()?
            .preview_regulation_scope(&as_of)
            .map_err(|error| self.note_training(lift(error)))?;
        self.training.scope_revision = preview.revision;
        self.training.scope_files = preview.entries;
        if self.training.selected_file_ids.is_empty() {
            self.training.selected_file_ids = self
                .training
                .scope_files
                .iter()
                .filter(|file| file.disposition == "recommended")
                .map(|file| file.file_id.clone())
                .collect();
        }
        self.training.scope_open = true;
        Ok(())
    }

    pub fn refresh_training_scope(&mut self) -> Result<(), AppError> {
        self.training.selected_file_ids.clear();
        self.open_training_scope()
    }

    pub fn toggle_training_scope_file(&mut self, file_id: &str) {
        if let Some(index) = self
            .training
            .selected_file_ids
            .iter()
            .position(|id| id == file_id)
        {
            self.training.selected_file_ids.remove(index);
        } else {
            self.training.selected_file_ids.push(file_id.to_string());
        }
    }

    pub fn collect_training_sources_from_scope(&mut self) -> Result<(), AppError> {
        self.reload_training()?;
        let job = self.current_training_job()?;
        let reason = empty_to_none(&self.training.scope_reason);
        let scope = RegulationScopeInput {
            as_of: self.training.as_of.trim().to_string(),
            file_ids: self.training.selected_file_ids.clone(),
            revision: self.training.scope_revision.clone(),
            reason,
        };
        let output = self
            .training_service()?
            .collect_training_sources(&job.id, Some(&scope))
            .map_err(|error| self.note_training(lift(error)))?;
        let updated = self
            .training_service_mut()?
            .update_training_job(
                &job.id,
                JobPatch {
                    expected_outline_revision: Some(job.outline_revision),
                    stage: Some(2),
                    status: Some(JobStatus::Paused),
                    stage2_output: Some(output),
                    error_message: Some(String::new()),
                    ..JobPatch::default()
                },
            )
            .map_err(|error| self.note_training(lift(error)))?;
        self.training.scope_open = false;
        self.sync_training_job(updated);
        self.ok_training("已收集本地法规依据");
        Ok(())
    }

    pub fn apply_training_stage3_json(&mut self) -> Result<(), AppError> {
        self.reload_training()?;
        let job = self.current_training_job()?;
        let value = parse_training_output(&self.training.stage3_json)
            .map_err(|error| self.note_training(lift(error)))?;
        let outline =
            stage3_from_json(&value).map_err(|error| self.note_training(lift(error)))?;
        validate_outline(&outline, job.input.duration)
            .map_err(|error| self.note_training(lift(error)))?;
        let updated = self
            .training_service_mut()?
            .update_training_job(
                &job.id,
                JobPatch {
                    expected_outline_revision: Some(job.outline_revision),
                    stage: Some(3),
                    status: Some(JobStatus::Paused),
                    stage3_output: Some(outline),
                    error_message: Some(String::new()),
                    ..JobPatch::default()
                },
            )
            .map_err(|error| self.note_training(lift(error)))?;
        self.sync_training_job(updated);
        self.ok_training("已保存培训大纲");
        Ok(())
    }

    pub fn save_training_outline_title(&mut self) -> Result<(), AppError> {
        self.reload_training()?;
        let job = self.current_training_job()?;
        let mut outline = job
            .stage3_output
            .clone()
            .ok_or_else(|| self.note_training(AppError::message("请先完成培训大纲")))?;
        let title = self.training.outline_title.trim();
        if title.is_empty() {
            return Err(self.note_training(AppError::message("请填写章节标题")));
        }
        let Some(chapter) = outline.outline.chapters.get_mut(0) else {
            return Err(self.note_training(AppError::message("培训大纲需包含章节标题、时长、学习目标、要点和互动设计。")));
        };
        chapter.title = title.to_string();
        self.save_training_outline(outline, job.outline_revision)
    }

    pub fn save_training_outline(
        &mut self,
        outline: Stage3Output,
        expected_revision: u64,
    ) -> Result<(), AppError> {
        self.reload_training()?;
        let job = self.current_training_job()?;
        validate_outline(&outline, job.input.duration)
            .map_err(|error| self.note_training(lift(error)))?;
        let updated = self
            .training_service_mut()?
            .update_training_job(
                &job.id,
                JobPatch {
                    expected_outline_revision: Some(expected_revision),
                    stage: Some(3),
                    status: Some(JobStatus::Paused),
                    stage3_output: Some(outline),
                    ..JobPatch::default()
                },
            )
            .map_err(|error| self.note_training(lift(error)))?;
        self.sync_training_job(updated);
        self.ok_training("培训大纲已保存");
        Ok(())
    }

    pub fn save_training_chapter_from_form(&mut self) -> Result<(), AppError> {
        self.reload_training()?;
        let job = self.current_training_job()?;
        let index = self
            .training
            .chapter_index
            .trim()
            .parse::<u32>()
            .map_err(|_| self.note_training(AppError::message("培训章节参数或生成内容无效")))?;
        let revision = if self.training.held_revision.trim().is_empty() {
            job.outline_revision
        } else {
            self.training
                .held_revision
                .trim()
                .parse::<u64>()
                .map_err(|_| {
                    self.note_training(AppError::message("培训大纲已变更，请刷新任务后重试"))
                })?
        };
        let value: Value = parse_training_output(&self.training.chapter_json)
            .map_err(|error| self.note_training(lift(error)))?;
        chapter_from_json(&value).map_err(|error| self.note_training(lift(error)))?;
        let updated = self
            .training_service_mut()?
            .save_training_chapter(&job.id, index, revision, &value)
            .map_err(|error| self.note_training(lift(error)))?;
        self.sync_training_job(updated);
        self.ok_training("已保存培训章节");
        Ok(())
    }

    pub fn export_training_package_from_form(&mut self) -> Result<PathBuf, AppError> {
        self.reload_training()?;
        let job = self.current_training_job()?;
        let quiz = parse_training_output(&self.training.quiz_json)
            .map_err(|error| self.note_training(lift(error)))?;
        validate_quiz(&quiz).map_err(|error| self.note_training(lift(error)))?;
        let path = self.training_export_path();
        let revision = if self.training.held_revision.trim().is_empty() {
            job.outline_revision
        } else {
            self.training
                .held_revision
                .trim()
                .parse::<u64>()
                .unwrap_or(job.outline_revision)
        };
        let (updated, bytes) = self
            .training_service_mut()?
            .export_training_package(
                &job.id,
                revision,
                &quiz,
                &path.to_string_lossy(),
            )
            .map_err(|error| self.note_training(lift(error)))?;
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).ok();
        }
        fs::write(&path, &bytes).map_err(|_| {
            self.note_training(AppError::message("无法写入培训包"))
        })?;
        if !zip_contains_pptx(&bytes) {
            return Err(self.note_training(AppError::message("导出的压缩包缺少课件 PPTX")));
        }
        self.sync_training_job(updated);
        self.ok_training(format!("已导出：{}", path.display()));
        Ok(path)
    }

    pub fn training_next_stage(&self) -> Option<u32> {
        self.training.current.as_ref().map(next_training_stage)
    }

    fn reload_training(&mut self) -> Result<(), AppError> {
        let company = self
            .active_company()
            .ok_or_else(|| self.note_training(db_not_ready()))?;
        let path = self
            .runtime
            .db_data_path()
            .ok_or_else(|| self.note_training(db_not_ready()))?;
        let switched = self.training.loaded_for.as_deref() != Some(company.id.as_str())
            || self.training.loaded_path.as_deref() != Some(path.as_path());
        if switched || self.training.service.is_none() {
            let db_file = path.join("compliance-vault.db");
            let mut service = TrainingService::open(&db_file).map_err(lift)?;
            service.set_company_id(Some(company.id.clone()));
            service.recover_training_jobs().map_err(lift)?;
            self.training.service = Some(service);
            self.training.loaded_for = Some(company.id.clone());
            self.training.loaded_path = Some(path);
            self.training.current = None;
        }
        self.refresh_training_jobs()
    }

    fn refresh_training_jobs(&mut self) -> Result<(), AppError> {
        let jobs = self
            .training_service()?
            .training_jobs()
            .map_err(|error| self.note_training(lift(error)))?;
        if let Some(current) = self.training.current.clone() {
            self.training.current = jobs.iter().find(|job| job.id == current.id).cloned();
        }
        self.training.jobs = jobs;
        Ok(())
    }

    fn sync_training_job(&mut self, job: TrainingJob) {
        self.training.held_revision = job.outline_revision.to_string();
        if let Some(outline) = &job.stage3_output {
            if let Some(chapter) = outline.outline.chapters.first() {
                self.training.outline_title = chapter.title.clone();
            }
        }
        self.training.current = Some(job.clone());
        if let Some(existing) = self.training.jobs.iter_mut().find(|item| item.id == job.id) {
            *existing = job;
        } else {
            self.training.jobs.insert(0, job);
        }
        let _ = self.refresh_training_jobs();
    }

    fn training_input(&mut self) -> Result<TrainingJobInput, AppError> {
        let audience = TrainingAudience::parse(self.training.audience.trim()).ok_or_else(|| {
            self.note_training(AppError::message(
                "请填写有效的培训主题、受众、时长和人数",
            ))
        })?;
        let duration = self.training.duration.trim().parse::<u32>().map_err(|_| {
            self.note_training(AppError::message(
                "请填写有效的培训主题、受众、时长和人数",
            ))
        })?;
        let audience_count = empty_to_none(&self.training.audience_count)
            .map(|text| {
                text.parse::<u32>().map_err(|_| {
                    AppError::message("请填写有效的培训主题、受众、时长和人数")
                })
            })
            .transpose()
            .map_err(|error| self.note_training(error))?;
        Ok(TrainingJobInput {
            topic: self.training.topic.clone(),
            audience,
            duration,
            industry: empty_to_none(&self.training.industry),
            emphasis: empty_to_none(&self.training.emphasis),
            audience_count,
        })
    }

    fn current_training_job(&mut self) -> Result<TrainingJob, AppError> {
        self.training
            .current
            .clone()
            .ok_or_else(|| self.note_training(AppError::message("请先选择或创建培训任务")))
    }

    fn training_service(&mut self) -> Result<&TrainingService, AppError> {
        if self.training.service.is_none() {
            return Err(self.note_training(db_not_ready()));
        }
        Ok(self.training.service.as_ref().unwrap())
    }

    fn training_service_mut(&mut self) -> Result<&mut TrainingService, AppError> {
        if self.training.service.is_none() {
            return Err(self.note_training(db_not_ready()));
        }
        Ok(self.training.service.as_mut().unwrap())
    }

    fn training_export_path(&self) -> PathBuf {
        let typed = self.training.export_path.trim();
        if !typed.is_empty() {
            return PathBuf::from(typed);
        }
        if let Some(path) = self.training.loaded_path.as_ref() {
            return path.join("培训包.zip");
        }
        std::env::temp_dir().join("培训包.zip")
    }

    fn note_training(&mut self, error: AppError) -> AppError {
        self.training.error = Some(error.message.clone());
        self.training.notice = None;
        error
    }

    fn ok_training(&mut self, notice: impl Into<String>) {
        self.training.notice = Some(notice.into());
        self.training.error = None;
    }
}

pub(crate) fn status_label(status: JobStatus) -> &'static str {
    match status {
        JobStatus::Pending => "待执行",
        JobStatus::Running => "执行中",
        JobStatus::Paused => "待确认",
        JobStatus::Completed => "已完成",
        JobStatus::Failed => "失败",
    }
}

pub(crate) fn audience_label(value: &str) -> &'static str {
    TrainingAudience::parse(value)
        .map(TrainingAudience::label)
        .unwrap_or("操作工")
}

pub(crate) fn stage_name(stage: u32) -> &'static str {
    match stage {
        1 => "需求解析",
        2 => "本地资料",
        3 => "大纲生成",
        4 => "内容生成",
        _ => "导出输出",
    }
}

fn zip_contains_pptx(bytes: &[u8]) -> bool {
    bytes.windows("课件.pptx".len()).any(|window| window == "课件.pptx".as_bytes())
}

fn lift(error: TrainingError) -> AppError {
    AppError::with_code(error.code.as_str(), error.message)
}

fn db_not_ready() -> AppError {
    AppError::with_code("DB_NOT_READY", "数据库路径未设置，请先调用 setDBPath()")
}

fn empty_to_none(value: &str) -> Option<String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}
