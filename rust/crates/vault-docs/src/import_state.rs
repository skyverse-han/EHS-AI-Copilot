//! 文档导入作业状态机。状态、尝试次数和检查点规则与 `documentService.ts` 一致。
//! 不写入法规分类，也不实现证据附件；那些属于别的 crate。

use sha2::{Digest, Sha256};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use uuid::Uuid;

use crate::import_parse::{DocumentDraft, DraftClause, SourceAnchor, DOCUMENT_ORIGINAL_MAX_BYTES};

const UUID_PATTERN: &str =
    r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DocumentError {
    pub code: String,
    pub message: String,
}

impl std::fmt::Display for DocumentError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.message)
    }
}

fn fail(code: &str, message: impl Into<String>) -> DocumentError {
    DocumentError {
        code: code.to_string(),
        message: message.into(),
    }
}

fn invalid(message: impl Into<String>) -> DocumentError {
    fail("INVALID_PARAMS", message)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FileType {
    Pdf,
    Docx,
    Png,
}

impl FileType {
    fn extension(self) -> &'static str {
        match self {
            Self::Pdf => ".pdf",
            Self::Docx => ".docx",
            Self::Png => ".png",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ImportStatus {
    Pending,
    Parsing,
    NeedsReview,
    Committing,
    Completed,
    Failed,
    Cancelled,
    Interrupted,
}

impl ImportStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Pending => "pending",
            Self::Parsing => "parsing",
            Self::NeedsReview => "needs_review",
            Self::Committing => "committing",
            Self::Completed => "completed",
            Self::Failed => "failed",
            Self::Cancelled => "cancelled",
            Self::Interrupted => "interrupted",
        }
    }

    fn is_active(self) -> bool {
        matches!(self, Self::Pending | Self::Parsing)
    }

    fn is_retriable(self) -> bool {
        matches!(self, Self::Failed | Self::Cancelled | Self::Interrupted)
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct ImportCheckpoint {
    pub stage: String,
    pub value: serde_json::Value,
    pub completed: bool,
    pub attempt: u32,
    pub updated_at: u64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ImportJob {
    pub id: String,
    pub company_id: String,
    pub file_name: String,
    pub file_type: FileType,
    pub source_hash: String,
    pub status: ImportStatus,
    pub progress: f64,
    pub stage: Option<String>,
    pub attempt: u32,
    pub checkpoints: Option<Vec<ImportCheckpoint>>,
    pub draft: Option<DocumentDraft>,
    pub regulation_file_id: Option<String>,
    pub error: Option<String>,
    pub created_at: u64,
    pub updated_at: u64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RegulationFile {
    pub id: String,
    pub file_name: String,
    pub file_type: FileType,
    pub regulation_name: String,
    pub source_url: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StoredArticle {
    pub id: String,
    pub regulation_file_id: String,
    pub article_number: String,
    pub title: Option<String>,
    pub content: String,
    pub content_hash: String,
    pub source_anchor: Option<SourceAnchor>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct CommitOutcome {
    pub job: ImportJob,
    pub file: RegulationFile,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OriginalBytes {
    pub job_id: String,
    pub file_name: String,
    pub file_type: FileType,
    pub source_hash: String,
    pub bytes: Vec<u8>,
}

#[derive(Clone)]
struct JobRow {
    id: String,
    company_id: String,
    file_name: String,
    file_type: FileType,
    source_hash: String,
    storage_name: String,
    status: ImportStatus,
    progress: f64,
    stage: Option<String>,
    attempt: u32,
    error: Option<String>,
    regulation_file_id: Option<String>,
    created_at: u64,
    updated_at: u64,
}

#[derive(Clone)]
struct CheckpointRow {
    job_id: String,
    company_id: String,
    stage: String,
    value_json: String,
    byte_size: usize,
    completed: bool,
    attempt: u32,
    updated_at: u64,
}

#[derive(Clone)]
struct DraftRow {
    job_id: String,
    company_id: String,
    draft: DocumentDraft,
    updated_at: u64,
}

#[derive(Clone)]
struct FileRow {
    id: String,
    file_name: String,
    file_type: FileType,
    regulation_name: String,
    source_url: Option<String>,
    articles: Vec<StoredArticle>,
}

pub struct DocumentStore {
    root: PathBuf,
    companies: Vec<String>,
    jobs: Vec<JobRow>,
    checkpoints: Vec<CheckpointRow>,
    drafts: Vec<DraftRow>,
    files: Vec<FileRow>,
    commit_fault: Option<String>,
}

impl DocumentStore {
    pub fn open(root: impl AsRef<Path>) -> Result<Self, DocumentError> {
        let root = root.as_ref();
        fs::create_dir_all(root).map_err(|_| fail("DB_NOT_READY", "企业数据库尚未就绪"))?;
        let root = root
            .canonicalize()
            .map_err(|_| fail("DB_NOT_READY", "企业数据库尚未就绪"))?;
        Ok(Self {
            root,
            companies: Vec::new(),
            jobs: Vec::new(),
            checkpoints: Vec::new(),
            drafts: Vec::new(),
            files: Vec::new(),
            commit_fault: None,
        })
    }

    pub fn data_dir(&self) -> &Path {
        &self.root
    }

    pub fn register_company(&mut self, id: &str) {
        if !self.companies.iter().any(|company| company == id) {
            self.companies.push(id.to_string());
        }
    }

    pub fn regulation_count(&self) -> usize {
        self.files.len()
    }

    pub fn article_count(&self) -> usize {
        self.files.iter().map(|file| file.articles.len()).sum()
    }

    pub fn articles(&self) -> Vec<StoredArticle> {
        self.files
            .iter()
            .flat_map(|file| file.articles.clone())
            .collect()
    }

    pub fn checkpoint_count(&self) -> usize {
        self.checkpoints.len()
    }

    pub fn begin(
        &mut self,
        company_id: &str,
        file_name: &str,
        bytes: &[u8],
    ) -> Result<ImportJob, DocumentError> {
        let company_id = self.assert_company(company_id)?;
        let original = validate_original(file_name, bytes)?;
        if let Some(existing) = self
            .jobs
            .iter()
            .find(|job| job.company_id == company_id && job.source_hash == original.source_hash)
            .map(|job| job.id.clone())
        {
            self.reopen_orphan(&company_id, &existing);
            return self.map_job(&company_id, &existing, true);
        }
        let id = Uuid::new_v4().to_string();
        let storage_name = format!("{id}{}", original.file_type.extension());
        let path = self.asset_path("originals", &storage_name)?;
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)
                .map_err(|error| fail("DATABASE_ERROR", error.to_string()))?;
        }
        let mut wrote = false;
        let write_result = (|| {
            let mut file = fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&path)
                .map_err(|error| fail("DATABASE_ERROR", error.to_string()))?;
            file.write_all(bytes)
                .map_err(|error| fail("DATABASE_ERROR", error.to_string()))?;
            wrote = true;
            let now = now_ms();
            self.jobs.push(JobRow {
                id: id.clone(),
                company_id: company_id.clone(),
                file_name: original.file_name,
                file_type: original.file_type,
                source_hash: original.source_hash,
                storage_name,
                status: ImportStatus::Pending,
                progress: 0.0,
                stage: None,
                attempt: 1,
                error: None,
                regulation_file_id: None,
                created_at: now,
                updated_at: now,
            });
            Ok(())
        })();
        if write_result.is_err() && wrote {
            let _ = fs::remove_file(&path);
        }
        write_result?;
        self.map_job(&company_id, &id, true)
    }

    pub fn list(&mut self, company_id: &str) -> Result<Vec<ImportJob>, DocumentError> {
        let company_id = self.assert_company(company_id)?;
        let mut rows = self
            .jobs
            .iter()
            .filter(|job| job.company_id == company_id)
            .cloned()
            .collect::<Vec<_>>();
        rows.sort_by(|a, b| {
            b.updated_at
                .cmp(&a.updated_at)
                .then(b.created_at.cmp(&a.created_at))
        });
        let ids = rows.into_iter().map(|job| job.id).collect::<Vec<_>>();
        ids.into_iter()
            .map(|id| {
                self.reopen_orphan(&company_id, &id);
                self.map_job(&company_id, &id, false)
            })
            .collect()
    }

    pub fn get(&mut self, company_id: &str, id: &str) -> Result<ImportJob, DocumentError> {
        let company_id = self.assert_company(company_id)?;
        self.reopen_orphan(&company_id, id);
        self.map_job(&company_id, id, true)
    }

    pub fn original(
        &self,
        company_id: &str,
        kind: &str,
        id: &str,
    ) -> Result<OriginalBytes, DocumentError> {
        let company_id = self.assert_company(company_id)?;
        let job = if kind == "job" {
            self.jobs
                .iter()
                .find(|job| job.id == id && job.company_id == company_id)
        } else if kind == "regulation" {
            self.jobs
                .iter()
                .filter(|job| {
                    job.company_id == company_id
                        && job.regulation_file_id.as_deref() == Some(id)
                        && job.status == ImportStatus::Completed
                })
                .max_by_key(|job| job.updated_at)
        } else {
            None
        };
        let Some(job) = job else {
            return Err(fail("FILE_NOT_FOUND", "未找到当前企业的原始文档"));
        };
        self.read_original(job)
    }

    pub fn update_progress(
        &mut self,
        company_id: &str,
        id: &str,
        attempt: u32,
        progress: f64,
        stage: Option<&str>,
    ) -> Result<ImportJob, DocumentError> {
        let company_id = self.assert_company(company_id)?;
        if !progress.is_finite() || !(0.0..=1.0).contains(&progress) {
            return Err(invalid("输入参数无效"));
        }
        let stage = stage.filter(|value| !value.is_empty()).map(str::to_string);
        if let Some(value) = &stage {
            if value.chars().count() > 160 {
                return Err(invalid("输入参数无效"));
            }
        }
        {
            let job = self.job_mut(&company_id, id)?;
            if job.attempt != attempt {
                return Err(fail(
                    "DOCUMENT_ATTEMPT_STALE",
                    "导入任务尝试次数已变化，旧回调已忽略",
                ));
            }
            if !job.status.is_active() {
                return Err(fail(
                    "DOCUMENT_STATE_CONFLICT",
                    "当前任务状态不允许更新进度",
                ));
            }
            job.status = ImportStatus::Parsing;
            job.progress = progress;
            if stage.is_some() {
                job.stage = stage;
            }
            job.error = None;
            job.updated_at = now_ms();
        }
        self.get(&company_id, id)
    }

    pub fn save_checkpoint(
        &mut self,
        company_id: &str,
        id: &str,
        attempt: u32,
        stage: &str,
        value: Option<serde_json::Value>,
        completed: bool,
    ) -> Result<ImportJob, DocumentError> {
        let company_id = self.assert_company(company_id)?;
        if stage.is_empty() || stage.chars().count() > 160 {
            return Err(invalid("输入参数无效"));
        }
        let Some(value) = value else {
            return Err(invalid("检查点必须是可序列化 JSON 数据"));
        };
        let value_json =
            serde_json::to_string(&value).map_err(|_| invalid("检查点必须是可序列化 JSON 数据"))?;
        let value_size = value_json.len();
        if value_size > 16 * 1024 * 1024 {
            return Err(invalid("检查点数据超过 16 MiB 限制"));
        }
        {
            let job = self
                .jobs
                .iter()
                .find(|job| job.id == id && job.company_id == company_id)
                .cloned()
                .ok_or_else(|| fail("FILE_NOT_FOUND", "未找到当前企业的导入任务"))?;
            if job.attempt != attempt {
                return Err(fail(
                    "DOCUMENT_ATTEMPT_STALE",
                    "导入任务尝试次数已变化，旧回调已忽略",
                ));
            }
            if !job.status.is_active() {
                return Err(fail(
                    "DOCUMENT_STATE_CONFLICT",
                    "当前任务状态不允许写入检查点",
                ));
            }
            let existing = self
                .checkpoints
                .iter()
                .filter(|row| row.job_id == id && row.company_id == company_id)
                .cloned()
                .collect::<Vec<_>>();
            let current = existing.iter().find(|row| row.stage == stage);
            let next_count = existing.len() + usize::from(current.is_none());
            let next_total = existing.iter().map(|row| row.byte_size).sum::<usize>()
                - current.map(|row| row.byte_size).unwrap_or(0)
                + value_size;
            if next_count > 100 {
                return Err(invalid("每个导入任务最多保存 100 个检查点"));
            }
            if next_total > 16 * 1024 * 1024 {
                return Err(invalid("检查点总数据超过 16 MiB 限制"));
            }
            let now = now_ms();
            if let Some(row) = self
                .checkpoints
                .iter_mut()
                .find(|row| row.job_id == id && row.stage == stage)
            {
                if !(row.completed && !completed) {
                    row.value_json = value_json;
                    row.byte_size = value_size;
                }
                row.completed = row.completed || completed;
                row.attempt = attempt;
                row.updated_at = now;
            } else {
                self.checkpoints.push(CheckpointRow {
                    job_id: id.to_string(),
                    company_id: company_id.clone(),
                    stage: stage.to_string(),
                    value_json,
                    byte_size: value_size,
                    completed,
                    attempt,
                    updated_at: now,
                });
            }
            let job = self.job_mut(&company_id, id)?;
            job.status = ImportStatus::Parsing;
            job.stage = Some(stage.to_string());
            job.updated_at = now;
        }
        self.get(&company_id, id)
    }

    pub fn save_draft(
        &mut self,
        company_id: &str,
        id: &str,
        attempt: u32,
        draft: DocumentDraft,
    ) -> Result<ImportJob, DocumentError> {
        let company_id = self.assert_company(company_id)?;
        validate_draft_shape(&draft)?;
        {
            let job = self
                .jobs
                .iter()
                .find(|job| job.id == id && job.company_id == company_id)
                .cloned()
                .ok_or_else(|| fail("FILE_NOT_FOUND", "未找到当前企业的导入任务"))?;
            if job.attempt != attempt {
                return Err(fail(
                    "DOCUMENT_ATTEMPT_STALE",
                    "导入任务尝试次数已变化，旧回调已忽略",
                ));
            }
            if !job.status.is_active() && job.status != ImportStatus::NeedsReview {
                return Err(fail(
                    "DOCUMENT_STATE_CONFLICT",
                    "当前任务状态不允许保存核对草稿",
                ));
            }
            let now = now_ms();
            self.upsert_draft(&company_id, id, draft, now);
            let job = self.job_mut(&company_id, id)?;
            if job.status.is_active() || job.status == ImportStatus::NeedsReview {
                job.status = ImportStatus::NeedsReview;
                job.progress = 1.0;
                job.stage = None;
                job.error = None;
                job.updated_at = now;
            }
        }
        self.get(&company_id, id)
    }

    pub fn fail_import(
        &mut self,
        company_id: &str,
        id: &str,
        attempt: u32,
        error: &str,
    ) -> Result<ImportJob, DocumentError> {
        let company_id = self.assert_company(company_id)?;
        if error.is_empty() || error.chars().count() > 4000 {
            return Err(invalid("输入参数无效"));
        }
        {
            let job = self.job_mut(&company_id, id)?;
            if job.attempt != attempt {
                return Err(fail(
                    "DOCUMENT_ATTEMPT_STALE",
                    "导入任务尝试次数已变化，旧回调已忽略",
                ));
            }
            if !job.status.is_active() {
                return Err(fail(
                    "DOCUMENT_STATE_CONFLICT",
                    "当前任务状态不允许标记失败",
                ));
            }
            job.status = ImportStatus::Failed;
            job.error = Some(error.to_string());
            job.stage = None;
            job.updated_at = now_ms();
        }
        self.get(&company_id, id)
    }

    pub fn cancel(&mut self, company_id: &str, id: &str) -> Result<ImportJob, DocumentError> {
        let company_id = self.assert_company(company_id)?;
        {
            let job = self.job_mut(&company_id, id)?;
            if job.status == ImportStatus::Cancelled {
                // 已取消的任务再次取消直接返回。
            } else if job.status == ImportStatus::Completed
                || job.status == ImportStatus::Committing
            {
                return Err(fail("DOCUMENT_STATE_CONFLICT", "当前任务不能取消"));
            } else if matches!(
                job.status,
                ImportStatus::Pending
                    | ImportStatus::Parsing
                    | ImportStatus::NeedsReview
                    | ImportStatus::Failed
                    | ImportStatus::Interrupted
            ) {
                job.status = ImportStatus::Cancelled;
                job.error = None;
                job.stage = None;
                job.updated_at = now_ms();
            }
        }
        self.get(&company_id, id)
    }

    pub fn retry(&mut self, company_id: &str, id: &str) -> Result<ImportJob, DocumentError> {
        let company_id = self.assert_company(company_id)?;
        self.reopen_orphan(&company_id, id);
        let status = self
            .jobs
            .iter()
            .find(|job| job.id == id && job.company_id == company_id)
            .map(|job| job.status);
        if matches!(
            status,
            Some(ImportStatus::Completed | ImportStatus::NeedsReview)
        ) {
            return self.get(&company_id, id);
        }
        if !status.is_some_and(ImportStatus::is_retriable) {
            return Err(fail(
                "DOCUMENT_STATE_CONFLICT",
                "只有失败、取消或中断的任务可以重试",
            ));
        }
        let has_draft = self
            .drafts
            .iter()
            .any(|draft| draft.job_id == id && draft.company_id == company_id);
        self.checkpoints
            .retain(|row| !(row.job_id == id && row.company_id == company_id && !row.completed));
        let job = self.job_mut(&company_id, id)?;
        if job.status.is_retriable() {
            job.status = if has_draft {
                ImportStatus::NeedsReview
            } else {
                ImportStatus::Pending
            };
            job.progress = if has_draft { 1.0 } else { 0.0 };
            job.stage = None;
            job.attempt += 1;
            job.error = None;
            job.updated_at = now_ms();
        }
        self.get(&company_id, id)
    }

    pub fn commit(
        &mut self,
        company_id: &str,
        id: &str,
        attempt: u32,
        draft: Option<DocumentDraft>,
    ) -> Result<CommitOutcome, DocumentError> {
        let company_id = self.assert_company(company_id)?;
        self.reopen_orphan(&company_id, id);
        let already = self
            .jobs
            .iter()
            .find(|job| job.id == id && job.company_id == company_id)
            .map(|job| (job.status, job.regulation_file_id.clone()));
        if let Some((ImportStatus::Completed, Some(file_id))) = already {
            let file = self
                .files
                .iter()
                .find(|file| file.id == file_id)
                .map(file_view);
            if let Some(file) = file {
                return Ok(CommitOutcome {
                    file,
                    job: self.map_job(&company_id, id, true)?,
                });
            }
            return Err(fail("FILE_NOT_FOUND", "已提交法规已被删除，不能再次生成"));
        }
        let job = self
            .jobs
            .iter()
            .find(|job| job.id == id && job.company_id == company_id)
            .cloned()
            .ok_or_else(|| fail("FILE_NOT_FOUND", "未找到当前企业的导入任务"))?;
        if job.attempt != attempt {
            return Err(fail(
                "DOCUMENT_ATTEMPT_STALE",
                "导入任务尝试次数已变化，旧回调已忽略",
            ));
        }
        if job.status != ImportStatus::NeedsReview {
            return Err(fail(
                "DOCUMENT_STATE_CONFLICT",
                "只有待核对任务可以确认入库",
            ));
        }
        let draft = match draft {
            Some(draft) => draft,
            None => self
                .drafts
                .iter()
                .find(|row| row.job_id == id && row.company_id == company_id)
                .map(|row| row.draft.clone())
                .ok_or_else(|| fail("DOCUMENT_DRAFT_MISSING", "导入任务没有可提交的核对草稿"))?,
        };
        validate_draft_shape(&draft)?;
        assert_committable(&draft)?;
        let _ = self.read_original(&job)?;
        let now = now_ms();
        self.upsert_draft(&company_id, id, draft.clone(), now);
        let fault = self.commit_fault.take();
        let (file_name, file_type) = {
            let job = self.job_mut(&company_id, id)?;
            job.status = ImportStatus::Committing;
            job.stage = Some("committing".into());
            job.error = None;
            job.updated_at = now;
            if let Some(message) = fault {
                job.status = ImportStatus::Failed;
                job.error = Some(message.chars().take(4000).collect());
                job.stage = None;
                job.updated_at = now_ms();
                return Err(fail("DATABASE_ERROR", message));
            }
            (job.file_name.clone(), job.file_type)
        };
        let file_id = Uuid::new_v4().to_string();
        let articles = draft
            .clauses
            .iter()
            .map(|clause| StoredArticle {
                id: clause.id.clone(),
                regulation_file_id: file_id.clone(),
                article_number: clause.article_number.clone(),
                title: clause.title.clone(),
                content: clause.content.clone(),
                content_hash: sha256_hex(clause.content.as_bytes()),
                source_anchor: clause.source_anchor.clone(),
            })
            .collect();
        self.files.push(FileRow {
            id: file_id.clone(),
            file_name,
            file_type,
            regulation_name: draft.metadata.regulation_name.trim().to_string(),
            source_url: draft.metadata.source_url.clone(),
            articles,
        });
        {
            let job = self.job_mut(&company_id, id)?;
            job.status = ImportStatus::Completed;
            job.progress = 1.0;
            job.stage = None;
            job.error = None;
            job.regulation_file_id = Some(file_id);
            job.updated_at = now_ms();
        }
        let job = self.get(&company_id, id)?;
        let file = self
            .files
            .iter()
            .find(|file| Some(&file.id) == job.regulation_file_id.as_ref())
            .map(file_view)
            .ok_or_else(|| fail("DATABASE_ERROR", "法规已提交，但读取确认结果失败"))?;
        Ok(CommitOutcome { job, file })
    }

    /// 与 `deleteRegulationFile` 相同：已完成的导入回到待核对，并递增尝试次数。
    pub fn delete_regulation(&mut self, file_id: &str) {
        let now = now_ms();
        for job in &mut self.jobs {
            if job.regulation_file_id.as_deref() == Some(file_id)
                && job.status == ImportStatus::Completed
            {
                job.status = ImportStatus::NeedsReview;
                job.progress = 1.0;
                job.stage = None;
                job.error = Some("法规已删除，请复核文档后重新确认入库".into());
                job.regulation_file_id = None;
                job.attempt += 1;
                job.updated_at = now;
            }
        }
        self.files.retain(|file| file.id != file_id);
    }

    /// 模拟旧外键 `ON DELETE SET NULL`：任务仍是 completed，但法规行已经不在。
    pub fn detach_regulation(&mut self, file_id: &str) {
        for job in &mut self.jobs {
            if job.regulation_file_id.as_deref() == Some(file_id) {
                job.regulation_file_id = None;
            }
        }
        self.files.retain(|file| file.id != file_id);
    }

    pub fn recover_interrupted(&mut self) -> usize {
        let now = now_ms();
        let mut count = 0;
        for job in &mut self.jobs {
            if matches!(
                job.status,
                ImportStatus::Pending | ImportStatus::Parsing | ImportStatus::Committing
            ) {
                job.status = ImportStatus::Interrupted;
                if job.error.is_none() {
                    job.error = Some("应用关闭时导入任务中断".into());
                }
                job.stage = None;
                job.updated_at = now;
                count += 1;
            }
        }
        count
    }

    fn assert_company(&self, company_id: &str) -> Result<String, DocumentError> {
        if company_id.trim().is_empty() {
            return Err(fail("PERMISSION_DENIED", "当前没有有效企业会话"));
        }
        if !self.companies.iter().any(|company| company == company_id) {
            return Err(fail("PERMISSION_DENIED", "企业会话与当前数据库不匹配"));
        }
        Ok(company_id.to_string())
    }

    fn job_mut(&mut self, company_id: &str, id: &str) -> Result<&mut JobRow, DocumentError> {
        self.jobs
            .iter_mut()
            .find(|job| job.id == id && job.company_id == company_id)
            .ok_or_else(|| fail("FILE_NOT_FOUND", "未找到当前企业的导入任务"))
    }

    fn reopen_orphan(&mut self, company_id: &str, id: &str) {
        let Some(job) = self
            .jobs
            .iter()
            .find(|job| job.id == id && job.company_id == company_id)
            .cloned()
        else {
            return;
        };
        if job.status != ImportStatus::Completed {
            return;
        }
        if job
            .regulation_file_id
            .as_ref()
            .is_some_and(|file_id| self.files.iter().any(|file| &file.id == file_id))
        {
            return;
        }
        let stored = self
            .drafts
            .iter()
            .find(|draft| draft.job_id == id && draft.company_id == company_id)
            .map(|draft| draft.draft.clone());
        let has_valid_draft = stored
            .as_ref()
            .is_some_and(|draft| validate_draft_shape(draft).is_ok());
        let now = now_ms();
        let Some(job) = self.jobs.iter_mut().find(|job| {
            job.id == id && job.company_id == company_id && job.status == ImportStatus::Completed
        }) else {
            return;
        };
        if has_valid_draft {
            job.status = ImportStatus::NeedsReview;
            job.progress = 1.0;
            job.error = Some("关联法规已删除，请核对保留的导入草稿后重新确认入库".into());
        } else {
            job.status = ImportStatus::Interrupted;
            job.progress = job.progress.clamp(0.0, 0.99);
            job.error = Some("关联法规已删除，请重试导入；已完成的解析检查点会保留".into());
        }
        job.stage = None;
        job.regulation_file_id = None;
        job.attempt += 1;
        job.updated_at = now;
    }

    fn map_job(
        &self,
        company_id: &str,
        id: &str,
        details: bool,
    ) -> Result<ImportJob, DocumentError> {
        let job = self
            .jobs
            .iter()
            .find(|job| job.id == id && job.company_id == company_id)
            .ok_or_else(|| fail("FILE_NOT_FOUND", "未找到当前企业的导入任务"))?;
        let mut view = ImportJob {
            id: job.id.clone(),
            company_id: job.company_id.clone(),
            file_name: job.file_name.clone(),
            file_type: job.file_type,
            source_hash: job.source_hash.clone(),
            status: job.status,
            progress: job.progress.clamp(0.0, 1.0),
            stage: job.stage.clone().filter(|stage| !stage.is_empty()),
            attempt: job.attempt,
            checkpoints: None,
            draft: None,
            regulation_file_id: job.regulation_file_id.clone(),
            error: job.error.clone(),
            created_at: job.created_at,
            updated_at: job.updated_at,
        };
        if details {
            if let Some(draft) = self
                .drafts
                .iter()
                .find(|draft| draft.job_id == id && draft.company_id == company_id)
            {
                if validate_draft_shape(&draft.draft).is_ok() {
                    view.draft = Some(draft.draft.clone());
                }
            }
            let mut checkpoints = self
                .checkpoints
                .iter()
                .filter(|row| row.job_id == id && row.company_id == company_id)
                .cloned()
                .collect::<Vec<_>>();
            checkpoints.sort_by(|a, b| a.updated_at.cmp(&b.updated_at).then(a.stage.cmp(&b.stage)));
            view.checkpoints = Some(
                checkpoints
                    .into_iter()
                    .map(|row| ImportCheckpoint {
                        stage: row.stage,
                        value: serde_json::from_str(&row.value_json)
                            .unwrap_or(serde_json::Value::Null),
                        completed: row.completed,
                        attempt: row.attempt,
                        updated_at: row.updated_at,
                    })
                    .collect(),
            );
        }
        Ok(view)
    }

    fn upsert_draft(&mut self, company_id: &str, job_id: &str, draft: DocumentDraft, now: u64) {
        if let Some(row) = self.drafts.iter_mut().find(|row| row.job_id == job_id) {
            row.company_id = company_id.to_string();
            row.draft = draft;
            row.updated_at = now;
        } else {
            self.drafts.push(DraftRow {
                job_id: job_id.to_string(),
                company_id: company_id.to_string(),
                draft,
                updated_at: now,
            });
        }
    }

    fn read_original(&self, job: &JobRow) -> Result<OriginalBytes, DocumentError> {
        let ext = job.file_type.extension();
        let storage_name = &job.storage_name;
        let stem_ok =
            storage_name.ends_with(ext) && is_uuid(&storage_name[..storage_name.len() - ext.len()]);
        if !stem_ok {
            return Err(fail("INVALID_PATH", "文档资产索引无效"));
        }
        let path = self.asset_path("originals", storage_name)?;
        if !path.exists() {
            return Err(fail("FILE_NOT_FOUND", "原始文档文件不存在"));
        }
        let meta = fs::symlink_metadata(&path)
            .map_err(|error| fail("DOCUMENT_ORIGINAL_INVALID", error.to_string()))?;
        if !meta.is_file()
            || meta.file_type().is_symlink()
            || meta.len() > DOCUMENT_ORIGINAL_MAX_BYTES as u64
        {
            return Err(fail(
                "DOCUMENT_ORIGINAL_INVALID",
                "原始文档文件类型或大小无效",
            ));
        }
        let bytes = fs::read(&path)
            .map_err(|_| fail("DOCUMENT_ORIGINAL_INVALID", "原始文档大小或哈希校验失败"))?;
        if bytes.len() > DOCUMENT_ORIGINAL_MAX_BYTES || sha256_hex(&bytes) != job.source_hash {
            return Err(fail(
                "DOCUMENT_ORIGINAL_INVALID",
                "原始文档大小或哈希校验失败",
            ));
        }
        Ok(OriginalBytes {
            job_id: job.id.clone(),
            file_name: job.file_name.clone(),
            file_type: job.file_type,
            source_hash: job.source_hash.clone(),
            bytes,
        })
    }

    fn asset_path(&self, kind: &str, storage_name: &str) -> Result<PathBuf, DocumentError> {
        let root = self
            .root
            .canonicalize()
            .map_err(|_| fail("DB_NOT_READY", "企业数据库尚未就绪"))?;
        let directory = root.join(kind);
        if directory.exists() {
            let meta = fs::symlink_metadata(&directory)
                .map_err(|error| fail("INVALID_PATH", error.to_string()))?;
            if !meta.is_dir() || meta.file_type().is_symlink() {
                return Err(fail("INVALID_PATH", "文档资产目录不能是符号链接"));
            }
            let real_directory = directory
                .canonicalize()
                .map_err(|error| fail("INVALID_PATH", error.to_string()))?;
            if !real_directory.starts_with(&root) {
                return Err(fail("INVALID_PATH", "文档资产目录超出当前企业数据目录"));
            }
        }
        if Path::new(storage_name)
            .file_name()
            .and_then(|name| name.to_str())
            != Some(storage_name)
            || storage_name == "."
            || storage_name == ".."
        {
            return Err(fail("INVALID_PATH", "文档资产文件名无效"));
        }
        let resolved = directory.join(storage_name);
        if !resolved.starts_with(&root) {
            return Err(fail("INVALID_PATH", "文档资产路径无效"));
        }
        if resolved.exists() {
            let meta = fs::symlink_metadata(&resolved)
                .map_err(|error| fail("INVALID_PATH", error.to_string()))?;
            if meta.file_type().is_symlink() {
                return Err(fail("INVALID_PATH", "文档资产文件不能是符号链接"));
            }
        }
        Ok(resolved)
    }
}

fn file_view(file: &FileRow) -> RegulationFile {
    RegulationFile {
        id: file.id.clone(),
        file_name: file.file_name.clone(),
        file_type: file.file_type,
        regulation_name: file.regulation_name.clone(),
        source_url: file.source_url.clone(),
    }
}

struct OriginalMeta {
    file_name: String,
    file_type: FileType,
    source_hash: String,
}

fn validate_original(name: &str, bytes: &[u8]) -> Result<OriginalMeta, DocumentError> {
    if bytes.is_empty() || bytes.len() > DOCUMENT_ORIGINAL_MAX_BYTES {
        return Err(invalid(format!(
            "文件大小必须在 1 至 {DOCUMENT_ORIGINAL_MAX_BYTES} 字节之间"
        )));
    }
    let file_name = display_file_name(name)?;
    let file_type = document_type(&file_name, bytes)?;
    Ok(OriginalMeta {
        file_name,
        file_type,
        source_hash: sha256_hex(bytes),
    })
}

fn display_file_name(value: &str) -> Result<String, DocumentError> {
    if value.contains(['\\', '/']) || value == "." || value == ".." {
        return Err(invalid("文件名不得包含路径"));
    }
    let cleaned = value
        .chars()
        .map(|ch| {
            if (ch as u32) < 0x20 || ch == '\u{7f}' {
                '_'
            } else {
                ch
            }
        })
        .collect::<String>();
    let cleaned = cleaned.trim().chars().take(255).collect::<String>();
    if cleaned.is_empty() || cleaned == "." || cleaned == ".." {
        return Err(invalid("文件名无效"));
    }
    Ok(cleaned)
}

fn document_type(file_name: &str, bytes: &[u8]) -> Result<FileType, DocumentError> {
    let lower = file_name.to_lowercase();
    if lower.ends_with(".pdf") {
        let prefix = &bytes[..bytes.len().min(1024)];
        if !prefix.windows(5).any(|window| window == b"%PDF-") {
            return Err(invalid("PDF 文件签名无效"));
        }
        return Ok(FileType::Pdf);
    }
    if lower.ends_with(".docx") {
        if bytes.len() < 4
            || bytes[0] != 0x50
            || bytes[1] != 0x4b
            || bytes[2] != 0x03
            || bytes[3] != 0x04
        {
            return Err(invalid("DOCX 文件签名无效"));
        }
        return Ok(FileType::Docx);
    }
    if lower.ends_with(".png") {
        const PNG_SIGNATURE: &[u8] = &[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
        if bytes.len() < PNG_SIGNATURE.len() || &bytes[..PNG_SIGNATURE.len()] != PNG_SIGNATURE {
            return Err(invalid("PNG 文件签名无效"));
        }
        return Ok(FileType::Png);
    }
    Err(invalid("仅支持 PDF、DOCX 和 PNG 文件"))
}

fn validate_draft_shape(draft: &DocumentDraft) -> Result<(), DocumentError> {
    if draft.metadata.regulation_name.is_empty()
        || draft.metadata.regulation_name.chars().count() > 1000
    {
        return Err(invalid("输入参数无效"));
    }
    if draft.parser_version.is_empty() || draft.parser_version.chars().count() > 100 {
        return Err(invalid("输入参数无效"));
    }
    if draft.clauses.len() > 10_000 || draft.warnings.len() > 100 {
        return Err(invalid("输入参数无效"));
    }
    let mut ids = Vec::new();
    for clause in &draft.clauses {
        if !is_uuid(&clause.id) {
            return Err(invalid("条款 id 必须是 UUID"));
        }
        if ids.contains(&clause.id) {
            return Err(invalid("草稿中存在重复的条款 id"));
        }
        ids.push(clause.id.clone());
        if clause.article_number.chars().count() > 512 || clause.content.chars().count() > 250_000 {
            return Err(invalid("输入参数无效"));
        }
        if let Some(anchor) = &clause.source_anchor {
            validate_anchor(anchor)?;
        }
    }
    Ok(())
}

fn validate_anchor(anchor: &SourceAnchor) -> Result<(), DocumentError> {
    let (start, end, text_start, text_end) = match anchor {
        SourceAnchor::Pdf {
            page_start,
            page_end,
            text_start,
            text_end,
        } => (*page_start, *page_end, *text_start, *text_end),
        SourceAnchor::Docx {
            paragraph_start,
            paragraph_end,
            text_start,
            text_end,
        } => (*paragraph_start, *paragraph_end, *text_start, *text_end),
    };
    if start == 0 || end < start || text_end < text_start {
        return Err(invalid("输入参数无效"));
    }
    Ok(())
}

fn assert_committable(draft: &DocumentDraft) -> Result<(), DocumentError> {
    if draft.metadata.regulation_name.trim().is_empty() {
        return Err(invalid("法规名称不能为空"));
    }
    if draft.clauses.is_empty() {
        return Err(invalid("法规至少需要一条条款"));
    }
    for clause in &draft.clauses {
        if clause.article_number.trim().is_empty() {
            return Err(invalid("条款编号不能为空"));
        }
        if clause.content.trim().is_empty() {
            return Err(invalid("条款正文不能为空"));
        }
    }
    let _ = clause_ids_unique(draft)?;
    Ok(())
}

fn clause_ids_unique(draft: &DocumentDraft) -> Result<(), DocumentError> {
    let mut ids = Vec::new();
    for DraftClause { id, .. } in &draft.clauses {
        if ids.contains(id) {
            return Err(invalid("草稿中存在重复的条款 id"));
        }
        ids.push(id.clone());
    }
    Ok(())
}

fn is_uuid(value: &str) -> bool {
    regex::Regex::new(UUID_PATTERN).unwrap().is_match(value)
}

fn sha256_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

#[cfg(test)]
#[path = "state_tests.rs"]
mod state_tests;
