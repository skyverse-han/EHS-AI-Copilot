//! 把配置、会话修订号和企业库打开连在一起。对应 `companyIpc.ts`。

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::Value;
use vault_db::{init_database, prepare_company_vault_for_move, CompanyProfile, VaultDb};

use crate::config::{write_company_metadata, CompanyInfo, CompanyStore, NewCompany};
use crate::gate::{CompanySession, SessionGate, SessionGateError, TaskToken};
use crate::startup::{resolve_startup, StartupState};
use crate::strictly_inside;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppError {
    pub code: String,
    pub message: String,
    pub details: Option<Value>,
}

impl AppError {
    pub fn message(message: impl Into<String>) -> Self {
        Self { code: "DATABASE_ERROR".into(), message: message.into(), details: None }
    }

    pub fn with_code(code: &str, message: impl Into<String>) -> Self {
        Self { code: code.into(), message: message.into(), details: None }
    }

    pub fn unavailable(feature: &str) -> Self {
        Self::with_code("FEATURE_UNAVAILABLE", format!("{feature}功能尚未实现"))
    }
}

impl std::fmt::Display for AppError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for AppError {}

impl From<vault_db::DbError> for AppError {
    fn from(error: vault_db::DbError) -> Self {
        Self::message(error.to_string())
    }
}

impl From<SessionGateError> for AppError {
    fn from(error: SessionGateError) -> Self {
        Self {
            code: error.code.to_string(),
            message: error.message,
            details: Some(serde_json::json!({
                "expected": error.expected,
                "received": error.received,
            })),
        }
    }
}

pub struct CompanyRuntime {
    store: CompanyStore,
    gate: SessionGate,
    db: Option<VaultDb>,
    startup: StartupState,
    last_error: Option<String>,
    fail_next_open: bool,
}

impl CompanyRuntime {
    pub fn boot(user_data: &Path) -> Result<Self, AppError> {
        if std::env::var("COMPLIANCE_VAULT_TEST_MODE").ok().as_deref() == Some("1")
            && !strictly_inside(&std::env::temp_dir(), user_data)
        {
            return Err(AppError::message("测试数据库必须位于系统临时目录内部"));
        }
        let store = CompanyStore::new(user_data);
        let mut runtime = Self {
            store,
            gate: SessionGate::new(),
            db: None,
            startup: StartupState::FirstTime,
            last_error: None,
            fail_next_open: false,
        };
        match runtime.load_startup() {
            Ok(()) => {}
            Err(error) => {
                runtime.close_db();
                runtime.last_error = Some(error.message.clone());
                runtime.startup = runtime.store.scan(None).map(|companies| {
                    if companies.is_empty() {
                        StartupState::FirstTime
                    } else {
                        StartupState::ConfigRecovery { companies }
                    }
                }).unwrap_or(StartupState::FirstTime);
                let _ = runtime.gate.initialize(None, 0);
            }
        }
        Ok(runtime)
    }

    pub fn startup(&self) -> &StartupState {
        &self.startup
    }

    pub fn last_error(&self) -> Option<&str> {
        self.last_error.as_deref()
    }

    pub fn clear_error(&mut self) {
        self.last_error = None;
    }

    /// 测试用：下一次打开企业库失败，用来对照打开失败后的目录回滚。
    pub fn fail_next_database_open(&mut self) {
        self.fail_next_open = true;
    }

    pub fn session(&self) -> CompanySession {
        self.gate.session()
    }

    pub fn reinitialize_session(&self, company_id: Option<String>, revision: u64) -> Result<(), String> {
        self.gate.initialize(company_id, revision).map(|_| ())
    }

    pub fn active_company(&self) -> Result<Option<CompanyInfo>, AppError> {
        self.store.active_company()
    }

    pub fn config(&self) -> &CompanyStore {
        &self.store
    }

    pub fn db_data_path(&self) -> Option<PathBuf> {
        self.db.as_ref().map(|db| db.data_path().to_path_buf())
    }

    pub fn schema_version(&self) -> Result<Option<String>, AppError> {
        self.db.as_ref().ok_or_else(|| AppError::with_code("DB_NOT_READY", "数据库路径未设置，请先调用 setDBPath()"))?
            .settings_schema_version()
            .map_err(AppError::from)
    }

    /// 在已经打开的 schema 13 企业库上执行读写。界面用它调用法规库，不另开一套表。
    pub fn with_connection<T, E>(&self, work: impl FnOnce(&rusqlite::Connection) -> Result<T, E>) -> Result<T, AppError>
    where
        E: std::fmt::Display,
    {
        let db = self.db.as_ref().ok_or_else(|| AppError::with_code("DB_NOT_READY", "数据库路径未设置，请先调用 setDBPath()"))?;
        work(db.connection()).map_err(|error| AppError::message(error.to_string()))
    }

    /// 与 `with_connection` 相同，但保留调用方已经写好的 `AppError` 错误码。
    pub fn with_app<T>(
        &self,
        work: impl FnOnce(&rusqlite::Connection) -> Result<T, AppError>,
    ) -> Result<T, AppError> {
        let db = self.db.as_ref().ok_or_else(|| AppError::with_code("DB_NOT_READY", "数据库路径未设置，请先调用 setDBPath()"))?;
        work(db.connection())
    }

    /// 版本关联要在同一条连接上开立即事务，所以需要可变连接。
    pub fn with_app_mut<T>(
        &mut self,
        work: impl FnOnce(&mut rusqlite::Connection) -> Result<T, AppError>,
    ) -> Result<T, AppError> {
        let db = self.db.as_mut().ok_or_else(|| AppError::with_code("DB_NOT_READY", "数据库路径未设置，请先调用 setDBPath()"))?;
        work(db.connection_mut())
    }

    pub fn set_vault_path_raw(&self, value: &str) -> Result<(), AppError> {
        let db = self.db.as_ref().ok_or_else(|| AppError::with_code("DB_NOT_READY", "数据库路径未设置，请先调用 setDBPath()"))?;
        db.set_setting_raw("vaultPath", value).map_err(AppError::from)
    }

    pub fn vault_path_raw(&self) -> Result<Option<String>, AppError> {
        let db = self.db.as_ref().ok_or_else(|| AppError::with_code("DB_NOT_READY", "数据库路径未设置，请先调用 setDBPath()"))?;
        db.setting_raw("vaultPath").map_err(AppError::from)
    }

    pub fn vault_db(&self) -> Result<&VaultDb, AppError> {
        self.db.as_ref().ok_or_else(|| {
            AppError::with_code("DB_NOT_READY", "数据库路径未设置，请先调用 setDBPath()")
        })
    }

    pub fn vault_path(&self) -> Result<PathBuf, AppError> {
        let db = self.db.as_ref().ok_or_else(|| AppError::with_code("DB_NOT_READY", "数据库路径未设置，请先调用 setDBPath()"))?;
        db.resolved_vault_path().map_err(AppError::from)
    }

    pub fn admit_task(&self) -> Result<TaskToken, AppError> {
        self.gate.admit_current().map_err(AppError::from)
    }

    pub fn accept_task_result<T>(&self, token: &TaskToken, value: T) -> Result<T, AppError> {
        self.gate.accept_task_result(token, value).map_err(AppError::from)
    }

    pub fn create_company(&mut self, draft: NewCompany) -> Result<CompanyInfo, AppError> {
        if self.store.active_company()?.is_some() {
            return self.store.create_company(&draft);
        }
        let previous_startup = self.startup.clone();
        self.session_change(|runtime| {
            let company = runtime.store.create_company(&draft)?;
            match runtime.initialize_company_database(&company) {
                Ok(()) => {
                    runtime.startup = StartupState::Ready;
                    runtime.last_error = None;
                    Ok((company.clone(), Some(company.id.clone())))
                }
                Err(error) => {
                    runtime.close_db();
                    let _ = runtime.store.remove_created_company(&company);
                    runtime.startup = previous_startup;
                    runtime.last_error = Some(error.message.clone());
                    Err(error)
                }
            }
        })
    }

    pub fn switch_company(&mut self, id: &str) -> Result<CompanyInfo, AppError> {
        let previous_config = self.store.read()?;
        let previous_company = self.store.active_company()?;
        let id = id.to_string();
        self.session_change(|runtime| {
            runtime.close_db();
            match (|| -> Result<CompanyInfo, AppError> {
                let company = runtime.store.switch_company(&id)?;
                runtime.initialize_company_database(&company)?;
                runtime.startup = StartupState::Ready;
                runtime.last_error = None;
                Ok(company)
            })() {
                Ok(company) => Ok((company.clone(), Some(company.id.clone()))),
                Err(error) => {
                    let _ = runtime.store.write(&previous_config);
                    runtime.close_db();
                    if let Some(previous) = &previous_company {
                        if let Err(reopen) = runtime.initialize_company_database(previous) {
                            runtime.last_error = Some(reopen.message);
                        }
                    }
                    runtime.last_error = Some(error.message.clone());
                    Err(error)
                }
            }
        })
    }

    pub fn recover_company(&mut self, data_path: &str) -> Result<CompanyInfo, AppError> {
        let previous_config = self.store.read()?;
        let previous_company = self.store.active_company()?;
        let previous_startup = self.startup.clone();
        let data_path = data_path.to_string();
        self.session_change(|runtime| {
            runtime.close_db();
            match (|| -> Result<CompanyInfo, AppError> {
                let company = runtime.store.recover(&data_path)?;
                runtime.initialize_company_database(&company)?;
                runtime.startup = StartupState::Ready;
                runtime.last_error = None;
                Ok(company)
            })() {
                Ok(company) => Ok((company.clone(), Some(company.id.clone()))),
                Err(error) => {
                    let _ = runtime.store.write(&previous_config);
                    runtime.close_db();
                    if let Some(previous) = &previous_company {
                        let _ = runtime.initialize_company_database(previous);
                    }
                    runtime.startup = previous_startup;
                    runtime.last_error = Some(error.message.clone());
                    Err(error)
                }
            }
        })
    }

    pub fn delete_company(&mut self, id: &str) -> Result<Option<CompanyInfo>, AppError> {
        let before = self.store.read()?;
        let active_before = self.store.active_company()?;
        let deleting_active = active_before.as_ref().map(|company| company.id.as_str()) == Some(id);
        if !deleting_active {
            self.store.delete_company(id)?;
            return self.store.active_company();
        }
        let previous_startup = self.startup.clone();
        let id = id.to_string();
        self.session_change(|runtime| {
            runtime.close_db();
            let mut staged = match runtime.store.stage_deletion(&id) {
                Ok(staged) => staged,
                Err(error) => return Err(error),
            };
            match (|| -> Result<Option<CompanyInfo>, AppError> {
                let active = runtime.store.active_company()?;
                if let Some(active) = &active {
                    runtime.initialize_company_database(active)?;
                    runtime.startup = StartupState::Ready;
                } else {
                    runtime.startup = StartupState::FirstTime;
                }
                staged.commit()?;
                runtime.last_error = None;
                Ok(active)
            })() {
                Ok(active) => Ok((active.clone(), active.as_ref().map(|company| company.id.clone()))),
                Err(error) => {
                    runtime.close_db();
                    let _ = staged.rollback();
                    let _ = runtime.store.write(&before);
                    if let Some(previous) = &active_before {
                        let _ = runtime.initialize_company_database(previous);
                    }
                    runtime.startup = previous_startup;
                    runtime.last_error = Some(error.message.clone());
                    Err(error)
                }
            }
        })
    }

    pub fn update_data_path(&mut self, id: &str, new_base_path: &str) -> Result<CompanyInfo, AppError> {
        let active = self.store.active_company()?;
        if active.as_ref().map(|company| company.id.as_str()) != Some(id) {
            if let Some(company) = self.store.read()?.companies.into_iter().find(|company| company.id == id) {
                prepare_company_vault_for_move(Path::new(&company.data_path))?;
            }
            return self.store.update_data_path(id, new_base_path);
        }
        let active = active.ok_or_else(|| AppError::message(format!("公司 {id} 不存在")))?;
        let id = id.to_string();
        let new_base_path = new_base_path.to_string();
        self.session_change(|runtime| {
            runtime.close_db();
            match (|| -> Result<CompanyInfo, AppError> {
                prepare_company_vault_for_move(Path::new(&active.data_path))?;
                let company = runtime.store.update_data_path(&id, &new_base_path)?;
                runtime.initialize_company_database(&company)?;
                runtime.startup = StartupState::Ready;
                runtime.last_error = None;
                Ok(company)
            })() {
                Ok(company) => Ok((company.clone(), Some(id.clone()))),
                Err(error) => {
                    runtime.close_db();
                    if let Err(rollback) = runtime.store.rollback_data_path(&active) {
                        runtime.last_error = Some(rollback.message);
                    }
                    if let Err(reopen) = runtime.initialize_company_database(&active) {
                        runtime.last_error = Some(reopen.message);
                    }
                    runtime.last_error = Some(error.message.clone());
                    Err(error)
                }
            }
        })
    }

    pub fn validate_company_data(&self, dir: &Path) -> crate::config::Validation {
        self.store.validate_data(dir)
    }

    pub fn scan_company_data(&self, dir: Option<&Path>) -> Result<Vec<crate::startup::DiscoveredCompany>, AppError> {
        self.store.scan(dir)
    }

    fn load_startup(&mut self) -> Result<(), AppError> {
        let (state, active_id) = resolve_startup(&self.store)?;
        if let Some(id) = active_id {
            let company = self
                .store
                .read()?
                .companies
                .into_iter()
                .find(|company| company.id == id)
                .ok_or_else(|| AppError::message(format!("公司 {id} 不存在")))?;
            if let Err(error) = self.initialize_company_database(&company) {
                self.close_db();
                self.last_error = Some(error.message.clone());
                self.startup = self.store.scan(None).map(|companies| {
                    if companies.is_empty() {
                        StartupState::FirstTime
                    } else {
                        StartupState::ConfigRecovery { companies }
                    }
                })?;
                self.gate.initialize(None, 0).map_err(AppError::message)?;
                return Ok(());
            }
            self.startup = StartupState::Ready;
            self.gate.initialize(Some(company.id), 1).map_err(AppError::message)?;
            return Ok(());
        }
        self.startup = state;
        self.gate.initialize(None, 0).map_err(AppError::message)?;
        Ok(())
    }

    fn initialize_company_database(&mut self, company: &CompanyInfo) -> Result<(), AppError> {
        self.close_db();
        if self.fail_next_open {
            self.fail_next_open = false;
            return Err(AppError::message("target-open-failed"));
        }
        let db = init_database(Path::new(&company.data_path))?;
        db.seed_company_profile(&CompanyProfile {
            id: company.id.clone(),
            name: company.name.clone(),
            industry: Some(company.industry.clone()),
            scale: None,
            contact_person: Some(company.contact_person.clone()),
            contact_email: Some(company.contact_email.clone()),
            created_at: Some(company.created_at),
            updated_at: None,
            metadata: None,
        })?;
        write_company_metadata(Path::new(&company.data_path), company)?;
        self.db = Some(db);
        Ok(())
    }

    fn close_db(&mut self) {
        self.db = None;
    }

    fn session_change<T>(
        &mut self,
        operation: impl FnOnce(&mut Self) -> Result<(T, Option<String>), AppError>,
    ) -> Result<T, AppError> {
        self.gate.begin_transition_timeout(Duration::from_secs(30))?;
        match operation(self) {
            Ok((value, next_company)) => {
                self.gate.commit_transition(next_company);
                Ok(value)
            }
            Err(error) => {
                self.gate.abort_transition();
                Err(error)
            }
        }
    }
}
