//! 法规版本与适用范围的应用状态。差异、复核和按基准日分类都调用 `vault-regulations`。

use vault_export::types::{RegulationScopeSnapshot as ExportScope, ScopeFile};
use vault_regulations::{
    get_regulation_version_change, get_regulation_version_comparison,
    get_regulation_version_overview, is_regulation_scope_date, link_regulation_versions,
    local_calendar_day, migrate_regulation_versions, preview_regulation_scope,
    preview_regulation_scope_on, regulation_scope_needs_reason, resolve_regulation_scope,
    resolve_regulation_scope_on, set_regulation_version_review, update_regulation_version_metadata,
    Disposition, LegalStatus, LinkRegulationVersionsInput, RegulationError, RegulationScopeEntry,
    RegulationScopeInput, RegulationScopePreview, RegulationVersionChange,
    RegulationVersionComparison, RegulationVersionComparisonDetail, RegulationVersionFile,
    RegulationVersionOverview, ReviewStatus, SetRegulationVersionReviewInput,
    UpdateRegulationVersionMetadataInput,
};
use vault_session::AppError;

use crate::model::ShellModel;

pub(crate) struct VersionsDesk {
    pub open: bool,
    pub older_file_id: String,
    pub newer_file_id: String,
    pub older_label: String,
    pub newer_label: String,
    pub comparison_id: String,
    pub filter: String,
    pub selected_change_id: String,
    pub review_note: String,
    pub editing_file_id: Option<String>,
    pub edit_label: String,
    pub edit_document_number: String,
    pub edit_jurisdiction: String,
    pub edit_legal_status: String,
    pub edit_expires_on: String,
    pub overview: Option<RegulationVersionOverview>,
    pub detail: Option<RegulationVersionComparisonDetail>,
    pub change: Option<vault_regulations::RegulationVersionChangeDetail>,
    pub error: Option<String>,
    pub notice: Option<String>,
    pub painted: Vec<String>,
    tables_ready: bool,
}

impl Default for VersionsDesk {
    fn default() -> Self {
        Self {
            open: false,
            older_file_id: String::new(),
            newer_file_id: String::new(),
            older_label: String::new(),
            newer_label: String::new(),
            comparison_id: String::new(),
            filter: "all".to_string(),
            selected_change_id: String::new(),
            review_note: String::new(),
            editing_file_id: None,
            edit_label: String::new(),
            edit_document_number: String::new(),
            edit_jurisdiction: String::new(),
            edit_legal_status: LegalStatus::Unknown.as_str().to_string(),
            edit_expires_on: String::new(),
            overview: None,
            detail: None,
            change: None,
            error: None,
            notice: None,
            painted: Vec::new(),
            tables_ready: false,
        }
    }
}

pub(crate) struct ScopeDesk {
    pub open: bool,
    pub for_report: bool,
    pub as_of: String,
    pub filter: String,
    pub reason: String,
    pub selected: Vec<String>,
    pub preview: Option<RegulationScopePreview>,
    pub clock_day: Option<String>,
    pub error: Option<String>,
    pub notice: Option<String>,
    pub painted: Vec<String>,
}

impl Default for ScopeDesk {
    fn default() -> Self {
        Self {
            open: false,
            for_report: false,
            as_of: String::new(),
            filter: String::new(),
            reason: String::new(),
            selected: Vec::new(),
            preview: None,
            clock_day: None,
            error: None,
            notice: None,
            painted: Vec::new(),
        }
    }
}

impl ShellModel {
    pub fn open_versions(&mut self) {
        self.versions.open = true;
        self.versions.error = None;
        let _ = self.reload_versions();
    }

    pub fn close_versions(&mut self) {
        self.versions.open = false;
    }

    pub fn versions_open(&self) -> bool {
        self.versions.open
    }

    pub fn version_files(&self) -> Vec<RegulationVersionFile> {
        self.versions
            .overview
            .as_ref()
            .map(|overview| overview.files.clone())
            .unwrap_or_default()
    }

    pub fn version_comparisons(&self) -> Vec<RegulationVersionComparison> {
        self.versions
            .overview
            .as_ref()
            .map(|overview| overview.comparisons.clone())
            .unwrap_or_default()
    }

    pub fn version_changes(&self) -> Vec<RegulationVersionChange> {
        self.versions
            .detail
            .as_ref()
            .map(|detail| detail.changes.clone())
            .unwrap_or_default()
    }

    pub fn visible_version_changes(&self) -> Vec<RegulationVersionChange> {
        let filter = self.versions.filter.as_str();
        self.version_changes()
            .into_iter()
            .filter(|change| change_matches(change, filter))
            .collect()
    }

    pub fn unchanged_count(&self) -> i64 {
        self.versions
            .detail
            .as_ref()
            .map(|detail| detail.comparison.unchanged_count)
            .unwrap_or(0)
    }

    pub fn version_change_id(&self, kind: &str) -> Option<String> {
        self.version_changes()
            .into_iter()
            .find(|change| change.kind.as_str() == kind)
            .map(|change| change.id)
    }

    pub fn select_version_change(&mut self, id: &str) -> Result<(), AppError> {
        self.versions.selected_change_id = id.to_string();
        self.load_selected_change()
    }

    pub fn set_review_note(&mut self, note: &str) {
        self.versions.review_note = note.to_string();
    }

    pub fn review_status(&self) -> Option<String> {
        self.versions
            .change
            .as_ref()
            .map(|detail| detail.change.status.as_str().to_string())
    }

    pub fn review_note_saved(&self) -> Option<String> {
        self.versions
            .change
            .as_ref()
            .map(|detail| detail.change.note.clone())
    }

    pub fn selected_before_content(&self) -> Vec<String> {
        self.versions
            .change
            .as_ref()
            .map(|detail| {
                detail
                    .before
                    .iter()
                    .map(|article| article.content.clone())
                    .collect()
            })
            .unwrap_or_default()
    }

    pub fn selected_after_content(&self) -> Vec<String> {
        self.versions
            .change
            .as_ref()
            .map(|detail| {
                detail
                    .after
                    .iter()
                    .map(|article| article.content.clone())
                    .collect()
            })
            .unwrap_or_default()
    }

    pub fn selected_impact_kinds(&self) -> Vec<String> {
        self.versions
            .change
            .as_ref()
            .map(|detail| {
                detail
                    .impacts
                    .iter()
                    .map(|impact| impact.kind.clone())
                    .collect()
            })
            .unwrap_or_default()
    }

    pub fn link_versions(
        &mut self,
        older_file_id: &str,
        newer_file_id: &str,
        older_label: &str,
        newer_label: &str,
    ) -> Result<(), AppError> {
        self.versions.older_file_id = older_file_id.to_string();
        self.versions.newer_file_id = newer_file_id.to_string();
        self.versions.older_label = older_label.to_string();
        self.versions.newer_label = newer_label.to_string();
        self.link_from_form()
    }

    pub fn begin_metadata_edit(&mut self, file_id: &str) {
        let Some(file) = self
            .version_files()
            .into_iter()
            .find(|file| file.id == file_id)
        else {
            return;
        };
        let Some(version) = file.version else {
            return;
        };
        self.versions.editing_file_id = Some(file_id.to_string());
        self.versions.edit_label = version.label;
        self.versions.edit_document_number = version.document_number.unwrap_or_default();
        self.versions.edit_jurisdiction = version.jurisdiction.unwrap_or_default();
        self.versions.edit_legal_status = version.legal_status.as_str().to_string();
        self.versions.edit_expires_on = version.expires_on.unwrap_or_default();
    }

    pub fn set_metadata_draft(
        &mut self,
        label: &str,
        document_number: &str,
        jurisdiction: &str,
        legal_status: &str,
        expires_on: &str,
    ) {
        self.versions.edit_label = label.to_string();
        self.versions.edit_document_number = document_number.to_string();
        self.versions.edit_jurisdiction = jurisdiction.to_string();
        self.versions.edit_legal_status = legal_status.to_string();
        self.versions.edit_expires_on = expires_on.to_string();
    }

    pub fn save_metadata_draft(&mut self) -> Result<(), AppError> {
        let Some(file_id) = self.versions.editing_file_id.clone() else {
            return Err(self.fail_versions(AppError::with_code(
                "INVALID_PARAMS",
                "请先选择要编辑的版本",
            )));
        };
        let legal_status =
            LegalStatus::parse(&self.versions.edit_legal_status).unwrap_or(LegalStatus::Unknown);
        let input = UpdateRegulationVersionMetadataInput {
            file_id,
            label: self.versions.edit_label.clone(),
            legal_status,
            expires_on: Some(self.versions.edit_expires_on.clone()),
            document_number: Some(self.versions.edit_document_number.clone()),
            jurisdiction: Some(self.versions.edit_jurisdiction.clone()),
        };
        let result = (|| {
            self.ensure_version_tables()?;
            let snapshot = self.capture_session();
            let updated = self.runtime.with_app(|conn| {
                update_regulation_version_metadata(conn, &input).map_err(regulation_error)
            })?;
            self.accept_observed(&snapshot, updated)
        })();
        match result {
            Ok(_) => {
                self.versions.editing_file_id = None;
                self.versions.error = None;
                self.error = None;
                self.versions.notice = Some("已保存版本资料。".to_string());
                self.reload_versions()?;
                Ok(())
            }
            Err(error) => Err(self.fail_versions(error)),
        }
    }

    pub fn version_document_number(&self, file_id: &str) -> Option<String> {
        self.version_files()
            .into_iter()
            .find(|file| file.id == file_id)
            .and_then(|file| file.version)
            .and_then(|version| version.document_number)
    }

    pub fn version_legal_status(&self, file_id: &str) -> Option<String> {
        self.version_files()
            .into_iter()
            .find(|file| file.id == file_id)
            .and_then(|file| file.version)
            .map(|version| version.legal_status.as_str().to_string())
    }

    pub fn open_version_article(
        &mut self,
        file_id: &str,
        article_id: Option<&str>,
    ) -> Result<(), AppError> {
        self.select_file(file_id)?;
        if let Some(article_id) = article_id {
            self.select_article(article_id)?;
        }
        Ok(())
    }

    pub fn mark_selected_reviewed(&mut self) -> Result<(), AppError> {
        self.set_review(ReviewStatus::Reviewed)
    }

    pub fn mark_selected_pending(&mut self) -> Result<(), AppError> {
        self.set_review(ReviewStatus::Pending)
    }

    pub fn painted_version_lines(&self) -> &[String] {
        &self.versions.painted
    }

    pub fn open_scope_dialog(&mut self) {
        self.open_scope(false);
    }

    pub fn open_scope_for_report(&mut self) {
        self.open_scope(true);
    }

    pub fn close_scope(&mut self) {
        self.scope.open = false;
    }

    pub fn scope_open(&self) -> bool {
        self.scope.open
    }

    pub fn scope_for_report(&self) -> bool {
        self.scope.for_report
    }

    /// 测试把“今天”固定住，分类仍走 `preview_regulation_scope_on`。
    pub fn set_scope_clock_day(&mut self, day: &str) {
        self.scope.clock_day = Some(day.to_string());
    }

    pub fn set_scope_as_of(&mut self, as_of: &str) -> Result<(), AppError> {
        self.scope.as_of = as_of.to_string();
        self.scope.reason.clear();
        self.refresh_scope()
    }

    pub fn set_scope_reason(&mut self, reason: &str) {
        self.scope.reason = reason.to_string();
    }

    pub fn toggle_scope_file(&mut self, file_id: &str, checked: bool) {
        if checked {
            if !self.scope.selected.iter().any(|id| id == file_id) {
                self.scope.selected.push(file_id.to_string());
            }
        } else {
            self.scope.selected.retain(|id| id != file_id);
        }
    }

    pub fn scope_file_id_by_title(&self, title: &str) -> Option<String> {
        self.scope.preview.as_ref().and_then(|preview| {
            preview
                .entries
                .iter()
                .find(|entry| entry.title == title)
                .map(|entry| entry.file_id.clone())
        })
    }

    pub fn scope_disposition(&self, file_id: &str) -> Option<String> {
        self.scope_entry(file_id)
            .map(|entry| entry.disposition.as_str().to_string())
    }

    pub fn scope_explanation(&self, file_id: &str) -> Option<String> {
        self.scope_entry(file_id)
            .map(|entry| entry.explanation.clone())
    }

    pub fn scope_summary_line(&self) -> String {
        let counts = scope_counts(
            self.scope
                .preview
                .as_ref()
                .map(|preview| preview.entries.as_slice())
                .unwrap_or(&[]),
        );
        format!(
            "尚未生效 {} · 已废止 {} · 日期矛盾需确认 {}",
            counts.not_yet_effective, counts.repealed, counts.date_conflict
        )
    }

    pub fn scope_can_confirm(&self) -> bool {
        let Some(preview) = &self.scope.preview else {
            return false;
        };
        if preview.as_of != self.scope.as_of.trim() {
            return false;
        }
        if self.scope_needs_reason() && self.scope.reason.trim().is_empty() {
            return false;
        }
        true
    }

    pub fn scope_needs_reason(&self) -> bool {
        let Some(preview) = &self.scope.preview else {
            return false;
        };
        let chosen = preview
            .entries
            .iter()
            .filter(|entry| self.scope.selected.iter().any(|id| id == &entry.file_id))
            .cloned()
            .collect::<Vec<_>>();
        regulation_scope_needs_reason(&chosen)
    }

    pub fn scope_selected_count(&self) -> usize {
        let Some(preview) = &self.scope.preview else {
            return 0;
        };
        preview
            .entries
            .iter()
            .filter(|entry| self.scope.selected.iter().any(|id| id == &entry.file_id))
            .count()
    }

    pub fn confirm_scope(&mut self) -> Result<(), AppError> {
        let result = self.confirm_scope_inner();
        match result {
            Ok(()) => Ok(()),
            Err(error) => Err(self.fail_scope(error)),
        }
    }

    pub fn scope_error(&self) -> Option<&str> {
        self.scope.error.as_deref()
    }

    pub fn painted_scope_lines(&self) -> &[String] {
        &self.scope.painted
    }

    pub fn set_regulation_dates(
        &mut self,
        file_id: &str,
        publish_date: Option<&str>,
        effective_date: Option<&str>,
    ) -> Result<(), AppError> {
        let file_id = file_id.to_string();
        let publish = blank(publish_date);
        let effective = blank(effective_date);
        let changed = self.runtime.with_app(|conn| {
            conn.execute(
                "UPDATE regulation_files SET publish_date = ?1, effective_date = ?2 WHERE id = ?3",
                rusqlite::params![publish, effective, file_id],
            )
            .map_err(|error| AppError::with_code("DB_NOT_READY", error.to_string()))
        })?;
        if changed == 0 {
            return Err(AppError::with_code("FILE_NOT_FOUND", "法规文件不存在"));
        }
        Ok(())
    }

    pub(crate) fn scope_rows(&self) -> Vec<ScopeRow> {
        let Some(preview) = &self.scope.preview else {
            return Vec::new();
        };
        preview
            .entries
            .iter()
            .map(|entry| ScopeRow::from_entry(entry, &self.scope.selected))
            .collect()
    }

    pub(crate) fn scope_should_refresh(&self) -> bool {
        if !self.scope.open || !is_regulation_scope_date(self.scope.as_of.trim()) {
            return false;
        }
        match &self.scope.preview {
            Some(preview) => preview.as_of != self.scope.as_of.trim(),
            None => true,
        }
    }

    pub(crate) fn note_invalid_scope_date(&mut self) {
        let text = self.scope.as_of.trim();
        if text.is_empty() || is_regulation_scope_date(text) {
            return;
        }
        self.scope.preview = None;
        if text.len() >= 8 {
            self.scope.error = Some("基准日应为有效的 YYYY-MM-DD".to_string());
        }
    }

    fn open_scope(&mut self, for_report: bool) {
        self.scope.open = true;
        self.scope.for_report = for_report;
        self.scope.as_of = self
            .scope
            .clock_day
            .clone()
            .unwrap_or_else(local_calendar_day);
        self.scope.filter.clear();
        self.scope.reason.clear();
        self.scope.selected.clear();
        self.scope.preview = None;
        self.scope.error = None;
        self.scope.notice = None;
    }

    fn confirm_scope_inner(&mut self) -> Result<(), AppError> {
        self.ensure_version_tables()?;
        let preview = self
            .scope
            .preview
            .clone()
            .ok_or_else(|| AppError::with_code("INVALID_PARAMS", "请先按日期读取法规范围"))?;
        if preview.as_of != self.scope.as_of.trim() {
            return Err(AppError::with_code(
                "INVALID_PARAMS",
                "法规目录或日期已变化，请重新确认范围",
            ));
        }
        let file_ids = preview
            .entries
            .iter()
            .filter(|entry| self.scope.selected.iter().any(|id| id == &entry.file_id))
            .map(|entry| entry.file_id.clone())
            .collect::<Vec<_>>();
        let reason = {
            let text = self.scope.reason.trim();
            if text.is_empty() {
                None
            } else {
                Some(text.to_string())
            }
        };
        let input = RegulationScopeInput {
            as_of: preview.as_of.clone(),
            file_ids,
            revision: preview.revision.clone(),
            reason,
        };
        let path = self.company_path()?;
        let clock = self.scope.clock_day.clone();
        let for_report = self.scope.for_report;
        let snapshot = self.capture_session();
        let resolved = self.runtime.with_app(|conn| {
            let result = if let Some(day) = clock.as_deref() {
                resolve_regulation_scope_on(conn, &path, &input, day)
            } else {
                resolve_regulation_scope(conn, &path, &input)
            };
            result.map_err(regulation_error)
        })?;
        self.accept_observed(&snapshot, ())?;
        let export_scope = export_scope(&resolved);
        self.scope.error = None;
        self.error = None;
        if for_report {
            self.generate_enterprise_report_with_scope(export_scope)?;
        } else {
            self.scope.notice = Some("已确认法规依据。".to_string());
        }
        self.scope.open = false;
        Ok(())
    }

    fn refresh_scope(&mut self) -> Result<(), AppError> {
        let as_of = self.scope.as_of.trim().to_string();
        if !is_regulation_scope_date(&as_of) {
            self.scope.preview = None;
            return Err(self.fail_scope(AppError::with_code(
                "INVALID_PARAMS",
                "基准日应为有效的 YYYY-MM-DD",
            )));
        }
        let result = (|| {
            self.ensure_version_tables()?;
            let path = self.company_path()?;
            let clock = self.scope.clock_day.clone();
            let snapshot = self.capture_session();
            let preview = self.runtime.with_app(|conn| {
                let result = if let Some(day) = clock.as_deref() {
                    preview_regulation_scope_on(conn, &path, &as_of, day)
                } else {
                    preview_regulation_scope(conn, &path, &as_of)
                };
                result.map_err(regulation_error)
            })?;
            self.accept_observed(&snapshot, preview)
        })();
        match result {
            Ok(preview) => {
                self.scope.selected = preview
                    .entries
                    .iter()
                    .filter(|entry| entry.disposition == Disposition::Recommended)
                    .map(|entry| entry.file_id.clone())
                    .collect();
                self.scope.preview = Some(preview);
                self.scope.reason.clear();
                self.scope.error = None;
                self.error = None;
                Ok(())
            }
            Err(error) => Err(self.fail_scope(error)),
        }
    }

    fn link_from_form(&mut self) -> Result<(), AppError> {
        if self.versions.older_file_id.trim().is_empty()
            || self.versions.newer_file_id.trim().is_empty()
            || self.versions.older_file_id == self.versions.newer_file_id
        {
            return Err(self.fail_versions(AppError::with_code(
                "INVALID_PARAMS",
                "请选择两份不同的法规",
            )));
        }
        let input = LinkRegulationVersionsInput {
            older_file_id: self.versions.older_file_id.trim().to_string(),
            newer_file_id: self.versions.newer_file_id.trim().to_string(),
            older_label: Some(self.versions.older_label.clone()),
            newer_label: Some(self.versions.newer_label.clone()),
        };
        let result = (|| {
            self.ensure_version_tables()?;
            let snapshot = self.capture_session();
            let comparison = self.runtime.with_app_mut(|conn| {
                link_regulation_versions(conn, &input).map_err(regulation_error)
            })?;
            self.accept_observed(&snapshot, comparison)
        })();
        match result {
            Ok(comparison) => {
                self.versions.comparison_id = comparison.id;
                self.versions.older_file_id.clear();
                self.versions.newer_file_id.clear();
                self.versions.older_label.clear();
                self.versions.newer_label.clear();
                self.versions.selected_change_id.clear();
                self.versions.error = None;
                self.error = None;
                self.versions.notice = Some("已关联版本，可逐条复核差异。".to_string());
                self.reload_versions()?;
                Ok(())
            }
            Err(error) => Err(self.fail_versions(error)),
        }
    }

    fn set_review(&mut self, status: ReviewStatus) -> Result<(), AppError> {
        let change_id = self.versions.selected_change_id.clone();
        if change_id.is_empty() {
            return Err(
                self.fail_versions(AppError::with_code("INVALID_PARAMS", "请先选择一条差异"))
            );
        }
        let input = SetRegulationVersionReviewInput {
            change_id,
            status,
            note: self.versions.review_note.clone(),
        };
        let result = (|| {
            self.ensure_version_tables()?;
            let snapshot = self.capture_session();
            let updated = self.runtime.with_app(|conn| {
                set_regulation_version_review(conn, &input).map_err(regulation_error)
            })?;
            self.accept_observed(&snapshot, updated)
        })();
        match result {
            Ok(updated) => {
                self.versions.review_note = updated.note.clone();
                self.versions.error = None;
                self.error = None;
                self.versions.notice = Some(if status == ReviewStatus::Reviewed {
                    "已保存复核。".to_string()
                } else {
                    "已改回待复核。".to_string()
                });
                self.reload_versions()?;
                Ok(())
            }
            Err(error) => Err(self.fail_versions(error)),
        }
    }

    fn reload_versions(&mut self) -> Result<(), AppError> {
        let result = (|| {
            self.ensure_version_tables()?;
            let snapshot = self.capture_session();
            let overview = self
                .runtime
                .with_app(|conn| get_regulation_version_overview(conn).map_err(regulation_error))?;
            self.accept_observed(&snapshot, overview)
        })();
        let overview = match result {
            Ok(overview) => overview,
            Err(error) => return Err(self.fail_versions(error)),
        };
        if !overview
            .comparisons
            .iter()
            .any(|item| item.id == self.versions.comparison_id)
        {
            self.versions.comparison_id = overview
                .comparisons
                .first()
                .map(|item| item.id.clone())
                .unwrap_or_default();
            self.versions.selected_change_id.clear();
        }
        self.versions.overview = Some(overview);
        self.load_comparison()?;
        Ok(())
    }

    pub(crate) fn ensure_visible_change(&mut self) {
        let visible = self.visible_version_changes();
        if visible
            .iter()
            .any(|change| change.id == self.versions.selected_change_id)
        {
            return;
        }
        match visible.first() {
            Some(change) => {
                let id = change.id.clone();
                let _ = self.select_version_change(&id);
            }
            None => {
                self.versions.selected_change_id.clear();
                self.versions.change = None;
                self.versions.review_note.clear();
            }
        }
    }

    pub(crate) fn reload_after_comparison(&mut self) -> Result<(), AppError> {
        self.load_comparison()
    }

    fn load_comparison(&mut self) -> Result<(), AppError> {
        let id = self.versions.comparison_id.clone();
        if id.is_empty() {
            self.versions.detail = None;
            self.versions.change = None;
            return Ok(());
        }
        let result = (|| {
            let snapshot = self.capture_session();
            let detail = self.runtime.with_app(|conn| {
                get_regulation_version_comparison(conn, &id).map_err(regulation_error)
            })?;
            self.accept_observed(&snapshot, detail)
        })();
        let detail = match result {
            Ok(detail) => detail,
            Err(error) => return Err(self.fail_versions(error)),
        };
        let visible = detail
            .changes
            .iter()
            .filter(|change| change_matches(change, &self.versions.filter))
            .map(|change| change.id.clone())
            .collect::<Vec<_>>();
        if !visible
            .iter()
            .any(|id| id == &self.versions.selected_change_id)
        {
            self.versions.selected_change_id = visible.first().cloned().unwrap_or_default();
        }
        self.versions.detail = Some(detail);
        self.load_selected_change()
    }

    fn load_selected_change(&mut self) -> Result<(), AppError> {
        let id = self.versions.selected_change_id.clone();
        if id.is_empty() {
            self.versions.change = None;
            self.versions.review_note.clear();
            return Ok(());
        }
        let result = (|| {
            let snapshot = self.capture_session();
            let detail = self.runtime.with_app(|conn| {
                get_regulation_version_change(conn, &id).map_err(regulation_error)
            })?;
            self.accept_observed(&snapshot, detail)
        })();
        match result {
            Ok(detail) => {
                self.versions.review_note = detail.change.note.clone();
                self.versions.change = Some(detail);
                self.versions.error = None;
                Ok(())
            }
            Err(error) => Err(self.fail_versions(error)),
        }
    }

    fn ensure_version_tables(&mut self) -> Result<(), AppError> {
        if self.versions.tables_ready {
            return Ok(());
        }
        self.runtime
            .with_app(|conn| migrate_regulation_versions(conn).map_err(regulation_error))?;
        self.versions.tables_ready = true;
        Ok(())
    }

    fn company_path(&self) -> Result<String, AppError> {
        self.runtime
            .db_data_path()
            .map(|path| path.to_string_lossy().into_owned())
            .ok_or_else(|| {
                AppError::with_code("DB_NOT_READY", "数据库路径未设置，请先调用 setDBPath()")
            })
    }

    fn scope_entry(&self, file_id: &str) -> Option<RegulationScopeEntry> {
        self.scope.preview.as_ref().and_then(|preview| {
            preview
                .entries
                .iter()
                .find(|entry| entry.file_id == file_id)
                .cloned()
        })
    }

    fn fail_versions(&mut self, error: AppError) -> AppError {
        self.versions.error = Some(error.message.clone());
        self.versions.notice = None;
        self.error = Some(error.message.clone());
        error
    }

    fn fail_scope(&mut self, error: AppError) -> AppError {
        self.scope.error = Some(error.message.clone());
        self.scope.notice = None;
        self.error = Some(error.message.clone());
        error
    }
}

#[derive(Clone)]
pub(crate) struct ScopeRow {
    pub file_id: String,
    pub title: String,
    pub label: Option<String>,
    pub document_number: Option<String>,
    pub jurisdiction: Option<String>,
    pub effective_date: Option<String>,
    pub expires_on: Option<String>,
    pub disposition_label: String,
    pub explanation: String,
    pub legal_status_label: Option<String>,
    pub date_conflict: bool,
    pub checked: bool,
}

impl ScopeRow {
    fn from_entry(entry: &RegulationScopeEntry, selected: &[String]) -> Self {
        let date_conflict = entry.disposition == Disposition::NeedsConfirmation
            && (entry.explanation.contains("矛盾") || entry.explanation.contains("不一致"));
        Self {
            file_id: entry.file_id.clone(),
            title: entry.title.clone(),
            label: entry.label.clone(),
            document_number: entry.document_number.clone(),
            jurisdiction: entry.jurisdiction.clone(),
            effective_date: entry.effective_date.clone(),
            expires_on: entry.expires_on.clone(),
            disposition_label: entry.disposition.label().to_string(),
            explanation: entry.explanation.clone(),
            legal_status_label: entry.legal_status.map(|status| status.label().to_string()),
            date_conflict,
            checked: selected.iter().any(|id| id == &entry.file_id),
        }
    }
}

struct ScopeCounts {
    not_yet_effective: usize,
    repealed: usize,
    date_conflict: usize,
}

fn scope_counts(entries: &[RegulationScopeEntry]) -> ScopeCounts {
    let mut counts = ScopeCounts {
        not_yet_effective: 0,
        repealed: 0,
        date_conflict: 0,
    };
    for entry in entries {
        let not_yet = entry.legal_status == Some(LegalStatus::NotYetEffective)
            || entry.explanation.contains("尚未生效");
        let repealed =
            entry.legal_status == Some(LegalStatus::Repealed) || entry.explanation.contains("废止");
        let conflict = entry.disposition == Disposition::NeedsConfirmation
            && (entry.explanation.contains("矛盾") || entry.explanation.contains("不一致"));
        if not_yet {
            counts.not_yet_effective += 1;
        }
        if repealed {
            counts.repealed += 1;
        }
        if conflict {
            counts.date_conflict += 1;
        }
    }
    counts
}

fn change_matches(change: &RegulationVersionChange, filter: &str) -> bool {
    match filter {
        "" | "all" => true,
        "pending" => change.status == ReviewStatus::Pending,
        "reviewed" => change.status == ReviewStatus::Reviewed,
        other => change.kind.as_str() == other,
    }
}

fn export_scope(scope: &vault_regulations::RegulationScopeSnapshot) -> ExportScope {
    ExportScope {
        as_of: scope.as_of.clone(),
        reason: scope.reason.clone(),
        files: scope
            .files
            .iter()
            .map(|file| ScopeFile {
                title: file.title.clone(),
                label: file.label.clone(),
                document_number: file.document_number.clone(),
                publish_date: file.publish_date.clone(),
                effective_date: file.effective_date.clone(),
                expires_on: file.expires_on.clone(),
                legal_status: file.legal_status.map(|status| status.as_str().to_string()),
                jurisdiction: file.jurisdiction.clone(),
                file_id: file.file_id.clone(),
                explanation: file.explanation.clone(),
            })
            .collect(),
    }
}

fn regulation_error(error: RegulationError) -> AppError {
    AppError::with_code(error.code.as_str(), error.message)
}

fn blank(value: Option<&str>) -> Option<String> {
    value
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(str::to_string)
}

pub(crate) fn pair_already_linked(
    older: &str,
    newer: &str,
    comparisons: &[RegulationVersionComparison],
) -> bool {
    !older.is_empty()
        && !newer.is_empty()
        && comparisons
            .iter()
            .any(|item| item.older_file_id == older && item.newer_file_id == newer)
}
