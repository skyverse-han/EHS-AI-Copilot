//! 法规工作台的应用状态。录入、四态判定和检索都写在企业库里。
//! 关键词分数只表示文本重合。嵌入接口保持不可用。

use std::ops::Range;

use rusqlite::OptionalExtension;
#[cfg(test)]
use vault_compliance::batch_insert_articles;
use vault_compliance::ReasoningEngine;
use vault_compliance::{
    add_article_evidence, batch_update_article_status, classify_regulation, default_model_path,
    delete_article_evidence, delete_regulation_files, generate_reasoning_suggestion,
    get_articles_by_regulation_id, get_reasoning_logs_by_article, insert_article,
    insert_regulation_file, list_article_evidence, load_classification_categories, rank_by_keyword,
    search_articles, skip_reasoning_suggestion, update_article_content,
    update_article_non_compliance, update_article_note, update_article_status,
    update_reasoning_log_action, update_regulation_file, update_regulation_stats, EmbeddingModel,
    GenerateReasoningInput, IsCompliant, JudgmentMethod, NewArticleEvidence, NonComplianceDetail,
    RegulationArticle, RegulationFile, RegulationMetadataUpdate, SearchArticlesOptions,
};
use vault_risk::{create_remediation, parse_create_remediation, RiskDb};
use vault_session::AppError;

use crate::model::{SessionSnapshot, ShellModel};

pub const ARTICLE_ROW_HEIGHT: f32 = 32.0;
pub const COMPACT_MAX_WIDTH: f32 = 1099.0;
pub const SCORE_DISCLAIMER: &str = "关键词分数只表示文本重合，不是合规结论。";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ManualJudgment {
    Unassessed,
    Compliant,
    NonCompliant,
    NotApplicable,
}

impl ManualJudgment {
    pub fn label(self) -> &'static str {
        match self {
            Self::Unassessed => "未判定",
            Self::Compliant => "合规",
            Self::NonCompliant => "不合规",
            Self::NotApplicable => "不适用",
        }
    }

    fn is_compliant(self) -> IsCompliant {
        match self {
            Self::Unassessed => IsCompliant::Unassessed,
            Self::Compliant => IsCompliant::True,
            Self::NonCompliant => IsCompliant::False,
            Self::NotApplicable => IsCompliant::NotApplicable,
        }
    }

    fn from_article(value: IsCompliant) -> Self {
        match value {
            IsCompliant::True => Self::Compliant,
            IsCompliant::False => Self::NonCompliant,
            IsCompliant::NotApplicable => Self::NotApplicable,
            IsCompliant::Unassessed => Self::Unassessed,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CategoryChoice {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RegulationSummary {
    pub id: String,
    pub name: String,
    pub category_name: Option<String>,
    pub article_count: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReasoningLogLine {
    pub id: String,
    pub conclusion: String,
    pub user_action: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct SearchHit {
    pub article_id: String,
    pub regulation_file_id: String,
    pub regulation_name: String,
    pub article_number: String,
    pub snippet: String,
    pub score: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KeywordHit {
    pub article_id: String,
    pub regulation_file_id: String,
    pub article_number: String,
    pub regulation_name: String,
    pub score: i64,
    pub snippet: String,
}

impl KeywordHit {
    pub fn overlap_label(&self) -> String {
        format!("文本重合 {}%", self.score)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NavigationTicket {
    pub snapshot: SessionSnapshot,
    pub file_id: Option<String>,
    pub article_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct NonComplianceDraft {
    pub article_id: String,
    pub description: String,
    pub remediation_plan: String,
    pub responsible_person: String,
    pub deadline: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ArticleRow {
    pub id: String,
    pub number: String,
    pub content: String,
    pub judgment: ManualJudgment,
    pub description: Option<String>,
    pub notes: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ArticleFilter {
    All,
    Unassessed,
    Compliant,
    NonCompliant,
    NotApplicable,
}

pub(crate) struct ComplianceDesk {
    pub loaded_for: Option<String>,
    pub categories: Vec<CategoryChoice>,
    pub regulations: Vec<RegulationSummary>,
    pub selected_file_id: Option<String>,
    pub articles: Vec<ArticleRow>,
    pub selected_article_id: Option<String>,
    pub filter: ArticleFilter,
    pub regulation_name: String,
    pub category_id: String,
    pub article_number: String,
    pub article_content: String,
    pub search_query: String,
    pub search_hits: Vec<SearchHit>,
    pub keyword_hits: Vec<KeywordHit>,
    pub reasoning_lines: Vec<String>,
    pub reasoning_logs: Vec<ReasoningLogLine>,
    pub override_reason: String,
    pub override_compliant: bool,
    pub conclusion_absent: bool,
    pub requires_manual_review: bool,
    pub draft: Option<NonComplianceDraft>,
    pub article_scroll: f32,
    pub painted_scroll: f32,
    pub painted_viewport: f32,
    pub painted_ids: Vec<String>,
    pub embedding_available: bool,
    pub embedding_reason: String,
    pub embedding_code: Option<String>,
    pub selected_file_ids: Vec<String>,
    pub selected_article_ids: Vec<String>,
    pub metadata_open: bool,
    pub edit_name: String,
    pub edit_org: String,
    pub edit_publish: String,
    pub edit_effective: String,
    pub edit_category: String,
    pub article_edit: String,
    pub note_edit: String,
    pub evidence: Vec<vault_compliance::ArticleEvidence>,
    pub evidence_note: String,
    pub article_remediation_open: bool,
    pub article_rem_source_id: String,
    pub article_rem_title: String,
    pub article_rem_description: String,
    pub article_rem_person: String,
    pub article_rem_deadline: String,
    pub article_rem_plan: String,
    pub article_rem_actor: String,
}

impl Default for ComplianceDesk {
    fn default() -> Self {
        let embedding = EmbeddingModel::new(default_model_path(std::path::Path::new(".")));
        let capability = embedding.capability();
        Self {
            loaded_for: None,
            categories: Vec::new(),
            regulations: Vec::new(),
            selected_file_id: None,
            articles: Vec::new(),
            selected_article_id: None,
            filter: ArticleFilter::All,
            regulation_name: String::new(),
            category_id: String::new(),
            article_number: String::new(),
            article_content: String::new(),
            search_query: String::new(),
            search_hits: Vec::new(),
            keyword_hits: Vec::new(),
            reasoning_lines: Vec::new(),
            reasoning_logs: Vec::new(),
            override_reason: String::new(),
            override_compliant: true,
            conclusion_absent: true,
            requires_manual_review: true,
            draft: None,
            article_scroll: 0.0,
            painted_scroll: 0.0,
            painted_viewport: 0.0,
            painted_ids: Vec::new(),
            embedding_available: capability.available,
            embedding_reason: capability.reason,
            embedding_code: None,
            selected_file_ids: Vec::new(),
            selected_article_ids: Vec::new(),
            metadata_open: false,
            edit_name: String::new(),
            edit_org: String::new(),
            edit_publish: String::new(),
            edit_effective: String::new(),
            edit_category: String::new(),
            article_edit: String::new(),
            note_edit: String::new(),
            evidence: Vec::new(),
            evidence_note: String::new(),
            article_remediation_open: false,
            article_rem_source_id: String::new(),
            article_rem_title: String::new(),
            article_rem_description: String::new(),
            article_rem_person: String::new(),
            article_rem_deadline: String::new(),
            article_rem_plan: String::new(),
            article_rem_actor: String::new(),
        }
    }
}

pub fn visible_row_range(len: usize, scroll_offset: f32, viewport: f32) -> Range<usize> {
    if len == 0 || viewport <= 0.0 || !viewport.is_finite() || ARTICLE_ROW_HEIGHT <= 0.0 {
        return 0..0;
    }
    let first = (scroll_offset.max(0.0) / ARTICLE_ROW_HEIGHT).floor() as usize;
    let count = (viewport / ARTICLE_ROW_HEIGHT).ceil() as usize + 1;
    let start = first.min(len);
    let end = start.saturating_add(count).min(len);
    start..end
}

struct Snapshot {
    categories: Vec<CategoryChoice>,
    regulations: Vec<RegulationSummary>,
    articles: Vec<ArticleRow>,
}

impl ShellModel {
    pub fn ensure_compliance_loaded(&mut self) {
        let company_id = self.active_company().map(|company| company.id);
        if self.desk.loaded_for == company_id {
            return;
        }
        if company_id.is_none() {
            let embedding = embedding_notice();
            self.desk = ComplianceDesk {
                embedding_available: embedding.0,
                embedding_reason: embedding.1,
                ..ComplianceDesk::default()
            };
            self.release_vault_sync();
            return;
        }
        self.ensure_vault_sync();
        if let Err(error) = self.reload_compliance() {
            self.error = Some(error.message);
            self.desk.loaded_for = company_id;
        }
    }

    pub fn reload_compliance(&mut self) -> Result<(), AppError> {
        let company_id = self
            .active_company()
            .ok_or_else(|| {
                AppError::with_code("DB_NOT_READY", "数据库路径未设置，请先调用 setDBPath()")
            })?
            .id;
        let selected = self.desk.selected_file_id.clone();
        let snapshot = self.with_db(|conn| load_snapshot(conn, selected.as_deref()))?;
        let article_id = self.desk.selected_article_id.clone();
        self.desk.categories = snapshot.categories;
        self.desk.regulations = snapshot.regulations;
        let next_file = if self
            .desk
            .regulations
            .iter()
            .any(|file| Some(file.id.as_str()) == selected.as_deref())
        {
            selected.clone()
        } else {
            self.desk.regulations.first().map(|file| file.id.clone())
        };
        if next_file.as_deref() == selected.as_deref() {
            self.desk.articles = snapshot.articles;
        } else {
            self.desk.articles = self.with_db(|conn| load_articles(conn, next_file.as_deref()))?;
        }
        self.desk.selected_file_id = next_file;
        if !self
            .desk
            .articles
            .iter()
            .any(|article| Some(article.id.as_str()) == article_id.as_deref())
        {
            self.desk.selected_article_id = None;
            self.clear_keywords();
        }
        self.desk.loaded_for = Some(company_id);
        Ok(())
    }

    pub fn category_choices(&self) -> Vec<CategoryChoice> {
        self.desk.categories.clone()
    }

    pub fn regulations(&self) -> Vec<RegulationSummary> {
        self.desk.regulations.clone()
    }

    pub fn create_regulation(
        &mut self,
        name: &str,
        category_id: Option<&str>,
    ) -> Result<String, AppError> {
        let name = name.trim();
        if name.is_empty() {
            return Err(self.fail("请填写法规名称"));
        }
        let picked = category_id
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string);
        let id = uuid::Uuid::new_v4().to_string();
        let file_name = format!("{name}.docx");
        let regulation_name = name.to_string();
        self.with_db(|conn| {
            let (category_id, category_confidence, category_manually_set) = if let Some(category) =
                &picked
            {
                let found: Option<i64> = conn
                    .query_row("SELECT 1 FROM categories WHERE id = ?", [category], |row| {
                        row.get(0)
                    })
                    .optional()?;
                if found.is_none() {
                    return Err(vault_compliance::ComplianceError::new("分类不存在"));
                }
                (Some(category.clone()), None, true)
            } else {
                let categories = load_classification_categories(conn)?;
                let classified =
                    classify_regulation(&regulation_name, &file_name, &regulation_name, &categories);
                (
                    classified.category_id.clone(),
                    classified.stored_confidence(),
                    false,
                )
            };
            let file = RegulationFile {
                id: id.clone(),
                file_name: file_name.clone(),
                file_type: "docx".to_string(),
                upload_time: now_ms(),
                vault_file_path: None,
                regulation_name: regulation_name.clone(),
                publish_org: None,
                publish_date: None,
                effective_date: None,
                source_url: None,
                article_count: 0,
                category_id,
                category_confidence,
                category_manually_set,
                compliance_rate: 0.0,
                compliant_count: 0,
                non_compliant_count: 0,
                not_applicable_count: 0,
                unjudged_count: 0,
                auto_judged_count: 0,
                manual_judged_count: 0,
            };
            insert_regulation_file(conn, &file)?;
            update_regulation_stats(conn, &file.id)?;
            Ok(())
        })?;
        self.desk.selected_file_id = Some(id.clone());
        self.desk.selected_article_id = None;
        self.clear_keywords();
        self.desk.regulation_name.clear();
        self.desk.category_id.clear();
        self.desk.loaded_for = None;
        self.reload_compliance()?;
        self.error = None;
        Ok(id)
    }

    pub fn create_article(&mut self, number: &str, content: &str) -> Result<String, AppError> {
        let number = number.trim();
        let content = content.trim();
        if number.is_empty() || content.is_empty() {
            return Err(self.fail("请填写条款编号和内容"));
        }
        let Some(file_id) = self.desk.selected_file_id.clone() else {
            return Err(self.fail("请先录入并选择一部法规"));
        };
        let id = uuid::Uuid::new_v4().to_string();
        let article = RegulationArticle {
            id: id.clone(),
            regulation_file_id: file_id.clone(),
            article_number: number.to_string(),
            title: Some(number.to_string()),
            content: content.to_string(),
            content_hash: String::new(),
            source_anchor: None,
            is_compliant: IsCompliant::Unassessed,
            judgment_method: JudgmentMethod::PendingReview,
            judgment_time: None,
            judgment_confidence: None,
            notes: None,
            non_compliance_detail: None,
            reasoning_result: None,
            regulation_name: None,
        };
        self.with_db(|conn| {
            insert_article(conn, &article)?;
            update_regulation_stats(conn, &file_id)?;
            Ok(())
        })?;
        self.desk.article_number.clear();
        self.desk.article_content.clear();
        self.desk.selected_article_id = Some(id.clone());
        self.desk.article_edit = content.to_string();
        self.desk.note_edit.clear();
        self.desk.loaded_for = None;
        self.reload_compliance()?;
        self.refresh_keywords()?;
        let _ = self.reload_article_evidence();
        self.error = None;
        Ok(id)
    }

    pub fn judge(&mut self, article_id: &str, judgment: ManualJudgment) -> Result<(), AppError> {
        if !self
            .desk
            .articles
            .iter()
            .any(|article| article.id == article_id)
        {
            return Err(self.fail("条款不存在"));
        }
        self.desk.selected_article_id = Some(article_id.to_string());
        if judgment == ManualJudgment::NonCompliant {
            let existing = self
                .desk
                .articles
                .iter()
                .find(|article| article.id == article_id)
                .and_then(|article| article.description.clone())
                .unwrap_or_default();
            self.desk.draft = Some(NonComplianceDraft {
                article_id: article_id.to_string(),
                description: existing,
                remediation_plan: String::new(),
                responsible_person: String::new(),
                deadline: String::new(),
            });
            self.load_existing_detail(article_id)?;
            return Ok(());
        }
        self.desk.draft = None;
        self.write_status(article_id, judgment)?;
        self.schedule_current_vault_sync();
        self.refresh_keywords()?;
        self.error = None;
        Ok(())
    }

    pub fn non_compliance_open(&self) -> bool {
        self.desk.draft.is_some()
    }

    pub fn set_non_compliance_description(&mut self, text: &str) {
        if let Some(draft) = &mut self.desk.draft {
            draft.description = text.to_string();
        }
    }

    pub fn confirm_non_compliance(&mut self) -> Result<(), AppError> {
        let Some(draft) = self.desk.draft.clone() else {
            return Err(self.fail("没有待保存的不合规详情"));
        };
        if draft.description.trim().is_empty() {
            return Err(self.fail("请填写不合规情况描述"));
        }
        let detail = NonComplianceDetail {
            description: draft.description.trim().to_string(),
            remediation_plan: draft.remediation_plan.trim().to_string(),
            responsible_person: draft.responsible_person.trim().to_string(),
            deadline: draft.deadline.trim().to_string(),
        };
        let article_id = draft.article_id.clone();
        self.with_db(|conn| {
            update_article_status(
                conn,
                &article_id,
                IsCompliant::False,
                JudgmentMethod::Manual,
                None,
            )?;
            update_article_non_compliance(conn, &article_id, &detail)?;
            Ok(())
        })?;
        self.desk.draft = None;
        self.desk.selected_article_id = Some(article_id);
        self.desk.loaded_for = None;
        self.reload_compliance()?;
        self.schedule_current_vault_sync();
        self.refresh_keywords()?;
        self.error = None;
        Ok(())
    }

    pub fn cancel_non_compliance(&mut self) {
        self.desk.draft = None;
    }

    pub fn article_status_label(&self, article_id: &str) -> Option<&'static str> {
        self.desk
            .articles
            .iter()
            .find(|article| article.id == article_id)
            .map(|article| article.judgment.label())
    }

    pub fn non_compliance_description(&self, article_id: &str) -> Option<String> {
        self.desk
            .articles
            .iter()
            .find(|article| article.id == article_id)
            .and_then(|article| article.description.clone())
    }

    pub fn article_count(&self) -> usize {
        self.desk.articles.len()
    }

    pub fn article_id_at(&self, index: usize) -> Option<&str> {
        self.desk
            .articles
            .get(index)
            .map(|article| article.id.as_str())
    }

    pub fn set_search_query(&mut self, query: &str) {
        self.desk.search_query = query.to_string();
    }

    pub fn search(&mut self) -> Result<(), AppError> {
        let query = self.desk.search_query.trim().to_string();
        if query.is_empty() {
            return Err(self.fail("请输入检索词"));
        }
        let ticket = self.navigation_ticket();
        let hits = self.with_db(|conn| {
            let page = search_articles(
                conn,
                &query,
                &SearchArticlesOptions {
                    limit: Some(50),
                    page: Some(1),
                    ..SearchArticlesOptions::default()
                },
            )?;
            Ok(page
                .items
                .into_iter()
                .map(hit_from_result)
                .collect::<Vec<_>>())
        })?;
        if !self.commit_search(ticket, hits) {
            return Err(self.fail("企业会话已变化，已忽略旧请求结果"));
        }
        self.error = None;
        Ok(())
    }

    pub fn search_result_ids(&self) -> Vec<String> {
        self.desk
            .search_hits
            .iter()
            .map(|hit| hit.article_id.clone())
            .collect()
    }

    pub fn navigation_ticket(&self) -> NavigationTicket {
        NavigationTicket {
            snapshot: self.capture_session(),
            file_id: self.desk.selected_file_id.clone(),
            article_id: self.desk.selected_article_id.clone(),
        }
    }

    pub fn commit_search(&mut self, ticket: NavigationTicket, hits: Vec<SearchHit>) -> bool {
        if !self.ticket_still_current(&ticket) {
            return false;
        }
        self.desk.search_hits = hits;
        true
    }

    pub fn complete_navigation(
        &mut self,
        ticket: &NavigationTicket,
        file_id: &str,
        article_id: &str,
    ) -> Result<bool, AppError> {
        if !self.ticket_still_current(ticket) {
            return Ok(false);
        }
        if self.desk.selected_file_id.as_deref() != Some(file_id) {
            self.select_file(file_id)?;
        }
        self.select_article(article_id)?;
        Ok(true)
    }

    pub fn select_article(&mut self, article_id: &str) -> Result<(), AppError> {
        if !self
            .desk
            .articles
            .iter()
            .any(|article| article.id == article_id)
        {
            return Err(self.fail("条款不存在"));
        }
        self.desk.selected_article_id = Some(article_id.to_string());
        if let Some(article) = self.desk.articles.iter().find(|item| item.id == article_id) {
            self.desk.article_edit = article.content.clone();
            self.desk.note_edit = article.notes.clone().unwrap_or_default();
        }
        self.refresh_keywords()?;
        self.reload_article_evidence()?;
        self.reload_reasoning_logs()?;
        Ok(())
    }

    pub fn toggle_file_selection(&mut self, file_id: &str) {
        if let Some(index) = self
            .desk
            .selected_file_ids
            .iter()
            .position(|id| id == file_id)
        {
            self.desk.selected_file_ids.remove(index);
        } else {
            self.desk.selected_file_ids.push(file_id.to_string());
        }
    }

    pub fn toggle_article_selection(&mut self, article_id: &str) {
        if let Some(index) = self
            .desk
            .selected_article_ids
            .iter()
            .position(|id| id == article_id)
        {
            self.desk.selected_article_ids.remove(index);
        } else {
            self.desk.selected_article_ids.push(article_id.to_string());
        }
    }

    pub fn open_regulation_metadata(&mut self) -> Result<(), AppError> {
        let Some(file_id) = self.desk.selected_file_id.clone() else {
            return Err(self.fail("请先选择一部法规"));
        };
        let row = self.with_db(|conn| {
            conn.query_row(
                "SELECT regulation_name, publish_org, publish_date, effective_date, category_id
                 FROM regulation_files WHERE id = ?",
                [&file_id],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, Option<String>>(1)?,
                        row.get::<_, Option<String>>(2)?,
                        row.get::<_, Option<String>>(3)?,
                        row.get::<_, Option<String>>(4)?,
                    ))
                },
            )
            .map_err(|error| vault_compliance::ComplianceError::new(error.to_string()))
        })?;
        self.desk.edit_name = row.0;
        self.desk.edit_org = row.1.unwrap_or_default();
        self.desk.edit_publish = row.2.unwrap_or_default();
        self.desk.edit_effective = row.3.unwrap_or_default();
        self.desk.edit_category = row.4.unwrap_or_default();
        self.desk.metadata_open = true;
        Ok(())
    }

    pub fn save_regulation_metadata(&mut self) -> Result<(), AppError> {
        let Some(file_id) = self.desk.selected_file_id.clone() else {
            return Err(self.fail("请先选择一部法规"));
        };
        let name = self.desk.edit_name.trim().to_string();
        if name.is_empty() {
            return Err(self.fail("请填写法规名称"));
        }
        let category = self.desk.edit_category.trim().to_string();
        self.with_db(|conn| {
            update_regulation_file(
                conn,
                &RegulationMetadataUpdate {
                    id: file_id.clone(),
                    regulation_name: Some(name.clone()),
                    publish_org: Some(self.desk.edit_org.trim().to_string()),
                    publish_date: Some(self.desk.edit_publish.trim().to_string()),
                    effective_date: Some(self.desk.edit_effective.trim().to_string()),
                    category_id: Some(if category.is_empty() {
                        None
                    } else {
                        Some(category.clone())
                    }),
                },
            )
        })?;
        self.desk.metadata_open = false;
        self.desk.loaded_for = None;
        self.reload_compliance()?;
        self.error = None;
        Ok(())
    }

    pub fn delete_selected_regulations(&mut self) -> Result<usize, AppError> {
        let ids = if self.desk.selected_file_ids.is_empty() {
            self.desk
                .selected_file_id
                .clone()
                .into_iter()
                .collect::<Vec<_>>()
        } else {
            self.desk.selected_file_ids.clone()
        };
        if ids.is_empty() {
            return Err(self.fail("请先选择要删除的法规"));
        }
        if let Err(error) = self.with_db(|conn| delete_regulation_files(conn, &ids)) {
            self.error = Some(error.message.clone());
            return Err(error);
        }
        let count = ids.len();
        self.desk.selected_file_ids.clear();
        self.desk.selected_file_id = None;
        self.desk.selected_article_id = None;
        self.desk.loaded_for = None;
        self.reload_compliance()?;
        self.error = None;
        Ok(count)
    }

    pub fn save_selected_article_text(&mut self) -> Result<(), AppError> {
        let Some(article_id) = self.desk.selected_article_id.clone() else {
            return Err(self.fail("请先选择条款"));
        };
        let content = self.desk.article_edit.clone();
        self.with_db(|conn| update_article_content(conn, &article_id, &content))?;
        self.desk.loaded_for = None;
        self.reload_compliance()?;
        self.schedule_current_vault_sync();
        self.refresh_keywords()?;
        self.error = None;
        Ok(())
    }

    pub fn save_selected_article_note(&mut self) -> Result<(), AppError> {
        let Some(article_id) = self.desk.selected_article_id.clone() else {
            return Err(self.fail("请先选择条款"));
        };
        let notes = self.desk.note_edit.clone();
        self.with_db(|conn| update_article_note(conn, &article_id, &notes))?;
        self.desk.loaded_for = None;
        self.reload_compliance()?;
        self.error = None;
        Ok(())
    }

    pub fn batch_judge_selected(&mut self, judgment: ManualJudgment) -> Result<usize, AppError> {
        let ids = if self.desk.selected_article_ids.is_empty() {
            self.desk
                .selected_article_id
                .clone()
                .into_iter()
                .collect::<Vec<_>>()
        } else {
            self.desk.selected_article_ids.clone()
        };
        if ids.is_empty() {
            return Err(self.fail("请先选择条款"));
        }
        if judgment == ManualJudgment::NonCompliant {
            return Err(self.fail("批量不合规请逐条填写不合规详情"));
        }
        let updated = self.with_db(|conn| {
            batch_update_article_status(conn, &ids, judgment.is_compliant(), Some("manual"), None)
        })?;
        self.desk.selected_article_ids.clear();
        self.desk.loaded_for = None;
        self.reload_compliance()?;
        self.schedule_current_vault_sync();
        self.refresh_keywords()?;
        self.error = None;
        Ok(updated)
    }

    pub fn add_selected_article_evidence(&mut self, path: &std::path::Path) -> Result<(), AppError> {
        let Some(article_id) = self.desk.selected_article_id.clone() else {
            return Err(self.fail("请先选择条款"));
        };
        let company_id = self
            .active_company()
            .ok_or_else(|| {
                AppError::with_code("DB_NOT_READY", "数据库路径未设置，请先调用 setDBPath()")
            })?
            .id;
        let bytes = std::fs::read(path).map_err(|_| self.fail("无法读取附件"))?;
        let file_name = path
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("evidence.bin")
            .to_string();
        let note = self.desk.evidence_note.clone();
        {
            let db = self.runtime.vault_db()?;
            add_article_evidence(
                db,
                &company_id,
                NewArticleEvidence {
                    article_id: &article_id,
                    file_name: &file_name,
                    bytes: &bytes,
                    note: Some(note.as_str()),
                    mime_type: None,
                },
            )
            .map_err(|error| AppError::message(error.message))?;
        }
        self.desk.evidence_note.clear();
        self.reload_article_evidence()?;
        self.error = None;
        Ok(())
    }

    pub fn delete_article_evidence_item(&mut self, evidence_id: &str) -> Result<(), AppError> {
        let company_id = self
            .active_company()
            .ok_or_else(|| {
                AppError::with_code("DB_NOT_READY", "数据库路径未设置，请先调用 setDBPath()")
            })?
            .id;
        {
            let db = self.runtime.vault_db()?;
            delete_article_evidence(db, &company_id, evidence_id)
                .map_err(|error| AppError::message(error.message))?;
        }
        self.reload_article_evidence()?;
        Ok(())
    }

    fn reload_article_evidence(&mut self) -> Result<(), AppError> {
        let Some(article_id) = self.desk.selected_article_id.clone() else {
            self.desk.evidence.clear();
            return Ok(());
        };
        let Some(company) = self.active_company() else {
            self.desk.evidence.clear();
            return Ok(());
        };
        self.desk.evidence = self.with_db(|conn| {
            list_article_evidence(conn, &company.id, &article_id)
        })?;
        Ok(())
    }

    pub fn keyword_hits(&self) -> &[KeywordHit] {
        &self.desk.keyword_hits
    }

    pub fn reasoning_lines(&self) -> &[String] {
        &self.desk.reasoning_lines
    }

    pub fn reasoning_logs(&self) -> &[ReasoningLogLine] {
        &self.desk.reasoning_logs
    }

    pub fn adopt_selected_reasoning(&mut self, log_id: &str) -> Result<(), AppError> {
        self.adopt_suggestion(log_id)?;
        if let Some(article_id) = self.desk.selected_article_id.clone() {
            let _ = self.select_article(&article_id);
        }
        Ok(())
    }

    pub fn override_selected_reasoning(&mut self, log_id: &str) -> Result<(), AppError> {
        let reason = self.desk.override_reason.trim().to_string();
        if reason.is_empty() {
            return Err(self.fail("覆盖建议必须填写原因"));
        }
        let value = self.desk.override_compliant;
        self.with_db(|conn| {
            update_reasoning_log_action(conn, log_id, "overridden", Some(value), Some(reason.as_str()))
        })?;
        self.desk.override_reason.clear();
        self.reload_reasoning_logs()?;
        self.error = None;
        Ok(())
    }

    pub fn generate_selected_reasoning(&mut self) -> Result<String, AppError> {
        let Some(article_id) = self.desk.selected_article_id.clone() else {
            return Err(self.fail("请先选择条款"));
        };
        let company = self
            .active_company()
            .ok_or_else(|| self.fail("请先选择企业"))?;
        let _ = self.ensure_model_settings();
        let api_enabled = self.settings.draft.api_enabled;
        let model_id = {
            let name = self.settings.draft.api_model.trim();
            if name.is_empty() {
                None
            } else {
                Some(name.to_string())
            }
        };
        let model_response = if api_enabled {
            self.complete_configured_model(&reasoning_prompt(&article_id))
                .ok()
        } else {
            None
        };
        let generated = self.with_db(|conn| {
            generate_reasoning_suggestion(
                conn,
                &GenerateReasoningInput {
                    company_id: company.id.clone(),
                    article_id: article_id.clone(),
                    api_enabled,
                    model_id,
                    model_response,
                },
            )
        })?;
        self.reload_reasoning_logs()?;
        self.error = None;
        Ok(generated.log_id)
    }

    pub fn skip_selected_reasoning(&mut self, log_id: &str) -> Result<(), AppError> {
        self.with_db(|conn| skip_reasoning_suggestion(conn, log_id))?;
        self.reload_reasoning_logs()?;
        self.error = None;
        Ok(())
    }

    pub fn article_remediation_open(&self) -> bool {
        self.desk.article_remediation_open
    }

    pub fn open_article_remediation(&mut self) -> Result<(), AppError> {
        let Some(article_id) = self.desk.selected_article_id.clone() else {
            return Err(self.fail("请先选择不合规条款"));
        };
        let Some(article) = self
            .desk
            .articles
            .iter()
            .find(|article| article.id == article_id)
        else {
            return Err(self.fail("条款不存在"));
        };
        if article.judgment != ManualJudgment::NonCompliant {
            return Err(self.fail("请先选择不合规条款"));
        }
        self.desk.article_remediation_open = true;
        self.desk.article_rem_source_id = article_id;
        if self.desk.article_rem_title.trim().is_empty() {
            self.desk.article_rem_title = article.number.clone();
        }
        if self.desk.article_rem_description.trim().is_empty() {
            self.desk.article_rem_description = article
                .description
                .clone()
                .unwrap_or_else(|| article.content.clone());
        }
        self.error = None;
        Ok(())
    }

    pub fn close_article_remediation(&mut self) {
        self.clear_article_remediation();
    }

    pub fn create_article_remediation(&mut self) -> Result<String, AppError> {
        if !self.desk.article_remediation_open {
            self.open_article_remediation()?;
        }
        let company = self
            .active_company()
            .ok_or_else(|| self.fail("请先选择企业"))?;
        let source_id = self.desk.article_rem_source_id.clone();
        if source_id.is_empty() {
            return Err(self.fail("请先选择不合规条款"));
        }
        let input = parse_create_remediation(&serde_json::json!({
            "requestId": uuid::Uuid::new_v4().to_string(),
            "sourceKind": "article",
            "sourceId": source_id,
            "title": self.desk.article_rem_title,
            "description": self.desk.article_rem_description,
            "responsiblePerson": self.desk.article_rem_person,
            "deadline": self.desk.article_rem_deadline,
            "plan": self.desk.article_rem_plan,
            "actor": self.desk.article_rem_actor,
        }))
        .map_err(|error| self.fail(error.message))?;
        let db = RiskDb::open(std::path::Path::new(&company.data_path))
            .map_err(|error| self.fail(error.message))?;
        let order = create_remediation(&db, &company.id, input, now_ms())
            .map_err(|error| self.fail(error.message))?;
        self.clear_article_remediation();
        self.error = None;
        Ok(order.id)
    }

    fn clear_article_remediation(&mut self) {
        self.desk.article_remediation_open = false;
        self.desk.article_rem_source_id.clear();
        self.desk.article_rem_title.clear();
        self.desk.article_rem_description.clear();
        self.desk.article_rem_person.clear();
        self.desk.article_rem_deadline.clear();
        self.desk.article_rem_plan.clear();
        self.desk.article_rem_actor.clear();
    }

    pub(crate) fn ensure_vault_sync(&mut self) {
        let Some(company) = self.active_company() else {
            self.release_vault_sync();
            return;
        };
        let path = std::path::PathBuf::from(&company.data_path);
        let same = self
            .vault_sync
            .as_ref()
            .map(|sync| sync.data_path() == path.as_path())
            .unwrap_or(false);
        if same {
            return;
        }
        self.release_vault_sync();
        self.vault_sync = Some(vault_export::vault::DebouncedVaultSync::open(&path));
    }

    pub(crate) fn schedule_current_vault_sync(&mut self) {
        let Some(file_id) = self.desk.selected_file_id.clone() else {
            return;
        };
        self.ensure_vault_sync();
        if let Some(sync) = &self.vault_sync {
            let _ = vault_export::vault::schedule_vault_sync(sync, &file_id);
        }
    }

    pub(crate) fn release_vault_sync(&mut self) {
        if let Some(sync) = self.vault_sync.take() {
            let _ = sync.flush();
            sync.cancel();
        }
    }

    fn reload_reasoning_logs(&mut self) -> Result<(), AppError> {
        let Some(article_id) = self.desk.selected_article_id.clone() else {
            self.desk.reasoning_logs.clear();
            return Ok(());
        };
        let logs = self.with_db(|conn| get_reasoning_logs_by_article(conn, &article_id))?;
        self.desk.reasoning_logs = logs
            .into_iter()
            .map(|log| ReasoningLogLine {
                id: log.id,
                conclusion: log.conclusion.unwrap_or_else(|| "没有合规结论。需要人工判定。".into()),
                user_action: log.user_action,
            })
            .collect();
        Ok(())
    }

    pub fn conclusion_absent(&self) -> bool {
        self.desk.conclusion_absent && self.desk.requires_manual_review
    }

    pub fn score_disclaimer(&self) -> &'static str {
        SCORE_DISCLAIMER
    }

    pub fn embedding_available(&self) -> bool {
        self.desk.embedding_available
    }

    pub fn embedding_reason(&self) -> &str {
        &self.desk.embedding_reason
    }

    pub fn embedding_code(&self) -> Option<&str> {
        self.desk.embedding_code.as_deref()
    }

    pub fn probe_embedding(&mut self) {
        let model = EmbeddingModel::new(default_model_path(std::path::Path::new(".")));
        match model.get_embedding("条款") {
            Ok(_) => {
                self.desk.embedding_available = true;
                self.desk.embedding_code = None;
                self.desk.embedding_reason = "嵌入不应成功".to_string();
            }
            Err(error) => {
                self.desk.embedding_available = false;
                self.desk.embedding_code = error.code;
                self.desk.embedding_reason = error.message;
            }
        }
    }

    pub fn set_article_scroll(&mut self, scroll: f32) {
        self.desk.article_scroll = scroll.max(0.0);
    }

    pub fn visible_article_ids(&self, scroll: f32, viewport: f32) -> Vec<String> {
        let indexes = self.filtered_indexes();
        visible_row_range(indexes.len(), scroll, viewport)
            .filter_map(|position| {
                self.desk
                    .articles
                    .get(indexes[position])
                    .map(|article| article.id.clone())
            })
            .collect()
    }

    pub fn painted_article_ids(&self) -> &[String] {
        &self.desk.painted_ids
    }

    pub fn painted_scroll(&self) -> f32 {
        self.desk.painted_scroll
    }

    pub fn painted_viewport(&self) -> f32 {
        self.desk.painted_viewport
    }

    pub fn selected_article_id(&self) -> Option<&str> {
        self.desk.selected_article_id.as_deref()
    }

    pub(crate) fn note_painted(&mut self, scroll: f32, viewport: f32, ids: Vec<String>) {
        self.desk.painted_scroll = scroll;
        self.desk.painted_viewport = viewport;
        self.desk.painted_ids = ids;
    }

    pub(crate) fn filtered_indexes(&self) -> Vec<usize> {
        self.desk
            .articles
            .iter()
            .enumerate()
            .filter(|(_, article)| self.desk.filter.matches(article.judgment))
            .map(|(index, _)| index)
            .collect()
    }

    pub(crate) fn article_views(&self, range: Range<usize>) -> Vec<ArticleRow> {
        let indexes = self.filtered_indexes();
        range
            .filter_map(|position| {
                indexes
                    .get(position)
                    .and_then(|index| self.desk.articles.get(*index).cloned())
            })
            .collect()
    }

    pub(crate) fn status_counts(&self) -> [(ArticleFilter, &'static str, usize); 5] {
        let count = |filter: ArticleFilter| {
            self.desk
                .articles
                .iter()
                .filter(|article| filter.matches(article.judgment))
                .count()
        };
        [
            (ArticleFilter::All, "全部", self.desk.articles.len()),
            (
                ArticleFilter::Compliant,
                "合规",
                count(ArticleFilter::Compliant),
            ),
            (
                ArticleFilter::NonCompliant,
                "不合规",
                count(ArticleFilter::NonCompliant),
            ),
            (
                ArticleFilter::NotApplicable,
                "不适用",
                count(ArticleFilter::NotApplicable),
            ),
            (
                ArticleFilter::Unassessed,
                "未判定",
                count(ArticleFilter::Unassessed),
            ),
        ]
    }

    pub(crate) fn set_filter(&mut self, filter: ArticleFilter) {
        self.desk.filter = filter;
    }

    pub(crate) fn select_file(&mut self, file_id: &str) -> Result<(), AppError> {
        if !self.desk.regulations.iter().any(|file| file.id == file_id) {
            return Err(self.fail("法规不存在"));
        }
        self.desk.selected_file_id = Some(file_id.to_string());
        self.desk.selected_article_id = None;
        self.desk.draft = None;
        self.clear_article_remediation();
        self.clear_keywords();
        self.desk.articles = self.with_db(|conn| load_articles(conn, Some(file_id)))?;
        self.error = None;
        Ok(())
    }

    #[cfg(test)]
    pub(crate) fn insert_many_unassessed(&mut self, count: usize) -> Result<Vec<String>, AppError> {
        let Some(file_id) = self.desk.selected_file_id.clone() else {
            return Err(self.fail("请先录入并选择一部法规"));
        };
        let articles: Vec<RegulationArticle> = (0..count)
            .map(|index| RegulationArticle {
                id: format!("bulk-{index:04}"),
                regulation_file_id: file_id.clone(),
                article_number: format!("第{index}条"),
                title: Some(format!("第{index}条")),
                content: format!("条款正文 {index}"),
                content_hash: format!("bulk-{index:04}"),
                source_anchor: None,
                is_compliant: IsCompliant::Unassessed,
                judgment_method: JudgmentMethod::PendingReview,
                judgment_time: None,
                judgment_confidence: None,
                notes: None,
                non_compliance_detail: None,
                reasoning_result: None,
                regulation_name: None,
            })
            .collect();
        let ids = articles.iter().map(|article| article.id.clone()).collect();
        self.with_db(|conn| {
            batch_insert_articles(conn, &articles)?;
            update_regulation_stats(conn, &file_id)?;
            Ok(())
        })?;
        self.desk.loaded_for = None;
        self.reload_compliance()?;
        Ok(ids)
    }

    fn write_status(&mut self, article_id: &str, judgment: ManualJudgment) -> Result<(), AppError> {
        self.with_db(|conn| {
            update_article_status(
                conn,
                article_id,
                judgment.is_compliant(),
                JudgmentMethod::Manual,
                None,
            )?;
            Ok(())
        })?;
        self.desk.loaded_for = None;
        self.reload_compliance()?;
        Ok(())
    }

    fn load_existing_detail(&mut self, article_id: &str) -> Result<(), AppError> {
        let detail = self.with_db(|conn| {
            let article = vault_compliance::get_article_by_id(conn, article_id)?;
            Ok(article.and_then(|article| article.non_compliance_detail))
        })?;
        if let Some(draft) = &mut self.desk.draft {
            if draft.article_id == article_id {
                if let Some(detail) = detail {
                    draft.description = detail.description;
                    draft.remediation_plan = detail.remediation_plan;
                    draft.responsible_person = detail.responsible_person;
                    draft.deadline = detail.deadline;
                }
            }
        }
        Ok(())
    }

    fn refresh_keywords(&mut self) -> Result<(), AppError> {
        let Some(article_id) = self.desk.selected_article_id.clone() else {
            self.clear_keywords();
            return Ok(());
        };
        let panel = self.with_db(|conn| keyword_panel(conn, &article_id))?;
        self.desk.keyword_hits = panel.hits;
        self.desk.reasoning_lines = panel.lines;
        self.desk.conclusion_absent = panel.conclusion_absent;
        self.desk.requires_manual_review = panel.requires_manual_review;
        Ok(())
    }

    fn clear_keywords(&mut self) {
        self.desk.keyword_hits.clear();
        self.desk.reasoning_lines.clear();
        self.desk.reasoning_logs.clear();
        self.desk.conclusion_absent = true;
        self.desk.requires_manual_review = true;
    }

    fn ticket_still_current(&self, ticket: &NavigationTicket) -> bool {
        if self.accept_observed(&ticket.snapshot, ()).is_err() {
            return false;
        }
        self.desk.selected_file_id == ticket.file_id
            && self.desk.selected_article_id == ticket.article_id
    }

    pub(crate) fn with_db<T>(
        &self,
        work: impl FnOnce(&rusqlite::Connection) -> vault_compliance::Result<T>,
    ) -> Result<T, AppError> {
        self.runtime.with_connection(work)
    }

    fn fail(&mut self, message: impl Into<String>) -> AppError {
        let message = message.into();
        self.error = Some(message.clone());
        AppError::message(message)
    }
}

impl ArticleFilter {
    fn matches(self, judgment: ManualJudgment) -> bool {
        match self {
            Self::All => true,
            Self::Unassessed => judgment == ManualJudgment::Unassessed,
            Self::Compliant => judgment == ManualJudgment::Compliant,
            Self::NonCompliant => judgment == ManualJudgment::NonCompliant,
            Self::NotApplicable => judgment == ManualJudgment::NotApplicable,
        }
    }
}

fn embedding_notice() -> (bool, String) {
    let model = EmbeddingModel::new(default_model_path(std::path::Path::new(".")));
    let capability = model.capability();
    (capability.available, capability.reason)
}

fn reasoning_prompt(article_id: &str) -> String {
    format!(
        "Return JSON with candidateConclusion, citationArticleIds, evidenceIds, logicChain, missingInformation, and recommendedActions for article {article_id}."
    )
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

fn load_snapshot(
    conn: &rusqlite::Connection,
    file_id: Option<&str>,
) -> Result<Snapshot, vault_compliance::ComplianceError> {
    Ok(Snapshot {
        categories: load_categories(conn)?,
        regulations: load_regulations(conn)?,
        articles: load_articles(conn, file_id)?,
    })
}

fn load_categories(
    conn: &rusqlite::Connection,
) -> Result<Vec<CategoryChoice>, vault_compliance::ComplianceError> {
    let mut statement =
        conn.prepare("SELECT id, name FROM categories ORDER BY level, sort_order, name")?;
    let rows = statement.query_map([], |row| {
        Ok(CategoryChoice {
            id: row.get(0)?,
            name: row.get(1)?,
        })
    })?;
    rows.collect::<Result<Vec<_>, _>>().map_err(Into::into)
}

fn load_regulations(
    conn: &rusqlite::Connection,
) -> Result<Vec<RegulationSummary>, vault_compliance::ComplianceError> {
    let mut statement = conn.prepare(
        "SELECT f.id, f.regulation_name, c.name, f.article_count
         FROM regulation_files f
         LEFT JOIN categories c ON c.id = f.category_id
         ORDER BY f.upload_time, f.rowid",
    )?;
    let rows = statement.query_map([], |row| {
        Ok(RegulationSummary {
            id: row.get(0)?,
            name: row.get(1)?,
            category_name: row.get(2)?,
            article_count: row.get(3)?,
        })
    })?;
    rows.collect::<Result<Vec<_>, _>>().map_err(Into::into)
}

fn load_articles(
    conn: &rusqlite::Connection,
    file_id: Option<&str>,
) -> Result<Vec<ArticleRow>, vault_compliance::ComplianceError> {
    let Some(file_id) = file_id else {
        return Ok(Vec::new());
    };
    let articles = get_articles_by_regulation_id(conn, file_id)?;
    Ok(articles.into_iter().map(article_row).collect())
}

fn article_row(article: RegulationArticle) -> ArticleRow {
    ArticleRow {
        id: article.id,
        number: article.article_number,
        content: article.content,
        judgment: ManualJudgment::from_article(article.is_compliant),
        description: article
            .non_compliance_detail
            .map(|detail| detail.description),
        notes: article.notes,
    }
}

fn hit_from_result(result: vault_compliance::SearchArticleResult) -> SearchHit {
    SearchHit {
        article_id: result.article.id,
        regulation_file_id: result.regulation_file_id,
        regulation_name: result.regulation_name,
        article_number: result.article_number,
        snippet: snippet(&result.content, 80),
        score: result.score,
    }
}

struct KeywordPanel {
    hits: Vec<KeywordHit>,
    lines: Vec<String>,
    conclusion_absent: bool,
    requires_manual_review: bool,
}

fn keyword_panel(
    conn: &rusqlite::Connection,
    article_id: &str,
) -> Result<KeywordPanel, vault_compliance::ComplianceError> {
    let regulations = load_regulations(conn)?;
    let mut all = Vec::new();
    for file in &regulations {
        for mut article in get_articles_by_regulation_id(conn, &file.id)? {
            article.regulation_name = Some(file.name.clone());
            all.push(article);
        }
    }
    let Some(target) = all.iter().find(|article| article.id == article_id).cloned() else {
        return Ok(KeywordPanel {
            hits: Vec::new(),
            lines: Vec::new(),
            conclusion_absent: true,
            requires_manual_review: true,
        });
    };
    let candidates: Vec<RegulationArticle> = all
        .into_iter()
        .filter(|article| article.id != article_id)
        .collect();
    let ranked = rank_by_keyword(&target, &candidates);
    let hits = ranked
        .into_iter()
        .take(20)
        .map(|ranked| KeywordHit {
            article_id: ranked.article.id.clone(),
            regulation_file_id: ranked.article.regulation_file_id.clone(),
            article_number: ranked.article.article_number.clone(),
            regulation_name: ranked.article.regulation_name.clone().unwrap_or_default(),
            score: ranked.score,
            snippet: snippet(&ranked.article.content, 80),
        })
        .collect();
    let judged: Vec<RegulationArticle> = candidates
        .iter()
        .filter(|article| article.is_compliant != IsCompliant::Unassessed)
        .cloned()
        .collect();
    let result = ReasoningEngine.perform_reasoning(&target, &judged);
    Ok(KeywordPanel {
        hits,
        lines: result.logic_chain,
        conclusion_absent: result.conclusion.is_none(),
        requires_manual_review: result.requires_manual_review,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{drive_frame, Screen, ShellModel};
    use std::fs;
    use std::path::PathBuf;
    use std::sync::Once;

    fn enable_test_mode() {
        static ONCE: Once = Once::new();
        ONCE.call_once(|| std::env::set_var("COMPLIANCE_VAULT_TEST_MODE", "1"));
    }

    fn sandbox() -> PathBuf {
        enable_test_mode();
        let path = std::env::temp_dir().join(format!(
            "cv-desk-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&path).unwrap();
        path
    }

    fn ready_shell(root: &std::path::Path) -> ShellModel {
        let mut shell = ShellModel::boot(root).unwrap();
        shell.form.name = "甲公司".into();
        shell.form.base_path = root.join("companies").to_string_lossy().into_owned();
        shell.submit_create().unwrap();
        assert_eq!(shell.screen(), Screen::Ready);
        shell
    }

    #[test]
    fn thousands_of_articles_paint_only_the_visible_window() {
        let root = sandbox();
        let mut shell = ready_shell(&root);
        shell.create_regulation("台账", None).unwrap();
        let ids = shell.insert_many_unassessed(2000).unwrap();
        assert_eq!(shell.article_count(), 2000);
        assert_eq!(shell.article_id_at(0), Some(ids[0].as_str()));
        let narrow = visible_row_range(2000, 0.0, 400.0);
        assert!(narrow.len() < 20);
        assert_eq!(narrow.start, 0);
        let scrolled = visible_row_range(2000, 100.0 * ARTICLE_ROW_HEIGHT, 400.0);
        assert_eq!(scrolled.start, 100);
        assert!(scrolled.len() < 20);

        shell.set_article_scroll(0.0);
        drive_frame(&mut shell, 1280.0, 800.0);
        assert!(shell.painted_article_ids().len() < 80);
        assert!(!shell.painted_article_ids().is_empty());
        let start = (shell.painted_scroll() / ARTICLE_ROW_HEIGHT).floor() as usize;
        assert_eq!(
            shell.painted_article_ids()[0],
            shell.article_id_at(start).unwrap()
        );
        assert_eq!(
            shell.painted_article_ids(),
            shell
                .visible_article_ids(shell.painted_scroll(), shell.painted_viewport())
                .as_slice()
        );

        shell.set_article_scroll(100.0 * ARTICLE_ROW_HEIGHT);
        drive_frame(&mut shell, 1280.0, 800.0);
        let start = (shell.painted_scroll() / ARTICLE_ROW_HEIGHT).floor() as usize;
        assert_eq!(start, 100);
        assert_eq!(shell.painted_article_ids()[0], ids[100].as_str());
        assert_eq!(
            shell.painted_article_ids()[0],
            shell.article_id_at(100).unwrap()
        );
        assert!(shell.painted_article_ids().len() < 80);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn stale_session_drops_search_results() {
        let root = sandbox();
        let mut shell = ready_shell(&root);
        shell.create_regulation("安全生产法", None).unwrap();
        let article = shell
            .create_article("第一条", "动火作业必须办理许可")
            .unwrap();
        shell.set_search_query("动火");
        shell.search().unwrap();
        assert_eq!(shell.search_result_ids(), vec![article.clone()]);
        let ticket = shell.navigation_ticket();
        let session = shell.session();
        shell
            .runtime
            .reinitialize_session(session.company_id, session.revision + 1)
            .unwrap();
        let dropped = shell.commit_search(
            ticket,
            vec![SearchHit {
                article_id: "other".into(),
                regulation_file_id: "file".into(),
                regulation_name: "另一部".into(),
                article_number: "第九十九条".into(),
                snippet: "不应写入".into(),
                score: Some(1.0),
            }],
        );
        assert!(!dropped);
        assert_eq!(shell.search_result_ids(), vec![article]);
        fs::remove_dir_all(root).unwrap();
    }
}
