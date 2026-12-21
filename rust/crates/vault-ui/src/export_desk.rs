//! 报告、Excel、Vault 与备份。生成和路径规则都调用 `vault-export`，这里不另写一套。

use std::path::{Path, PathBuf};

use vault_export::backup::{self, RestoreOptions};
use vault_export::compliance::suggestion_counts_in_evaluation;
use vault_export::excel::{
    generate_all_files_with_clauses_excel, generate_excel_buffer, generate_import_template,
    generate_inventory_excel, import_excel_template,
};
use vault_export::path_security::{
    is_within, validate_and_create_dir, validate_secure_file_path, validate_secure_path,
    PathValidationOptions, INVALID_PATH, PATH_OUTSIDE_ALLOWED, PATH_TRAVERSAL,
};
use vault_export::report::{
    adopt_reasoning_suggestion, build_compliance_report_snapshot, ReportBuildInput, ReportKind,
};
use vault_export::types::{EnterpriseInfo, RegulationScopeSnapshot};
use vault_export::vault::{get_vault_report_relative_path, SqliteVaultSource, VaultSync};
use vault_session::{AppError, CompanyInfo};

use crate::model::ShellModel;
use crate::report_md::{parse_report_markdown, ReportBlock};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExportPane {
    Closed,
    Report,
    Excel,
    Vault,
    Backup,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SavedReport {
    pub id: String,
    pub title: String,
    pub kind: String,
    pub content: String,
    pub generated_time: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SuggestionLine {
    pub log_id: String,
    pub label: String,
    pub counts: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum GeneratedKind {
    Single,
    Enterprise,
}

pub(crate) struct ExportDesk {
    pub pane: ExportPane,
    pub reports: Vec<SavedReport>,
    pub active_id: Option<String>,
    pub blocks: Vec<ReportBlock>,
    pub suggestions: Vec<SuggestionLine>,
    last_kind: Option<GeneratedKind>,
    pub path_input: String,
    pub path_explicit: bool,
    pub vault_input: String,
    pub vault_explicit: bool,
    pub restore_archive: String,
    pub restore_target: String,
    pub notice: Option<String>,
    pub confirm_delete: bool,
    pub painted: Vec<String>,
}

impl Default for ExportDesk {
    fn default() -> Self {
        Self {
            pane: ExportPane::Closed,
            reports: Vec::new(),
            active_id: None,
            blocks: Vec::new(),
            suggestions: Vec::new(),
            last_kind: None,
            path_input: String::new(),
            path_explicit: false,
            vault_input: String::new(),
            vault_explicit: false,
            restore_archive: String::new(),
            restore_target: String::new(),
            notice: None,
            confirm_delete: false,
            painted: Vec::new(),
        }
    }
}

impl ShellModel {
    pub fn open_export(&mut self, pane: ExportPane) {
        self.exports.pane = pane;
        self.exports.notice = None;
        self.exports.confirm_delete = false;
        self.error = None;
        if pane == ExportPane::Report {
            let _ = self.refresh_reports();
        }
        if pane == ExportPane::Vault {
            if let Ok(Some(path)) = self.runtime.vault_path_raw() {
                self.exports.vault_input = path;
            }
        }
    }

    pub fn close_export(&mut self) {
        self.exports.pane = ExportPane::Closed;
    }

    pub fn export_pane(&self) -> ExportPane {
        self.exports.pane
    }

    pub fn export_notice(&self) -> Option<&str> {
        self.exports.notice.as_deref()
    }

    pub fn saved_reports(&self) -> &[SavedReport] {
        &self.exports.reports
    }

    pub fn active_report(&self) -> Option<&SavedReport> {
        let id = self.exports.active_id.as_deref()?;
        self.exports.reports.iter().find(|report| report.id == id)
    }

    pub fn report_blocks(&self) -> &[ReportBlock] {
        &self.exports.blocks
    }

    pub fn suggestion_lines(&self) -> &[SuggestionLine] {
        &self.exports.suggestions
    }

    pub fn painted_lines(&self) -> &[String] {
        &self.exports.painted
    }

    pub fn set_output_path(&mut self, path: &str, explicit: bool) {
        self.exports.path_input = path.to_string();
        self.exports.path_explicit = explicit;
    }

    pub fn set_vault_input(&mut self, path: &str, explicit: bool) {
        self.exports.vault_input = path.to_string();
        self.exports.vault_explicit = explicit;
    }

    pub fn generate_single_report(&mut self) -> Result<SavedReport, AppError> {
        let result = (|| {
            let file_id = self.desk.selected_file_id.clone().ok_or_else(|| {
                AppError::with_code("INVALID_PARAMS", "单法规报告缺少法规文件 ID")
            })?;
            self.generate_report(ReportKind::Single, Some(file_id), None, None)
        })();
        self.record(result)
    }

    pub fn generate_enterprise_report(&mut self) -> Result<SavedReport, AppError> {
        let result = self.generate_report(ReportKind::Enterprise, None, None, None);
        self.record(result)
    }

    pub fn generate_enterprise_report_with_scope(
        &mut self,
        scope: RegulationScopeSnapshot,
    ) -> Result<SavedReport, AppError> {
        let result = self.generate_report(ReportKind::Enterprise, None, None, Some(scope));
        self.record(result)
    }

    pub fn open_saved_report(&mut self, id: &str) -> Result<(), AppError> {
        let result = self.open_saved_report_inner(id);
        self.record(result)
    }

    fn open_saved_report_inner(&mut self, id: &str) -> Result<(), AppError> {
        let report = self
            .exports
            .reports
            .iter()
            .find(|report| report.id == id)
            .cloned()
            .ok_or_else(|| AppError::with_code("FILE_NOT_FOUND", "报告不存在"))?;
        self.exports.active_id = Some(report.id.clone());
        self.exports.blocks = parse_report_markdown(&report.content);
        self.exports.suggestions.clear();
        self.exports.confirm_delete = false;
        Ok(())
    }

    pub fn export_active_report_to(&mut self, path: &str) -> Result<(), AppError> {
        let result = self.export_active_report_path(path, false);
        self.record(result)
    }

    pub(crate) fn export_active_report_path(
        &mut self,
        path: &str,
        explicit: bool,
    ) -> Result<(), AppError> {
        let result = (|| {
            let destination = secure_file(self, path, explicit, false)?;
            let content = self
                .active_report()
                .map(|report| report.content.clone())
                .ok_or_else(|| AppError::with_code("FILE_NOT_FOUND", "报告不存在"))?;
            if let Some(parent) = destination.parent() {
                std::fs::create_dir_all(parent)
                    .map_err(|error| AppError::message(error.to_string()))?;
            }
            std::fs::write(&destination, content)
                .map_err(|error| AppError::message(error.to_string()))?;
            self.note_ok(format!("报告已导出：{}", destination.display()));
            Ok(())
        })();
        self.record(result)
    }

    pub fn delete_active_report(&mut self) -> Result<(), AppError> {
        let result = self.delete_active_report_inner();
        self.record(result)
    }

    fn delete_active_report_inner(&mut self) -> Result<(), AppError> {
        let id = self
            .exports
            .active_id
            .clone()
            .ok_or_else(|| AppError::with_code("FILE_NOT_FOUND", "报告不存在"))?;
        let snapshot = self.capture_session();
        self.runtime.with_app(|conn| {
            conn.execute("DELETE FROM reports WHERE id = ?1", [&id])
                .map_err(|error| AppError::with_code("DB_NOT_READY", error.to_string()))?;
            Ok(())
        })?;
        self.accept_observed(&snapshot, ())?;
        self.exports.active_id = None;
        self.exports.blocks.clear();
        self.exports.suggestions.clear();
        self.exports.confirm_delete = false;
        self.refresh_reports()?;
        self.note_ok("报告已删除".to_string());
        Ok(())
    }

    pub fn adopt_suggestion(&mut self, log_id: &str) -> Result<(), AppError> {
        let result = self.adopt_suggestion_inner(log_id);
        self.record(result)
    }

    fn adopt_suggestion_inner(&mut self, log_id: &str) -> Result<(), AppError> {
        let company = self.require_company()?;
        let data_path = PathBuf::from(&company.data_path);
        let snapshot = self.capture_session();
        let article = self.runtime.with_app(|conn| {
            adopt_reasoning_suggestion(conn, &data_path, log_id)
                .map_err(|error| AppError::with_code(error.code, error.message))
        })?;
        self.accept_observed(&snapshot, ())?;
        self.reload_compliance()?;
        let kind = self.exports.last_kind;
        self.note_ok("已采纳建议。只有写入条款评价后，这条结论才计入报告。".to_string());
        if kind == Some(GeneratedKind::Single) {
            self.generate_single_report()?;
        } else if kind == Some(GeneratedKind::Enterprise) {
            self.generate_enterprise_report()?;
        }
        let _ = article;
        Ok(())
    }

    pub fn save_import_template_to(&mut self, path: &str) -> Result<(), AppError> {
        let result = self.save_import_template_path(path, false);
        self.record(result)
    }

    pub(crate) fn save_import_template_path(
        &mut self,
        path: &str,
        explicit: bool,
    ) -> Result<(), AppError> {
        let result = (|| {
            let destination = secure_file(self, path, explicit, false)?;
            let bytes = generate_import_template().map_err(AppError::message)?;
            write_bytes(&destination, &bytes)?;
            self.note_ok("模板已保存".to_string());
            Ok(())
        })();
        self.record(result)
    }

    pub fn import_excel_at(&mut self, paths: &[String]) -> Result<String, AppError> {
        let result = self.import_excel_inner(paths, false);
        self.record(result)
    }

    pub(crate) fn import_excel_path(
        &mut self,
        paths: &[String],
        explicit: bool,
    ) -> Result<String, AppError> {
        let result = self.import_excel_inner(paths, explicit);
        self.record(result)
    }

    fn import_excel_inner(&mut self, paths: &[String], explicit: bool) -> Result<String, AppError> {
        for path in paths {
            secure_file(self, path, explicit, true)?;
        }
        let snapshot = self.capture_session();
        let result = self
            .runtime
            .with_app(|conn| Ok(import_excel_template(conn, paths)))?;
        self.accept_observed(&snapshot, ())?;
        self.reload_compliance()?;
        let summary =
            if result.fail_count == 0 && result.skip_count == 0 && result.errors.is_empty() {
                format!("导入成功: {} 条法规", result.success_count)
            } else {
                format!(
                    "导入完成: {} 成功, {} 跳过, {} 失败{}",
                    result.success_count,
                    result.skip_count,
                    result.fail_count,
                    result
                        .errors
                        .first()
                        .map(|error| format!("。{}", error.message))
                        .unwrap_or_default()
                )
            };
        self.note_ok(summary.clone());
        Ok(summary)
    }

    pub fn export_inventory_to(&mut self, path: &str) -> Result<(), AppError> {
        let result = self.export_excel_to(path, false, ExcelKind::Inventory);
        self.record(result)
    }

    pub fn export_current_excel_to(&mut self, path: &str) -> Result<(), AppError> {
        let result = self.export_excel_to(path, false, ExcelKind::Current);
        self.record(result)
    }

    pub fn export_clauses_to(&mut self, path: &str) -> Result<(), AppError> {
        let result = self.export_excel_to(path, false, ExcelKind::Clauses);
        self.record(result)
    }

    pub(crate) fn export_excel_path(
        &mut self,
        path: &str,
        explicit: bool,
        kind: ExcelKind,
    ) -> Result<(), AppError> {
        let result = self.export_excel_to(path, explicit, kind);
        self.record(result)
    }

    pub fn set_vault_directory(&mut self, path: &str) -> Result<(), AppError> {
        let result = self.set_vault_directory_path(path, false);
        self.record(result)
    }

    pub(crate) fn set_vault_directory_path(
        &mut self,
        path: &str,
        explicit: bool,
    ) -> Result<(), AppError> {
        let result = (|| {
            let directory = secure_dir(self, path, explicit, true)?;
            self.runtime
                .set_vault_path_raw(&directory.display().to_string())?;
            self.exports.vault_input = directory.display().to_string();
            self.note_ok(format!("Vault 目录已保存：{}", directory.display()));
            Ok(())
        })();
        self.record(result)
    }

    pub fn sync_current_regulation(&mut self) -> Result<(), AppError> {
        let result = (|| {
            let file_id = self
                .desk
                .selected_file_id
                .clone()
                .ok_or_else(|| AppError::with_code("INVALID_PARAMS", "请先选择一部法规"))?;
            self.sync_ids(&[file_id])
        })();
        self.record(result)
    }

    pub fn sync_all_regulations(&mut self) -> Result<(), AppError> {
        let result = (|| {
            let ids: Vec<String> = self
                .desk
                .regulations
                .iter()
                .map(|file| file.id.clone())
                .collect();
            if ids.is_empty() {
                return Err(AppError::with_code("INVALID_PARAMS", "还没有可同步的法规"));
            }
            self.sync_ids(&ids)
        })();
        self.record(result)
    }

    pub fn create_backup_at(&mut self, path: &str) -> Result<i64, AppError> {
        let result = self.create_backup_path(path, false);
        self.record(result)
    }

    pub(crate) fn create_backup_path(
        &mut self,
        path: &str,
        explicit: bool,
    ) -> Result<i64, AppError> {
        let result = (|| {
            let destination = secure_file(self, path, explicit, false)?;
            let company = self.require_company()?;
            let data_path = PathBuf::from(&company.data_path);
            let snapshot = self.capture_session();
            let manifest = self.runtime.with_app(|conn| {
                backup::create_backup_archive(
                    conn,
                    &data_path,
                    &destination,
                    Some(company.id.as_str()),
                )
                .map_err(backup_error)
            })?;
            self.accept_observed(&snapshot, ())?;
            self.note_ok(format!("备份已创建，清单版本 {}", manifest.version));
            Ok(manifest.version)
        })();
        self.record(result)
    }

    pub fn inspect_backup_at(&mut self, path: &str) -> Result<String, AppError> {
        let result = self.inspect_backup_inner(path);
        self.record(result)
    }

    fn inspect_backup_inner(&mut self, path: &str) -> Result<String, AppError> {
        let archive = secure_file(self, path, false, true)?;
        let inspection = backup::inspect_backup_archive(&archive).map_err(backup_error)?;
        let summary = format!(
            "清单版本 {}，公司 {}，文件 {} 个",
            inspection.manifest.version,
            inspection
                .manifest
                .company_id
                .as_deref()
                .unwrap_or("未记录"),
            inspection.files.len()
        );
        self.note_ok(summary.clone());
        Ok(summary)
    }

    pub fn restore_backup_at(&mut self, archive: &str, target: &str) -> Result<(), AppError> {
        let result = self.restore_backup_inner(archive, target);
        self.record(result)
    }

    fn restore_backup_inner(&mut self, archive: &str, target: &str) -> Result<(), AppError> {
        let archive = secure_file(self, archive, false, true)?;
        let target = secure_dir(self, target, false, false)?;
        let company = self.require_company()?;
        if target == PathBuf::from(&company.data_path) {
            return Err(AppError::with_code(
                "RESTORE_CONFLICT",
                "请把备份恢复到另一个目录，避免覆盖正在打开的企业库",
            ));
        }
        let company_id = company.id.clone();
        backup::restore_backup_archive(
            &archive,
            &target,
            RestoreOptions {
                expected_company_id: Some(company_id.as_str()),
                target_company: None,
                validate_restored: None,
            },
        )
        .map_err(backup_error)?;
        self.note_ok(format!("备份已恢复到 {}", target.display()));
        Ok(())
    }

    pub fn save_setting(&self, key: &str, value: &str) -> Result<(), AppError> {
        self.runtime.with_app(|conn| {
            conn.execute(
                "INSERT OR REPLACE INTO settings (key, value) VALUES (?1, ?2)",
                rusqlite::params![key, value],
            )
            .map_err(|error| AppError::with_code("DB_NOT_READY", error.to_string()))?;
            Ok(())
        })
    }

    fn generate_report(
        &mut self,
        kind: ReportKind,
        file_id: Option<String>,
        file_ids: Option<Vec<String>>,
        scope: Option<RegulationScopeSnapshot>,
    ) -> Result<SavedReport, AppError> {
        let company = self.require_company()?;
        let enterprise = enterprise_info(&company);
        let snapshot = self.capture_session();
        let built = self.runtime.with_app(|conn| {
            build_compliance_report_snapshot(
                conn,
                ReportBuildInput {
                    company_id: company.id.as_str(),
                    kind,
                    regulation_file_id: file_id.as_deref(),
                    file_ids: file_ids.as_deref(),
                    scope: scope.as_ref(),
                    enterprise,
                },
            )
            .map_err(|error| AppError::with_code(error.code, error.message))
        })?;
        self.accept_observed(&snapshot, ())?;
        let suggestions = built
            .context
            .suggestions
            .iter()
            .map(|suggestion| {
                let counts = suggestion_counts_in_evaluation(suggestion.user_action.as_deref());
                SuggestionLine {
                    log_id: suggestion.log_id.clone(),
                    label: format!(
                        "{} {} — {}",
                        suggestion.target_regulation_name,
                        suggestion.target_article_number,
                        if counts {
                            "已计入评价"
                        } else {
                            "未计入评价"
                        }
                    ),
                    counts,
                }
            })
            .collect();
        let regulation_file_id = if kind == ReportKind::Single {
            file_id.clone()
        } else {
            None
        };
        let id = format!(
            "report-{}-{}",
            vault_export::util::now_ms(),
            vault_export::util::new_uuid()
        );
        let now = vault_export::util::now_ms();
        let kind_text = if kind == ReportKind::Single {
            "single"
        } else {
            "enterprise"
        };
        let title = built.title.clone();
        let content = built.content.clone();
        self.runtime.with_app(|conn| {
            conn.execute(
                "INSERT INTO reports (id, regulation_file_id, generated_time, type, title, content) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                rusqlite::params![id, regulation_file_id, now, kind_text, title, content],
            )
            .map_err(|error| AppError::with_code("DB_NOT_READY", error.to_string()))?;
            Ok(())
        })?;
        self.copy_report_to_vault(&company.id, &id, &built.content)?;
        self.exports.last_kind = Some(if kind == ReportKind::Single {
            GeneratedKind::Single
        } else {
            GeneratedKind::Enterprise
        });
        self.exports.suggestions = suggestions;
        self.refresh_reports()?;
        self.exports.active_id = Some(id.clone());
        self.exports.blocks = parse_report_markdown(&built.content);
        self.exports.pane = ExportPane::Report;
        let saved = self
            .active_report()
            .cloned()
            .ok_or_else(|| AppError::with_code("DB_NOT_READY", "报告未能写入当前企业数据库"))?;
        self.note_ok("报告已生成，可在合规报告中查看".to_string());
        Ok(saved)
    }

    fn copy_report_to_vault(
        &self,
        company_id: &str,
        report_id: &str,
        content: &str,
    ) -> Result<(), AppError> {
        let Some(raw) = self.runtime.vault_path_raw()? else {
            return Ok(());
        };
        if raw.trim().is_empty() {
            return Ok(());
        }
        let vault = self.runtime.vault_path()?;
        let relative = get_vault_report_relative_path(report_id, company_id);
        if relative
            .split(['/', '\\'])
            .any(|part| part.is_empty() || part == "." || part == "..")
        {
            return Err(AppError::with_code(INVALID_PATH, "Vault 相对路径非法"));
        }
        let destination = relative
            .split('/')
            .fold(vault.clone(), |path, part| path.join(part));
        if !is_within(&vault, &destination) {
            return Err(AppError::with_code(
                "PERMISSION_DENIED",
                "Vault 路径超出允许范围",
            ));
        }
        if let Some(parent) = destination.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|error| AppError::message(error.to_string()))?;
        }
        std::fs::write(destination, content)
            .map_err(|error| AppError::message(error.to_string()))?;
        Ok(())
    }

    fn refresh_reports(&mut self) -> Result<(), AppError> {
        let reports = self.runtime.with_app(|conn| {
            let mut statement = conn
                .prepare("SELECT id, title, type, content, generated_time FROM reports ORDER BY generated_time DESC")
                .map_err(|error| AppError::with_code("DB_NOT_READY", error.to_string()))?;
            let rows = statement
                .query_map([], |row| {
                    Ok(SavedReport {
                        id: row.get(0)?,
                        title: row.get(1)?,
                        kind: row.get(2)?,
                        content: row.get(3)?,
                        generated_time: row.get(4)?,
                    })
                })
                .map_err(|error| AppError::with_code("DB_NOT_READY", error.to_string()))?;
            rows.collect::<Result<Vec<_>, _>>().map_err(|error| AppError::with_code("DB_NOT_READY", error.to_string()))
        })?;
        self.exports.reports = reports;
        Ok(())
    }

    fn export_excel_to(
        &mut self,
        path: &str,
        explicit: bool,
        kind: ExcelKind,
    ) -> Result<(), AppError> {
        let destination = secure_file(self, path, explicit, false)?;
        let company = self.require_company()?;
        let file_id = self.desk.selected_file_id.clone();
        let bytes = self.runtime.with_app(|conn| {
            let requested = if kind == ExcelKind::Current {
                file_id.clone().map(|id| vec![id])
            } else {
                None
            };
            let export = vault_export::report::build_compliance_export_snapshot(
                conn,
                company.id.as_str(),
                requested.as_deref(),
            )
            .map_err(|error| AppError::with_code(error.code, error.message))?;
            let bytes = match kind {
                ExcelKind::Inventory => {
                    generate_inventory_excel(&export.files, Some(&export.context))
                }
                ExcelKind::Current => {
                    let id = file_id
                        .as_deref()
                        .ok_or_else(|| AppError::with_code("INVALID_PARAMS", "请先选择一部法规"))?;
                    let file = export
                        .files
                        .iter()
                        .find(|file| file.id == id)
                        .ok_or_else(|| AppError::with_code("FILE_NOT_FOUND", "法规文件不存在"))?;
                    let articles = export
                        .articles_by_file_id
                        .get(id)
                        .cloned()
                        .unwrap_or_default();
                    generate_excel_buffer(file, &articles, Some(&export.context))
                }
                ExcelKind::Clauses => {
                    let owned: Vec<(
                        vault_export::types::RegulationFile,
                        Vec<vault_export::types::RegulationArticle>,
                    )> = export
                        .files
                        .iter()
                        .map(|file| {
                            let articles = export
                                .articles_by_file_id
                                .get(&file.id)
                                .cloned()
                                .unwrap_or_default();
                            (file.clone(), articles)
                        })
                        .collect();
                    let pairs: Vec<(
                        &vault_export::types::RegulationFile,
                        &[vault_export::types::RegulationArticle],
                    )> = owned
                        .iter()
                        .map(|(file, articles)| (file, articles.as_slice()))
                        .collect();
                    generate_all_files_with_clauses_excel(&pairs, Some(&export.context))
                }
            };
            bytes.map_err(AppError::message)
        })?;
        write_bytes(&destination, &bytes)?;
        self.note_ok(format!("导出成功: {}", destination.display()));
        Ok(())
    }

    fn sync_ids(&mut self, ids: &[String]) -> Result<(), AppError> {
        let raw = self.runtime.vault_path_raw()?.unwrap_or_default();
        if raw.trim().is_empty() {
            return Err(AppError::with_code("INVALID_PARAMS", "请先保存 Vault 目录"));
        }
        let company = self.require_company()?;
        let data_path = PathBuf::from(&company.data_path);
        let snapshot = self.capture_session();
        self.runtime.with_app(|conn| {
            let source = SqliteVaultSource {
                conn,
                data_path: &data_path,
            };
            let sync = VaultSync::new(source);
            for id in ids {
                sync.schedule(id)
                    .map_err(|error| AppError::message(error.to_string()))?;
            }
            sync.flush()
                .map_err(|error| AppError::message(error.to_string()))
        })?;
        self.accept_observed(&snapshot, ())?;
        self.note_ok(format!("已同步 {} 部法规到 Vault", ids.len()));
        Ok(())
    }

    fn require_company(&self) -> Result<CompanyInfo, AppError> {
        self.active_company()
            .ok_or_else(|| AppError::with_code("DB_NOT_READY", "当前没有活动企业"))
    }

    fn note_ok(&mut self, message: String) {
        self.exports.notice = Some(message);
        self.error = None;
    }

    fn record<T>(&mut self, result: Result<T, AppError>) -> Result<T, AppError> {
        if let Err(error) = &result {
            self.error = Some(error.message.clone());
            self.exports.notice = None;
        }
        result
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ExcelKind {
    Inventory,
    Current,
    Clauses,
}

fn enterprise_info(company: &CompanyInfo) -> EnterpriseInfo {
    let industry = if company.industry.trim().is_empty() {
        "未知".to_string()
    } else {
        company.industry.clone()
    };
    EnterpriseInfo {
        name: company.name.clone(),
        industry: Some(industry),
    }
}

fn write_bytes(path: &Path, bytes: &[u8]) -> Result<(), AppError> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|error| AppError::message(error.to_string()))?;
    }
    std::fs::write(path, bytes).map_err(|error| AppError::message(error.to_string()))
}

fn backup_error(error: backup::BackupFailure) -> AppError {
    let code = error.code().unwrap_or("BACKUP_INVALID");
    AppError::with_code(code, error.to_string())
}

fn secure_file(
    model: &ShellModel,
    path: &str,
    explicit: bool,
    must_exist: bool,
) -> Result<PathBuf, AppError> {
    let options = path_options(model, explicit, path, must_exist);
    validate_secure_file_path(path, &options).map_err(map_path)
}

fn secure_dir(
    model: &ShellModel,
    path: &str,
    explicit: bool,
    create: bool,
) -> Result<PathBuf, AppError> {
    let options = path_options(model, explicit, path, false);
    let result = if create {
        validate_and_create_dir(path, &options)
    } else {
        validate_secure_path(path, &options)
    };
    result.map_err(map_path)
}

fn path_options(
    model: &ShellModel,
    explicit: bool,
    path: &str,
    must_exist: bool,
) -> PathValidationOptions {
    let mut options = PathValidationOptions::new();
    options.check_exists = must_exist;
    options.reject_symlink_escape = true;
    options.allowed_base_paths = allowed_bases(model);
    if explicit {
        options.allow_explicit_selection = true;
        options.explicitly_selected_paths = vec![PathBuf::from(path)];
    }
    options
}

fn allowed_bases(model: &ShellModel) -> Vec<PathBuf> {
    let mut bases = vec![model.user_data.clone(), std::env::temp_dir()];
    if let Some(company) = model.active_company() {
        bases.push(PathBuf::from(company.data_path));
    }
    if let Ok(path) = model.runtime.vault_path() {
        bases.push(path);
    }
    bases
}

fn map_path(error: vault_export::path_security::PathSecurityError) -> AppError {
    let code = match error.code {
        PATH_OUTSIDE_ALLOWED => "PERMISSION_DENIED",
        PATH_TRAVERSAL | INVALID_PATH => INVALID_PATH,
        other => other,
    };
    AppError::with_code(code, error.message)
}
