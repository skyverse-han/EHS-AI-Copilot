//! 文档导入核对。解析、状态机和 OCR 限制都用 `vault-docs`，这里不另写一套规则。
//! 待核对的草稿不进条款表。确认入库后写入现有条款表，判定保持未判定。

use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::mpsc::{self, Receiver};
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use vault_compliance::{
    classify_regulation, insert_article, insert_regulation_file, load_classification_categories,
    update_regulation_stats, IsCompliant, JudgmentMethod, RegulationArticle,
    RegulationFile as ComplianceFile,
};
use vault_docs::{
    default_ocr_dir, draft_from_ocr_text, parse_document_import_bytes,
    parse_document_import_with_ocr, parse_png_import_bytes, DocumentDraft, DocumentError,
    DocumentImportParseResult, DocumentStore, DraftClause, DraftMetadata, FileType, ImportJob,
    ImportStatus, OcrError, OcrGate, PageRecognizer, ParsedCheckpoint, SourceAnchor, TesseractCli,
    DOCUMENT_IMPORT_PARSER_VERSION, PARSED_DOCUMENT_CHECKPOINT_STAGE,
};
use vault_session::AppError;

use crate::model::{SessionSnapshot, ShellModel};

const CONTENT_EDITED: &str = "内容已人工修改，原来源定位已清除。";
const SPLIT_WARNING: &str = "人工拆分的条款已清除来源定位，请重新核对定位。";
const MERGE_WARNING: &str = "人工合并条款已清除来源定位，请重新核对定位。";
const ADDED_WARNING: &str = "人工新增条款没有来源定位，需从左侧原文页/段中手动选择。";

pub struct ArticleRecord {
    pub assessment_status: String,
    pub judgment_method: String,
    pub is_compliant: Option<i64>,
    pub content: String,
    pub source_anchor: Option<String>,
}

#[derive(Clone)]
pub(crate) struct ReviewClause {
    pub id: String,
    pub article_number: String,
    pub title: String,
    pub content: String,
    pub anchor: Option<SourceAnchor>,
}

#[derive(Clone)]
pub(crate) struct ReviewEditor {
    pub job_id: String,
    pub attempt: u32,
    pub file_name: String,
    pub regulation_name: String,
    pub publish_org: String,
    pub publish_date: String,
    pub effective_date: String,
    pub source_url: String,
    pub parser_version: String,
    pub warnings: Vec<String>,
    pub clauses: Vec<ReviewClause>,
    pub active_id: Option<String>,
    pub selected: Vec<String>,
    pub show_source: bool,
}

#[derive(Clone)]
pub(crate) struct SourceBlock {
    pub label: String,
    pub excerpt: String,
    pub anchor: SourceAnchor,
}

struct OcrWait {
    id: String,
    file_name: String,
    bytes: Vec<u8>,
    snapshot: SessionSnapshot,
    rx: Receiver<Result<String, OcrError>>,
}

struct SlotRecognizer {
    slot: Arc<Mutex<Box<dyn PageRecognizer + Send>>>,
}

impl PageRecognizer for SlotRecognizer {
    fn recognize(&self, png: &[u8], cancel: &AtomicBool) -> Result<String, OcrError> {
        self.slot
            .lock()
            .unwrap_or_else(|poison| poison.into_inner())
            .recognize(png, cancel)
    }
}

struct OcrHub {
    gate: Arc<OcrGate<SlotRecognizer>>,
    /// 测试可以换掉识别器。界面默认仍是本机 tesseract。
    #[allow(dead_code)]
    slot: Arc<Mutex<Box<dyn PageRecognizer + Send>>>,
}

impl OcrHub {
    fn new() -> Self {
        let slot: Arc<Mutex<Box<dyn PageRecognizer + Send>>> =
            Arc::new(Mutex::new(Box::new(TesseractCli::new(ocr_tessdata_dir()))));
        let gate = Arc::new(OcrGate::new(SlotRecognizer {
            slot: Arc::clone(&slot),
        }));
        Self { gate, slot }
    }
}

pub(crate) struct ImportDesk {
    pub open: bool,
    pub notice: Option<String>,
    pub confirm: bool,
    pub show_review: bool,
    pub snapshot: Option<SessionSnapshot>,
    store: Option<DocumentStore>,
    company_id: Option<String>,
    pub jobs: Vec<ImportJob>,
    pub selected_id: Option<String>,
    pub editor: Option<ReviewEditor>,
    pub blocks: Vec<SourceBlock>,
    pub normalized_text: String,
    ocr: OcrHub,
    waits: Vec<OcrWait>,
    pub ocr_text: String,
    pub ocr_error: Option<String>,
}

impl Default for ImportDesk {
    fn default() -> Self {
        Self {
            open: false,
            notice: None,
            confirm: false,
            show_review: false,
            snapshot: None,
            store: None,
            company_id: None,
            jobs: Vec::new(),
            selected_id: None,
            editor: None,
            blocks: Vec::new(),
            normalized_text: String::new(),
            ocr: OcrHub::new(),
            waits: Vec::new(),
            ocr_text: String::new(),
            ocr_error: None,
        }
    }
}

impl ShellModel {
    pub fn open_import(&mut self) {
        self.imports.open = true;
        if let Err(error) = self.refresh_import_jobs() {
            self.error = Some(error.message);
        }
    }

    pub fn import_window_open(&self) -> bool {
        self.imports.open
    }

    pub(crate) fn set_import_open(&mut self, open: bool) {
        self.imports.open = open;
        if !open {
            self.imports.confirm = false;
        }
    }

    pub fn import_notice(&self) -> Option<&str> {
        self.imports.notice.as_deref()
    }

    pub fn import_status_label(&self, id: &str) -> Option<&'static str> {
        self.imports
            .jobs
            .iter()
            .find(|job| job.id == id)
            .map(|job| status_label(job.status))
    }

    pub fn review_clauses(&self) -> Vec<(String, String, String, Option<String>)> {
        let Some(editor) = &self.imports.editor else {
            return Vec::new();
        };
        editor
            .clauses
            .iter()
            .map(|clause| {
                (
                    clause.id.clone(),
                    clause.article_number.clone(),
                    clause.content.clone(),
                    clause.anchor.as_ref().map(anchor_label),
                )
            })
            .collect()
    }

    pub fn review_warnings(&self) -> Vec<String> {
        self.imports
            .editor
            .as_ref()
            .map(|editor| editor.warnings.clone())
            .unwrap_or_default()
    }

    pub fn set_review_name(&mut self, name: &str) {
        if let Some(editor) = &mut self.imports.editor {
            editor.regulation_name = name.to_string();
        }
    }

    pub fn set_review_clause_content(&mut self, index: usize, content: &str) {
        let Some(id) = self
            .imports
            .editor
            .as_ref()
            .and_then(|editor| editor.clauses.get(index))
            .map(|clause| clause.id.clone())
        else {
            return;
        };
        if let Some(editor) = &mut self.imports.editor {
            if let Some(clause) = editor.clauses.iter_mut().find(|clause| clause.id == id) {
                clause.content = content.to_string();
            }
        }
        self.note_content_edited(&id);
    }

    pub fn article_judgments(&self) -> Vec<(String, &'static str)> {
        self.desk
            .articles
            .iter()
            .map(|article| (article.id.clone(), article.judgment.label()))
            .collect()
    }

    pub fn stored_regulation_count(&self) -> usize {
        self.with_db(|conn| {
            let count: i64 =
                conn.query_row("SELECT COUNT(*) FROM regulation_files", [], |row| {
                    row.get(0)
                })?;
            Ok(count as usize)
        })
        .unwrap_or(0)
    }

    pub fn article_record(&self, article_id: &str) -> Option<ArticleRecord> {
        self.with_db(|conn| {
            let row = conn.query_row(
                "SELECT assessment_status, judgment_method, is_compliant, content, source_anchor
                 FROM articles WHERE id = ?",
                [article_id],
                |row| {
                    Ok(ArticleRecord {
                        assessment_status: row.get::<_, Option<String>>(0)?.unwrap_or_default(),
                        judgment_method: row.get::<_, Option<String>>(1)?.unwrap_or_default(),
                        is_compliant: row.get(2)?,
                        content: row.get(3)?,
                        source_anchor: row.get(4)?,
                    })
                },
            );
            match row {
                Ok(record) => Ok(Some(record)),
                Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
                Err(error) => Err(vault_compliance::ComplianceError::from(error)),
            }
        })
        .ok()
        .flatten()
    }

    pub fn import_bytes(&mut self, file_name: &str, bytes: &[u8]) -> Result<String, AppError> {
        self.imports.open = true;
        self.imports.snapshot = Some(self.capture_session());
        self.ensure_import_store()?;
        let company_id = self.imports.company_id.clone().ok_or_else(|| {
            AppError::with_code("DB_NOT_READY", "数据库路径未设置，请先调用 setDBPath()")
        })?;
        let begun = {
            let store = self.store_mut()?;
            store.begin(&company_id, file_name, bytes)
        };
        let job = match begun {
            Ok(job) => job,
            Err(error) => return Err(self.fail_doc(error)),
        };
        let id = job.id.clone();
        if matches!(
            job.status,
            ImportStatus::Pending | ImportStatus::Parsing | ImportStatus::Interrupted
        ) {
            if let Err(error) = self.parse_job(&company_id, &id, job.attempt, file_name, bytes) {
                let _ = self.refresh_import_jobs();
                return Err(error);
            }
        }
        self.refresh_import_jobs()?;
        self.open_job(&id)?;
        self.error = None;
        Ok(id)
    }

    pub fn save_import_draft(&mut self) -> Result<(), AppError> {
        self.require_current_session()?;
        let draft = self.editor_draft()?;
        let (company_id, job_id, attempt) = self.editor_identity()?;
        let saved = {
            let store = self.store_mut()?;
            store.save_draft(&company_id, &job_id, attempt, draft)
        };
        match saved {
            Ok(job) => {
                if let Some(editor) = &mut self.imports.editor {
                    editor.attempt = job.attempt;
                }
                self.imports.notice = Some("核对稿已保存，可稍后继续。".into());
                self.refresh_import_jobs()?;
                self.error = None;
                Ok(())
            }
            Err(error) => Err(self.fail_doc(error)),
        }
    }

    pub fn prepare_commit_prompt(&mut self) {
        self.imports.confirm = self.imports.editor.is_some();
    }

    pub fn commit_prompt_open(&self) -> bool {
        self.imports.confirm
    }

    pub fn commit_import(&mut self) -> Result<String, AppError> {
        if let Err(error) = self.require_current_session() {
            self.imports.confirm = false;
            return Err(error);
        }
        let draft = self.editor_draft()?;
        let (company_id, job_id, attempt) = self.editor_identity()?;
        let committed = {
            let store = self.store_mut()?;
            store.commit(&company_id, &job_id, attempt, Some(draft.clone()))
        };
        let outcome = match committed {
            Ok(outcome) => outcome,
            Err(error) => {
                self.imports.confirm = false;
                return Err(self.fail_doc(error));
            }
        };
        if let Err(error) = self.write_articles(
            &outcome.file.file_name,
            outcome.file.file_type,
            &outcome.file.id,
            &draft,
        ) {
            self.imports.confirm = false;
            self.imports.notice = Some(error.message.clone());
            return Err(error);
        }
        let file_id = outcome.file.id.clone();
        self.imports.confirm = false;
        self.imports.show_review = false;
        self.imports.notice = Some("已加入条款表。这些条款需要人工复核，目前都是未判定。".into());
        self.desk.selected_file_id = Some(file_id.clone());
        self.desk.selected_article_id = None;
        self.desk.keyword_hits.clear();
        self.desk.reasoning_lines.clear();
        self.desk.conclusion_absent = true;
        self.desk.requires_manual_review = true;
        self.desk.loaded_for = None;
        self.reload_compliance()?;
        self.refresh_import_jobs()?;
        self.error = None;
        Ok(file_id)
    }

    pub fn cancel_import(&mut self, id: &str) -> Result<(), AppError> {
        self.ensure_import_store()?;
        let company_id = self.company_key()?;
        let canceled = {
            let store = self.store_mut()?;
            store.cancel(&company_id, id)
        };
        if let Err(error) = canceled {
            return Err(self.fail_doc(error));
        }
        if self
            .imports
            .editor
            .as_ref()
            .is_some_and(|editor| editor.job_id == id)
        {
            self.imports.show_review = false;
            self.imports.editor = None;
        }
        self.refresh_import_jobs()?;
        Ok(())
    }

    pub fn retry_import(&mut self, id: &str) -> Result<(), AppError> {
        self.imports.snapshot = Some(self.capture_session());
        self.ensure_import_store()?;
        let company_id = self.company_key()?;
        let retried = {
            let store = self.store_mut()?;
            store.retry(&company_id, id)
        };
        let job = match retried {
            Ok(job) => job,
            Err(error) => return Err(self.fail_doc(error)),
        };
        if job.status == ImportStatus::Pending {
            let original = {
                let store = self.store_mut()?;
                store.original(&company_id, "job", id)
            };
            let original = match original {
                Ok(original) => original,
                Err(error) => return Err(self.fail_doc(error)),
            };
            self.parse_job(
                &company_id,
                id,
                job.attempt,
                &original.file_name,
                &original.bytes,
            )?;
        }
        self.refresh_import_jobs()?;
        self.open_job(id)?;
        Ok(())
    }

    pub fn select_import(&mut self, id: &str) -> Result<(), AppError> {
        self.open_job(id)
    }

    pub fn submit_ocr(&mut self, bytes: Vec<u8>) {
        self.submit_ocr_named("扫描页.png", bytes);
    }

    pub fn submit_ocr_named(&mut self, file_name: &str, bytes: Vec<u8>) {
        self.imports.open = true;
        self.imports.ocr_text.clear();
        self.imports.ocr_error = None;
        let snapshot = self.capture_session();
        let gate = Arc::clone(&self.imports.ocr.gate);
        let id = uuid::Uuid::new_v4().to_string();
        let (tx, rx) = mpsc::channel();
        let job_id = id.clone();
        let png = bytes.clone();
        std::thread::spawn(move || {
            let result = gate.recognize(&job_id, &png, None);
            let _ = tx.send(result);
        });
        self.imports.waits.push(OcrWait {
            id,
            file_name: file_name.to_string(),
            bytes,
            snapshot,
            rx,
        });
    }

    pub fn poll_ocr(&mut self) {
        let waits = std::mem::take(&mut self.imports.waits);
        let mut pending = Vec::new();
        for wait in waits {
            match wait.rx.try_recv() {
                Ok(result) => {
                    if self.accept_observed(&wait.snapshot, ()).is_err() {
                        self.imports.ocr_error = Some("企业会话已变化，已忽略旧请求结果".into());
                        self.imports.ocr_text.clear();
                        continue;
                    }
                    match result {
                        Ok(text) => {
                            self.imports.ocr_text = text.clone();
                            self.imports.ocr_error = None;
                            match draft_from_ocr_text(&wait.file_name, &text) {
                                Ok(parsed) => {
                                    if let Err(error) = self.persist_ocr_draft(
                                        &wait.file_name,
                                        &wait.bytes,
                                        parsed,
                                    ) {
                                        self.imports.ocr_error = Some(error.message);
                                    }
                                }
                                Err(error) => {
                                    self.imports.ocr_error = Some(error.to_string());
                                }
                            }
                        }
                        Err(error) => {
                            self.imports.ocr_error =
                                Some(format!("{}（{}）", error.message, error.code));
                        }
                    }
                }
                Err(mpsc::TryRecvError::Empty) => pending.push(wait),
                Err(mpsc::TryRecvError::Disconnected) => {}
            }
        }
        self.imports.waits = pending;
    }

    pub fn cancel_ocr(&mut self) {
        for wait in &self.imports.waits {
            self.imports.ocr.gate.cancel(&wait.id);
        }
    }

    pub fn ocr_text(&self) -> &str {
        &self.imports.ocr_text
    }

    pub fn ocr_error(&self) -> Option<&str> {
        self.imports.ocr_error.as_deref()
    }

    #[allow(dead_code)]
    pub(crate) fn set_ocr_recognizer(&self, recognizer: Box<dyn PageRecognizer + Send>) {
        *self
            .imports
            .ocr
            .slot
            .lock()
            .unwrap_or_else(|poison| poison.into_inner()) = recognizer;
    }

    pub(crate) fn pick_import_file(&mut self) {
        let Some(path) = rfd::FileDialog::new()
            .set_title("选择 PDF 或 DOCX")
            .add_filter("法规文档", &["pdf", "docx"])
            .pick_file()
        else {
            return;
        };
        let name = path
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_else(|| "document.pdf".into());
        match std::fs::read(&path) {
            Ok(bytes) => {
                let _ = self.import_bytes(&name, &bytes);
            }
            Err(error) => self.error = Some(format!("无法读取文件：{error}")),
        }
    }

    pub(crate) fn pick_ocr_png(&mut self) {
        let Some(path) = rfd::FileDialog::new()
            .set_title("选择 PNG")
            .add_filter("PNG", &["png"])
            .pick_file()
        else {
            return;
        };
        let name = path
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_else(|| "扫描页.png".into());
        match std::fs::read(&path) {
            Ok(bytes) => self.submit_ocr_named(&name, bytes),
            Err(error) => self.imports.ocr_error = Some(format!("无法读取文件：{error}")),
        }
    }

    pub(crate) fn note_content_edited(&mut self, id: &str) {
        let Some(editor) = &mut self.imports.editor else {
            return;
        };
        let Some(clause) = editor.clauses.iter_mut().find(|clause| clause.id == id) else {
            return;
        };
        if clause.anchor.take().is_none() {
            return;
        }
        let label = if clause.article_number.trim().is_empty() {
            "条款".to_string()
        } else {
            clause.article_number.clone()
        };
        let warning = format!("{label} {CONTENT_EDITED}");
        if !editor.warnings.contains(&warning) {
            editor.warnings.push(warning);
        }
    }

    pub(crate) fn toggle_clause_selected(&mut self, id: &str, on: bool) {
        let Some(editor) = &mut self.imports.editor else {
            return;
        };
        editor.selected.retain(|item| item != id);
        if on {
            editor.selected.push(id.to_string());
        }
    }

    pub(crate) fn add_review_clause(&mut self) {
        let Some(editor) = &mut self.imports.editor else {
            return;
        };
        let id = uuid::Uuid::new_v4().to_string();
        editor.clauses.push(ReviewClause {
            id: id.clone(),
            article_number: String::new(),
            title: String::new(),
            content: String::new(),
            anchor: None,
        });
        editor.active_id = Some(id);
        push_warning(editor, ADDED_WARNING);
    }

    pub(crate) fn delete_review_clause(&mut self, id: &str) {
        let Some(editor) = &mut self.imports.editor else {
            return;
        };
        editor.clauses.retain(|clause| clause.id != id);
        editor.selected.retain(|item| item != id);
        if editor.active_id.as_deref() == Some(id) {
            editor.active_id = editor.clauses.first().map(|clause| clause.id.clone());
        }
    }

    pub(crate) fn split_review_clause(&mut self, id: &str) {
        let Some(editor) = &mut self.imports.editor else {
            return;
        };
        let Some(index) = editor.clauses.iter().position(|clause| clause.id == id) else {
            return;
        };
        let content = editor.clauses[index].content.clone();
        let Some(split_at) = content.find("\n---\n") else {
            self.imports.notice = Some("请先在要拆分的位置插入独立一行 ---，再选择拆分。".into());
            return;
        };
        let first = content[..split_at].trim().to_string();
        let second = content[split_at + "\n---\n".len()..].trim().to_string();
        if first.is_empty() || second.is_empty() {
            self.imports.notice = Some("拆分标记两侧都需要有条款内容。".into());
            return;
        }
        editor.clauses[index].content = first;
        editor.clauses[index].anchor = None;
        let new_id = uuid::Uuid::new_v4().to_string();
        editor.clauses.insert(
            index + 1,
            ReviewClause {
                id: new_id.clone(),
                article_number: String::new(),
                title: String::new(),
                content: second,
                anchor: None,
            },
        );
        editor.active_id = Some(new_id);
        push_warning(editor, SPLIT_WARNING);
        self.imports.notice = None;
    }

    pub(crate) fn merge_selected_clauses(&mut self) {
        let Some(editor) = &mut self.imports.editor else {
            return;
        };
        let selected: Vec<ReviewClause> = editor
            .clauses
            .iter()
            .filter(|clause| editor.selected.iter().any(|id| id == &clause.id))
            .cloned()
            .collect();
        if selected.len() < 2 {
            return;
        }
        let first_index = editor
            .clauses
            .iter()
            .position(|clause| clause.id == selected[0].id)
            .unwrap_or(0);
        let keep = selected[0].id.clone();
        let title = selected
            .iter()
            .filter_map(|clause| {
                let title = clause.title.trim();
                if title.is_empty() {
                    None
                } else {
                    Some(title.to_string())
                }
            })
            .collect::<Vec<_>>()
            .join(" / ");
        let content = selected
            .iter()
            .map(|clause| format!("{} {}", clause.article_number, clause.content))
            .collect::<Vec<_>>()
            .join("\n\n");
        editor
            .clauses
            .retain(|clause| !editor.selected.iter().any(|id| id == &clause.id));
        let insert_at = first_index.min(editor.clauses.len());
        editor.clauses.insert(
            insert_at,
            ReviewClause {
                id: keep.clone(),
                article_number: selected[0].article_number.clone(),
                title,
                content,
                anchor: None,
            },
        );
        editor.selected.clear();
        editor.active_id = Some(keep);
        push_warning(editor, MERGE_WARNING);
    }

    pub(crate) fn assign_source_block(&mut self, index: usize) {
        let Some(anchor) = self
            .imports
            .blocks
            .get(index)
            .map(|block| block.anchor.clone())
        else {
            return;
        };
        let Some(editor) = &mut self.imports.editor else {
            self.imports.notice = Some("请先选择一条草稿条款，再指定来源页/段。".into());
            return;
        };
        let Some(active) = editor.active_id.clone() else {
            self.imports.notice = Some("请先选择一条草稿条款，再指定来源页/段。".into());
            return;
        };
        let Some(clause) = editor.clauses.iter_mut().find(|clause| clause.id == active) else {
            return;
        };
        clause.anchor = Some(anchor);
        self.imports.notice = Some("已将当前条款定位到原文页/段。".into());
    }

    pub(crate) fn close_review(&mut self) {
        self.imports.show_review = false;
        self.imports.confirm = false;
    }

    pub(crate) fn activate_clause(&mut self, id: &str) {
        if let Some(editor) = &mut self.imports.editor {
            editor.active_id = Some(id.to_string());
        }
    }

    pub(crate) fn set_review_source(&mut self, source: bool) {
        if let Some(editor) = &mut self.imports.editor {
            editor.show_source = source;
        }
    }

    fn require_current_session(&mut self) -> Result<(), AppError> {
        let Some(snapshot) = self.imports.snapshot.clone() else {
            return Ok(());
        };
        match self.accept_observed(&snapshot, ()) {
            Ok(()) => Ok(()),
            Err(error) => {
                self.error = Some(error.message.clone());
                self.imports.notice = Some(error.message.clone());
                Err(error)
            }
        }
    }

    fn ensure_import_store(&mut self) -> Result<(), AppError> {
        let company = self.active_company().ok_or_else(|| {
            AppError::with_code("DB_NOT_READY", "数据库路径未设置，请先调用 setDBPath()")
        })?;
        if self.imports.company_id.as_deref() == Some(company.id.as_str())
            && self.imports.store.is_some()
        {
            return Ok(());
        }
        let path = self.runtime.db_data_path().ok_or_else(|| {
            AppError::with_code("DB_NOT_READY", "数据库路径未设置，请先调用 setDBPath()")
        })?;
        let mut store = match DocumentStore::open(&path) {
            Ok(store) => store,
            Err(error) => return Err(self.fail_doc(error)),
        };
        store.register_company(&company.id);
        self.imports.store = Some(store);
        self.imports.company_id = Some(company.id);
        self.imports.jobs.clear();
        self.imports.editor = None;
        self.imports.selected_id = None;
        self.imports.show_review = false;
        self.imports.blocks.clear();
        self.imports.normalized_text.clear();
        Ok(())
    }

    fn company_key(&self) -> Result<String, AppError> {
        self.imports.company_id.clone().ok_or_else(|| {
            AppError::with_code("DB_NOT_READY", "数据库路径未设置，请先调用 setDBPath()")
        })
    }

    fn store_mut(&mut self) -> Result<&mut DocumentStore, AppError> {
        self.imports.store.as_mut().ok_or_else(|| {
            AppError::with_code("DB_NOT_READY", "数据库路径未设置，请先调用 setDBPath()")
        })
    }

    fn refresh_import_jobs(&mut self) -> Result<(), AppError> {
        self.ensure_import_store()?;
        let company_id = self.company_key()?;
        let listed = {
            let store = self.store_mut()?;
            store.list(&company_id)
        };
        match listed {
            Ok(jobs) => {
                self.imports.jobs = jobs;
                Ok(())
            }
            Err(error) => Err(self.fail_doc(error)),
        }
    }

    fn open_job(&mut self, id: &str) -> Result<(), AppError> {
        self.ensure_import_store()?;
        let company_id = self.company_key()?;
        let loaded = {
            let store = self.store_mut()?;
            store.get(&company_id, id)
        };
        let job = match loaded {
            Ok(job) => job,
            Err(error) => return Err(self.fail_doc(error)),
        };
        self.load_checkpoint(&job);
        self.imports.selected_id = Some(id.to_string());
        if job.status == ImportStatus::NeedsReview {
            self.imports.editor = Some(editor_from_job(&job));
            self.imports.show_review = true;
        } else {
            self.imports.show_review = false;
        }
        if let Some(index) = self.imports.jobs.iter().position(|item| item.id == job.id) {
            self.imports.jobs[index] = job;
        }
        Ok(())
    }

    fn parse_job(
        &mut self,
        company_id: &str,
        id: &str,
        attempt: u32,
        file_name: &str,
        bytes: &[u8],
    ) -> Result<(), AppError> {
        {
            let store = self.store_mut()?;
            if let Err(error) = store.update_progress(company_id, id, attempt, 0.2, Some("parsing"))
            {
                return Err(self.fail_doc(error));
            }
        }
        match self.parse_import_bytes(file_name, bytes) {
            Ok(parsed) => {
                let value = checkpoint_json(&parsed.checkpoint);
                let store = self.store_mut()?;
                if let Err(error) = store.save_checkpoint(
                    company_id,
                    id,
                    attempt,
                    PARSED_DOCUMENT_CHECKPOINT_STAGE,
                    Some(value),
                    true,
                ) {
                    return Err(self.fail_doc(error));
                }
                if let Err(error) = store.save_draft(company_id, id, attempt, parsed.draft) {
                    return Err(self.fail_doc(error));
                }
                Ok(())
            }
            Err(error) => {
                let message = error.to_string();
                let store = self.store_mut()?;
                let _ = store.fail_import(company_id, id, attempt, &message);
                self.imports.notice = Some(message.clone());
                Err(self.fail_doc(DocumentError {
                    code: "INVALID_PARAMS".into(),
                    message,
                }))
            }
        }
    }

    fn parse_import_bytes(
        &self,
        file_name: &str,
        bytes: &[u8],
    ) -> Result<DocumentImportParseResult, vault_docs::ParseError> {
        let lower = file_name.to_lowercase();
        if lower.ends_with(".pdf") {
            parse_document_import_with_ocr(file_name, bytes, None, self.imports.ocr.gate.as_ref())
        } else if lower.ends_with(".png") {
            parse_png_import_bytes(file_name, bytes, None, self.imports.ocr.gate.as_ref())
        } else {
            parse_document_import_bytes(file_name, bytes, None)
        }
    }

    fn persist_ocr_draft(
        &mut self,
        file_name: &str,
        bytes: &[u8],
        parsed: DocumentImportParseResult,
    ) -> Result<(), AppError> {
        self.imports.snapshot = Some(self.capture_session());
        self.ensure_import_store()?;
        let company_id = self.company_key()?;
        let begun = {
            let store = self.store_mut()?;
            store.begin(&company_id, file_name, bytes)
        };
        let job = match begun {
            Ok(job) => job,
            Err(error) => return Err(self.fail_doc(error)),
        };
        if matches!(
            job.status,
            ImportStatus::Pending | ImportStatus::Parsing | ImportStatus::Interrupted
        ) {
            {
                let store = self.store_mut()?;
                if let Err(error) =
                    store.update_progress(&company_id, &job.id, job.attempt, 0.2, Some("parsing"))
                {
                    return Err(self.fail_doc(error));
                }
            }
            let value = checkpoint_json(&parsed.checkpoint);
            {
                let store = self.store_mut()?;
                if let Err(error) = store.save_checkpoint(
                    &company_id,
                    &job.id,
                    job.attempt,
                    PARSED_DOCUMENT_CHECKPOINT_STAGE,
                    Some(value),
                    true,
                ) {
                    return Err(self.fail_doc(error));
                }
                if let Err(error) =
                    store.save_draft(&company_id, &job.id, job.attempt, parsed.draft)
                {
                    return Err(self.fail_doc(error));
                }
            }
        }
        self.refresh_import_jobs()?;
        self.open_job(&job.id)?;
        self.imports.notice = Some("PNG 识别结果已进入核对稿。".into());
        self.imports.open = true;
        Ok(())
    }

    fn load_checkpoint(&mut self, job: &ImportJob) {
        self.imports.blocks.clear();
        self.imports.normalized_text.clear();
        let Some(checkpoints) = &job.checkpoints else {
            return;
        };
        let Some(checkpoint) = checkpoints
            .iter()
            .find(|item| item.stage == PARSED_DOCUMENT_CHECKPOINT_STAGE && item.completed)
        else {
            return;
        };
        let Some(text) = checkpoint
            .value
            .get("normalizedText")
            .and_then(|value| value.as_str())
        else {
            return;
        };
        self.imports.normalized_text = text.to_string();
        self.imports.blocks = blocks_from_checkpoint(&checkpoint.value, text);
    }

    fn editor_identity(&self) -> Result<(String, String, u32), AppError> {
        let company_id = self.company_key()?;
        let editor = self.imports.editor.as_ref().ok_or_else(|| {
            AppError::message("该任务没有已保存的解析草稿，请从原文添加条款并核对。")
        })?;
        Ok((company_id, editor.job_id.clone(), editor.attempt))
    }

    fn editor_draft(&self) -> Result<DocumentDraft, AppError> {
        let editor = self.imports.editor.as_ref().ok_or_else(|| {
            AppError::message("该任务没有已保存的解析草稿，请从原文添加条款并核对。")
        })?;
        Ok(editor.to_draft())
    }

    fn write_articles(
        &mut self,
        file_name: &str,
        file_type: FileType,
        file_id: &str,
        draft: &DocumentDraft,
    ) -> Result<(), AppError> {
        let file_type = match file_type {
            FileType::Pdf | FileType::Png => "pdf",
            FileType::Docx => "docx",
        };
        let mut regulation = ComplianceFile {
            id: file_id.to_string(),
            file_name: file_name.to_string(),
            file_type: file_type.to_string(),
            upload_time: now_ms(),
            vault_file_path: None,
            regulation_name: draft.metadata.regulation_name.trim().to_string(),
            publish_org: draft.metadata.publish_org.clone(),
            publish_date: draft.metadata.publish_date.clone(),
            effective_date: draft.metadata.effective_date.clone(),
            source_url: draft.metadata.source_url.clone(),
            article_count: 0,
            category_id: None,
            category_confidence: None,
            category_manually_set: false,
            compliance_rate: 0.0,
            compliant_count: 0,
            non_compliant_count: 0,
            not_applicable_count: 0,
            unjudged_count: 0,
            auto_judged_count: 0,
            manual_judged_count: 0,
        };
        let classify_text = draft
            .clauses
            .iter()
            .map(|clause| clause.content.as_str())
            .collect::<Vec<_>>()
            .join("\n");
        self.with_db(|conn| {
            let exists: Option<i64> = conn
                .query_row(
                    "SELECT 1 FROM regulation_files WHERE id = ?",
                    [&regulation.id],
                    |row| row.get(0),
                )
                .ok();
            if exists.is_some() {
                return Ok(());
            }
            let categories = load_classification_categories(conn)?;
            let classified = classify_regulation(
                &classify_text,
                &regulation.file_name,
                &regulation.regulation_name,
                &categories,
            );
            regulation.category_id = classified.category_id.clone();
            regulation.category_confidence = classified.stored_confidence();
            conn.execute("BEGIN", [])?;
            let inserted = (|| {
                insert_regulation_file(conn, &regulation)?;
                for clause in &draft.clauses {
                    insert_article(conn, &unassessed_article(&regulation.id, clause))?;
                }
                update_regulation_stats(conn, &regulation.id)?;
                Ok(())
            })();
            match inserted {
                Ok(()) => {
                    conn.execute("COMMIT", [])?;
                    Ok(())
                }
                Err(error) => {
                    let _ = conn.execute("ROLLBACK", []);
                    Err(error)
                }
            }
        })
    }

    fn fail_doc(&mut self, error: DocumentError) -> AppError {
        let app = AppError::with_code(&error.code, error.message);
        self.error = Some(format!("{}（{}）", app.message, app.code));
        app
    }
}

impl ReviewEditor {
    fn to_draft(&self) -> DocumentDraft {
        DocumentDraft {
            metadata: DraftMetadata {
                regulation_name: self.regulation_name.clone(),
                publish_org: blank(&self.publish_org),
                publish_date: blank(&self.publish_date),
                effective_date: blank(&self.effective_date),
                source_url: blank(&self.source_url),
            },
            clauses: self
                .clauses
                .iter()
                .map(|clause| DraftClause {
                    id: clause.id.clone(),
                    article_number: clause.article_number.clone(),
                    title: blank(&clause.title),
                    content: clause.content.clone(),
                    source_anchor: clause.anchor.clone(),
                })
                .collect(),
            parser_version: self.parser_version.clone(),
            warnings: self.warnings.clone(),
        }
    }
}

fn editor_from_job(job: &ImportJob) -> ReviewEditor {
    let Some(draft) = job.draft.clone() else {
        return ReviewEditor {
            job_id: job.id.clone(),
            attempt: job.attempt,
            file_name: job.file_name.clone(),
            regulation_name: file_stem(&job.file_name),
            publish_org: String::new(),
            publish_date: String::new(),
            effective_date: String::new(),
            source_url: String::new(),
            parser_version: "manual-review-v1".into(),
            warnings: vec!["该任务没有已保存的解析草稿，请从原文添加条款并核对。".into()],
            clauses: Vec::new(),
            active_id: None,
            selected: Vec::new(),
            show_source: false,
        };
    };
    let active_id = draft.clauses.first().map(|clause| clause.id.clone());
    ReviewEditor {
        job_id: job.id.clone(),
        attempt: job.attempt,
        file_name: job.file_name.clone(),
        regulation_name: draft.metadata.regulation_name,
        publish_org: draft.metadata.publish_org.unwrap_or_default(),
        publish_date: draft.metadata.publish_date.unwrap_or_default(),
        effective_date: draft.metadata.effective_date.unwrap_or_default(),
        source_url: draft.metadata.source_url.unwrap_or_default(),
        parser_version: if draft.parser_version.is_empty() {
            DOCUMENT_IMPORT_PARSER_VERSION.to_string()
        } else {
            draft.parser_version
        },
        warnings: draft.warnings,
        clauses: draft
            .clauses
            .into_iter()
            .map(|clause| ReviewClause {
                id: clause.id,
                article_number: clause.article_number,
                title: clause.title.unwrap_or_default(),
                content: clause.content,
                anchor: clause.source_anchor,
            })
            .collect(),
        active_id,
        selected: Vec::new(),
        show_source: false,
    }
}

fn unassessed_article(file_id: &str, clause: &DraftClause) -> RegulationArticle {
    RegulationArticle {
        id: clause.id.clone(),
        regulation_file_id: file_id.to_string(),
        article_number: clause.article_number.clone(),
        title: clause.title.clone(),
        content: clause.content.clone(),
        content_hash: sha256_hex(clause.content.as_bytes()),
        source_anchor: clause.source_anchor.as_ref().map(anchor_json),
        is_compliant: IsCompliant::Unassessed,
        judgment_method: JudgmentMethod::PendingReview,
        judgment_time: None,
        judgment_confidence: None,
        notes: None,
        non_compliance_detail: None,
        reasoning_result: None,
        regulation_name: None,
    }
}

fn anchor_json(anchor: &SourceAnchor) -> Value {
    match anchor {
        SourceAnchor::Pdf {
            page_start,
            page_end,
            text_start,
            text_end,
        } => json!({
            "kind": "pdf",
            "pageStart": page_start,
            "pageEnd": page_end,
            "textStart": text_start,
            "textEnd": text_end,
        }),
        SourceAnchor::Docx {
            paragraph_start,
            paragraph_end,
            text_start,
            text_end,
        } => json!({
            "kind": "docx",
            "paragraphStart": paragraph_start,
            "paragraphEnd": paragraph_end,
            "textStart": text_start,
            "textEnd": text_end,
        }),
    }
}

fn checkpoint_json(checkpoint: &ParsedCheckpoint) -> Value {
    json!({
        "version": checkpoint.version,
        "parserVersion": checkpoint.parser_version,
        "normalizedText": checkpoint.normalized_text,
        "warnings": checkpoint.warnings,
        "blocks": checkpoint.blocks.iter().map(|block| {
            let mut value = json!({
                "textStart": block.text_start,
                "textEnd": block.text_end,
            });
            match block.kind {
                vault_docs::BlockKind::Pdf { page } => {
                    value["kind"] = json!("pdf");
                    value["page"] = json!(page);
                }
                vault_docs::BlockKind::Docx { paragraph } => {
                    value["kind"] = json!("docx");
                    value["paragraph"] = json!(paragraph);
                }
            }
            value
        }).collect::<Vec<_>>(),
    })
}

fn blocks_from_checkpoint(value: &Value, text: &str) -> Vec<SourceBlock> {
    let Some(blocks) = value.get("blocks").and_then(|item| item.as_array()) else {
        return Vec::new();
    };
    blocks
        .iter()
        .filter_map(|block| {
            let kind = block.get("kind")?.as_str()?;
            let text_start = block.get("textStart")?.as_u64()? as usize;
            let text_end = block.get("textEnd")?.as_u64()? as usize;
            let (label, anchor) = match kind {
                "pdf" => {
                    let page = block.get("page")?.as_u64()? as u32;
                    if page == 0 {
                        return None;
                    }
                    (
                        format!("PDF 第 {page} 页"),
                        SourceAnchor::Pdf {
                            page_start: page,
                            page_end: page,
                            text_start,
                            text_end,
                        },
                    )
                }
                "docx" => {
                    let paragraph = block.get("paragraph")?.as_u64()? as u32;
                    if paragraph == 0 {
                        return None;
                    }
                    (
                        format!("DOCX 提取段 {paragraph} 段"),
                        SourceAnchor::Docx {
                            paragraph_start: paragraph,
                            paragraph_end: paragraph,
                            text_start,
                            text_end,
                        },
                    )
                }
                _ => return None,
            };
            let excerpt = snippet(&utf16_slice(text, text_start, text_end), 80);
            Some(SourceBlock {
                label,
                excerpt,
                anchor,
            })
        })
        .collect()
}

pub(crate) fn status_label(status: ImportStatus) -> &'static str {
    match status {
        ImportStatus::Pending => "排队中",
        ImportStatus::Parsing => "解析中",
        ImportStatus::NeedsReview => "待核对",
        ImportStatus::Committing => "入库中",
        ImportStatus::Completed => "已入库",
        ImportStatus::Failed => "失败",
        ImportStatus::Cancelled => "已取消",
        ImportStatus::Interrupted => "已中断",
    }
}

pub(crate) fn anchor_label(anchor: &SourceAnchor) -> String {
    match anchor {
        SourceAnchor::Pdf {
            page_start,
            page_end,
            text_start,
            text_end,
        } => {
            if page_start == page_end {
                format!("PDF 第 {page_start} 页 · 文本 [{text_start}, {text_end}]")
            } else {
                format!("PDF 第 {page_start}–{page_end} 页 · 文本 [{text_start}, {text_end}]")
            }
        }
        SourceAnchor::Docx {
            paragraph_start,
            paragraph_end,
            text_start,
            text_end,
        } => {
            if paragraph_start == paragraph_end {
                format!("DOCX 提取段 {paragraph_start} 段 · 文本 [{text_start}, {text_end}]")
            } else {
                format!(
                    "DOCX 提取段 {paragraph_start}–{paragraph_end} 段 · 文本 [{text_start}, {text_end}]"
                )
            }
        }
    }
}

pub(crate) fn review_ready(editor: &ReviewEditor) -> bool {
    !editor.regulation_name.trim().is_empty()
        && !editor.clauses.is_empty()
        && editor.clauses.iter().all(|clause| {
            !clause.article_number.trim().is_empty() && !clause.content.trim().is_empty()
        })
}

fn push_warning(editor: &mut ReviewEditor, warning: &str) {
    if editor.warnings.iter().all(|item| item != warning) && editor.warnings.len() < 100 {
        editor.warnings.push(warning.to_string());
    }
}

fn blank(value: &str) -> Option<String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

fn file_stem(file_name: &str) -> String {
    let lower = file_name.to_lowercase();
    if lower.ends_with(".docx") {
        return file_name[..file_name.len().saturating_sub(5)].to_string();
    }
    if lower.ends_with(".pdf") {
        return file_name[..file_name.len().saturating_sub(4)].to_string();
    }
    file_name.to_string()
}

fn sha256_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

fn snippet(text: &str, max: usize) -> String {
    let count = text.chars().count();
    if count <= max {
        return text.to_string();
    }
    let head: String = text.chars().take(max).collect();
    format!("{head}…")
}

fn utf16_slice(text: &str, start: usize, end: usize) -> String {
    let mut units = 0;
    let mut out = String::new();
    for ch in text.chars() {
        if units >= start && units < end {
            out.push(ch);
        }
        units += ch.len_utf16();
        if units >= end {
            break;
        }
    }
    out
}

fn ocr_tessdata_dir() -> PathBuf {
    default_ocr_dir()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::time::Duration;

    fn sandbox() -> std::path::PathBuf {
        std::env::set_var("COMPLIANCE_VAULT_TEST_MODE", "1");
        let path = std::env::temp_dir().join(format!(
            "cv-import-unit-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&path).unwrap();
        path
    }

    fn company(shell: &mut ShellModel, root: &std::path::Path) {
        shell.form.name = "乙公司".into();
        shell.form.industry = "制造业".into();
        shell.form.base_path = root.join("companies").to_string_lossy().into_owned();
        shell.submit_create().unwrap();
    }

    struct Hold {
        entered: Arc<AtomicBool>,
        release: Arc<AtomicBool>,
    }

    impl PageRecognizer for Hold {
        fn recognize(&self, _: &[u8], cancel: &AtomicBool) -> Result<String, OcrError> {
            self.entered.store(true, Ordering::SeqCst);
            while !self.release.load(Ordering::SeqCst) {
                if cancel.load(Ordering::SeqCst) {
                    return Err(OcrError {
                        code: "USER_CANCELED".into(),
                        message: "已取消 OCR 识别".into(),
                    });
                }
                std::thread::sleep(Duration::from_millis(5));
            }
            Ok("识别文本".into())
        }
    }

    #[test]
    fn second_png_is_rejected_as_ocr_busy_and_stale_commit_does_not_judge() {
        let root = sandbox();
        let mut shell = ShellModel::boot(&root).unwrap();
        company(&mut shell, &root);
        let bytes = vault_docs::simple_pdf("第一条 动火作业必须办理许可。\n第二条 应当检查现场。");
        let id = shell.import_bytes("消防.pdf", &bytes).unwrap();
        assert_eq!(shell.import_status_label(&id).as_deref(), Some("待核对"));
        assert_eq!(shell.stored_regulation_count(), 0);

        let session = shell.capture_session();
        shell
            .runtime
            .reinitialize_session(
                session.company_id.clone(),
                session.revision.saturating_add(1),
            )
            .unwrap();
        let error = shell.commit_import().unwrap_err();
        assert!(error.message.contains("企业会话已变化"));
        assert_eq!(shell.stored_regulation_count(), 0);
        assert_eq!(shell.import_status_label(&id).as_deref(), Some("待核对"));

        let entered = Arc::new(AtomicBool::new(false));
        let release = Arc::new(AtomicBool::new(false));
        let _guard = Release(Arc::clone(&release));
        shell.set_ocr_recognizer(Box::new(Hold {
            entered: Arc::clone(&entered),
            release: Arc::clone(&release),
        }));
        let png = include_bytes!("../../vault-docs/tests/fixtures/hello.png").to_vec();
        shell.submit_ocr(png.clone());
        let start = std::time::Instant::now();
        while !entered.load(Ordering::SeqCst) {
            assert!(start.elapsed() < Duration::from_secs(5), "OCR 没有开始");
            std::thread::sleep(Duration::from_millis(5));
        }
        shell.submit_ocr(png);
        let start = std::time::Instant::now();
        while shell
            .ocr_error()
            .is_none_or(|error| !error.contains("OCR_BUSY"))
        {
            shell.poll_ocr();
            assert!(
                start.elapsed() < Duration::from_secs(5),
                "没有收到 OCR_BUSY"
            );
            std::thread::sleep(Duration::from_millis(5));
        }
        let message = shell.ocr_error().unwrap();
        assert!(message.contains("离线 OCR 正在识别其他页面，请稍后重试"));
        release.store(true, Ordering::SeqCst);
    }

    struct Release(Arc<AtomicBool>);

    impl Drop for Release {
        fn drop(&mut self) {
            self.0.store(true, Ordering::SeqCst);
        }
    }
}
