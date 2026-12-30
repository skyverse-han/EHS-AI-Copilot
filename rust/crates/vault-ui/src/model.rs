//! 企业窗口的应用模型。三块屏幕的状态都在这里，不依赖即时模式控件记住输入。

use std::path::Path;

use serde_json::Value;
use vault_export::vault::DebouncedVaultSync;
use vault_session::{
    AppError, CompanyInfo, CompanyRuntime, CompanySession, NewCompany, StartupState,
};

use crate::desk::ComplianceDesk;
use crate::export_desk::ExportDesk;
use crate::import::ImportDesk;
use crate::regulations_desk::{ScopeDesk, VersionsDesk};
use crate::permit_desk::PermitDesk;
use crate::risk_desk::RiskDesk;
use crate::settings_desk::SettingsDesk;
use crate::i18n::{tr, Locale};
use crate::theme::ThemeFile;
use crate::training_desk::TrainingDesk;

pub const INDUSTRIES: &[&str] = &[
    "信息技术",
    "金融",
    "制造业",
    "医疗健康",
    "教育",
    "零售",
    "能源",
    "建筑",
    "交通运输",
    "其他",
];

pub const UNAVAILABLE_FEATURES: &[(&str, &str)] = &[];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WorkspaceModule {
    Compliance,
    Risk,
    Permit,
    Training,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SetupForm {
    pub name: String,
    pub industry: String,
    pub contact_person: String,
    pub contact_email: String,
    pub base_path: String,
}

impl Default for SetupForm {
    fn default() -> Self {
        Self {
            name: String::new(),
            industry: String::new(),
            contact_person: String::new(),
            contact_email: String::new(),
            base_path: String::new(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Screen {
    Setup,
    Selection,
    Recovery,
    Ready,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionSnapshot {
    pub company_id: Option<String>,
    pub revision: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CompactPane {
    Navigation,
    Work,
    Detail,
}

pub struct ShellModel {
    pub(crate) runtime: CompanyRuntime,
    pub dark: bool,
    pub form: SetupForm,
    pub creating: bool,
    pub(crate) error: Option<String>,
    pub busy: bool,
    pub(crate) user_data: std::path::PathBuf,
    pub(crate) desk: ComplianceDesk,
    pub(crate) imports: ImportDesk,
    pub(crate) exports: ExportDesk,
    pub(crate) versions: VersionsDesk,
    pub(crate) scope: ScopeDesk,
    pub(crate) risk: RiskDesk,
    pub(crate) permits: PermitDesk,
    pub(crate) training: TrainingDesk,
    pub(crate) settings: SettingsDesk,
    pub(crate) module: WorkspaceModule,
    pub(crate) left_collapsed: bool,
    pub(crate) right_collapsed: bool,
    pub(crate) compact_pane: CompactPane,
    pub locale: Locale,
    pub company_dialog_open: bool,
    pub company_delete_id: Option<String>,
    pub company_path_draft: String,
    pub(crate) vault_sync: Option<DebouncedVaultSync>,
}

impl ShellModel {
    pub fn boot(user_data: &Path) -> Result<Self, AppError> {
        let runtime = CompanyRuntime::boot(user_data)?;
        let dark = load_theme(user_data);
        let locale = load_locale(user_data);
        let error = runtime.last_error().map(str::to_string);
        Ok(Self {
            runtime,
            dark,
            locale,
            company_dialog_open: false,
            company_delete_id: None,
            company_path_draft: String::new(),
            vault_sync: None,
            form: SetupForm::default(),
            creating: false,
            error,
            busy: false,
            user_data: user_data.to_path_buf(),
            desk: ComplianceDesk::default(),
            imports: ImportDesk::default(),
            exports: ExportDesk::default(),
            versions: VersionsDesk::default(),
            scope: ScopeDesk::default(),
            risk: RiskDesk::default(),
            permits: PermitDesk::default(),
            training: TrainingDesk::default(),
            settings: SettingsDesk::default(),
            module: WorkspaceModule::Compliance,
            left_collapsed: false,
            right_collapsed: false,
            compact_pane: CompactPane::Work,
        })
    }

    pub fn screen(&self) -> Screen {
        if self.creating
            && matches!(
                self.runtime.startup(),
                StartupState::CompanySelection { .. } | StartupState::ConfigRecovery { .. }
            )
        {
            return Screen::Setup;
        }
        match self.runtime.startup() {
            StartupState::FirstTime => Screen::Setup,
            StartupState::CompanySelection { .. } => Screen::Selection,
            StartupState::ConfigRecovery { .. } => Screen::Recovery,
            StartupState::Ready => Screen::Ready,
        }
    }

    pub fn startup_kind(&self) -> &'static str {
        self.runtime.startup().kind()
    }

    pub fn companies(&self) -> &[vault_session::DiscoveredCompany] {
        self.runtime.startup().companies()
    }

    pub fn active_company(&self) -> Option<CompanyInfo> {
        self.runtime.active_company().ok().flatten()
    }

    pub fn error(&self) -> Option<&str> {
        self.error.as_deref()
    }

    pub fn is_dark(&self) -> bool {
        self.dark
    }

    pub fn name_is_valid(&self) -> bool {
        self.form.name.trim().chars().count() >= 2
    }

    pub fn toggle_theme(&mut self) {
        self.set_theme(!self.dark);
    }

    pub fn set_theme(&mut self, dark: bool) {
        self.dark = dark;
        let _ = save_theme(&self.user_data, dark);
    }

    pub fn tr(&self, source: &str) -> String {
        tr(self.locale, source)
    }

    pub fn trf(&self, source: &str, values: &[impl AsRef<str>]) -> String {
        let mut text = self.tr(source);
        for value in values {
            if let Some(index) = text.find("{}") {
                text.replace_range(index..index + 2, value.as_ref());
            }
        }
        text
    }

    pub fn set_locale(&mut self, locale: Locale) {
        self.locale = locale;
        let _ = save_locale(&self.user_data, locale);
    }

    pub fn listed_companies(&self) -> Vec<CompanyInfo> {
        self.runtime
            .config()
            .read()
            .map(|config| config.companies)
            .unwrap_or_default()
    }

    pub fn open_company_dialog(&mut self) {
        self.company_dialog_open = true;
        self.company_delete_id = None;
        self.company_path_draft = self
            .active_company()
            .map(|company| company.base_path)
            .unwrap_or_default();
        self.error = None;
    }

    pub fn close_company_dialog(&mut self) {
        self.company_dialog_open = false;
        self.company_delete_id = None;
    }

    pub fn switch_active_company(&mut self, id: &str) -> Result<CompanyInfo, AppError> {
        self.release_vault_sync();
        self.abort_settings_ping();
        let company = self.runtime.switch_company(id)?;
        self.reset_desks_after_company_change();
        self.close_company_dialog();
        Ok(company)
    }

    pub fn delete_listed_company(&mut self, id: &str) -> Result<Option<CompanyInfo>, AppError> {
        self.release_vault_sync();
        self.abort_settings_ping();
        let active = self.runtime.delete_company(id)?;
        self.reset_desks_after_company_change();
        self.company_delete_id = None;
        if active.is_none() {
            self.close_company_dialog();
        }
        Ok(active)
    }

    pub fn change_active_data_path(&mut self, new_base_path: &str) -> Result<CompanyInfo, AppError> {
        let id = self
            .active_company()
            .ok_or_else(|| AppError::message("请先选择企业"))?
            .id;
        self.release_vault_sync();
        let company = self.runtime.update_data_path(&id, new_base_path)?;
        self.reset_desks_after_company_change();
        self.company_path_draft = company.base_path.clone();
        Ok(company)
    }

    fn reset_desks_after_company_change(&mut self) {
        self.desk.loaded_for = None;
        self.desk.article_remediation_open = false;
        self.desk.article_rem_source_id.clear();
        self.desk.article_rem_title.clear();
        self.desk.article_rem_description.clear();
        self.desk.article_rem_person.clear();
        self.desk.article_rem_deadline.clear();
        self.desk.article_rem_plan.clear();
        self.desk.article_rem_actor.clear();
        self.imports = ImportDesk::default();
        self.exports = ExportDesk::default();
        self.versions = VersionsDesk::default();
        self.scope = ScopeDesk::default();
        self.risk = RiskDesk::default();
        self.permits = PermitDesk::default();
        self.training = TrainingDesk::default();
        self.settings.loaded_for = None;
        self.settings.open = false;
        self.error = None;
        if self.screen() == Screen::Ready {
            self.ensure_compliance_loaded();
        }
    }

    pub fn show_create_form(&mut self) {
        self.creating = true;
        self.error = None;
    }

    pub fn back_to_list(&mut self) {
        self.creating = false;
        self.error = None;
    }

    pub fn submit_create(&mut self) -> Result<CompanyInfo, AppError> {
        if !self.name_is_valid() || self.busy {
            return Err(AppError::message("公司名称至少需要 2 个字符"));
        }
        self.busy = true;
        self.error = None;
        let draft = NewCompany {
            name: self.form.name.trim().to_string(),
            industry: self.form.industry.trim().to_string(),
            contact_person: self.form.contact_person.trim().to_string(),
            contact_email: self.form.contact_email.trim().to_string(),
            base_path: {
                let path = self.form.base_path.trim();
                if path.is_empty() {
                    None
                } else {
                    Some(path.to_string())
                }
            },
        };
        let result = self.runtime.create_company(draft);
        self.busy = false;
        match result {
            Ok(company) => {
                self.creating = false;
                self.form = SetupForm::default();
                if self
                    .runtime
                    .active_company()
                    .ok()
                    .flatten()
                    .map(|active| active.id != company.id)
                    .unwrap_or(false)
                {
                    self.switch_active_company(&company.id)?;
                }
                Ok(company)
            }
            Err(error) => {
                self.error = Some(error.message.clone());
                Err(error)
            }
        }
    }

    pub fn recover(&mut self, data_path: &str) -> Result<CompanyInfo, AppError> {
        self.release_vault_sync();
        self.busy = true;
        self.error = None;
        let result = self.runtime.recover_company(data_path);
        self.busy = false;
        if let Err(error) = &result {
            self.error = Some(error.message.clone());
        }
        result
    }

    pub fn validate_directory(&self, dir: &Path) -> vault_session::Validation {
        self.runtime.validate_company_data(dir)
    }

    pub fn open_unavailable(&mut self, feature_id: &str) -> AppError {
        let label = UNAVAILABLE_FEATURES
            .iter()
            .find(|(id, _)| *id == feature_id)
            .map(|(_, label)| *label)
            .unwrap_or(feature_id);
        let error = AppError::unavailable(label);
        self.error = Some(format!("{}（{}）", error.message, error.code));
        error
    }

    pub fn capture_session(&self) -> SessionSnapshot {
        let session = self.runtime.session();
        SessionSnapshot {
            company_id: session.company_id,
            revision: session.revision,
        }
    }

    pub fn session(&self) -> CompanySession {
        self.runtime.session()
    }

    /// 渲染进程在会话变化后丢掉旧结果，句子与 `StaleCompanySessionError` 一致。
    pub fn accept_observed<T>(&self, snapshot: &SessionSnapshot, value: T) -> Result<T, AppError> {
        let current = self.runtime.session();
        if snapshot.revision != current.revision || snapshot.company_id != current.company_id {
            return Err(AppError::message("企业会话已变化，已忽略旧请求结果"));
        }
        Ok(value)
    }

    pub fn schema_version(&self) -> Option<String> {
        self.runtime.schema_version().ok().flatten()
    }
}

impl Drop for ShellModel {
    fn drop(&mut self) {
        self.release_vault_sync();
    }
}

fn theme_path(user_data: &Path) -> std::path::PathBuf {
    user_data.join("theme.json")
}

fn locale_path(user_data: &Path) -> std::path::PathBuf {
    user_data.join("locale.json")
}

fn load_locale(user_data: &Path) -> Locale {
    let Ok(text) = std::fs::read_to_string(locale_path(user_data)) else {
        return Locale::ZhCn;
    };
    serde_json::from_str::<serde_json::Value>(&text)
        .ok()
        .and_then(|value| value.get("language").and_then(|item| item.as_str()).map(Locale::parse))
        .unwrap_or(Locale::ZhCn)
}

fn save_locale(user_data: &Path, locale: Locale) -> Result<(), Value> {
    let _ = std::fs::create_dir_all(user_data);
    let body = serde_json::to_vec_pretty(&serde_json::json!({ "language": locale.as_str() }))
        .unwrap_or_default();
    std::fs::write(locale_path(user_data), body).map_err(|_| Value::Null)
}

fn load_theme(user_data: &Path) -> bool {
    let Ok(text) = std::fs::read_to_string(theme_path(user_data)) else {
        return true;
    };
    serde_json::from_str::<ThemeFile>(&text)
        .map(|file| file.is_dark_mode)
        .unwrap_or(true)
}

fn save_theme(user_data: &Path, dark: bool) -> Result<(), Value> {
    let _ = std::fs::create_dir_all(user_data);
    let body = serde_json::to_vec_pretty(&ThemeFile { is_dark_mode: dark }).unwrap_or_default();
    std::fs::write(theme_path(user_data), body).map_err(|_| Value::Null)
}
