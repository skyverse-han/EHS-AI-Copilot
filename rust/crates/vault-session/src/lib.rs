//! 企业清单、启动状态、会话修订号。界面直接调用这些函数，不再走 IPC。

mod config;
mod gate;
mod pathsec;
mod runtime;
mod startup;

pub use config::{
    CompanyDeleteStage, CompanyInfo, CompanyStore, CompaniesConfig, NewCompany, Validation, VaultMetadata,
};
pub use gate::{CompanySession, ExclusiveGuard, Lease, SessionGate, SessionGateError, TaskToken, TransitionError};
pub use pathsec::{validate_secure_path, PathSecurityError};
pub use runtime::{AppError, CompanyRuntime};
pub use startup::{DiscoveredCompany, StartupState};

use std::path::{Path, PathBuf};

pub fn default_user_data_dir() -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        std::env::var_os("APPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from("."))
            .join("EHS management system")
    }
    #[cfg(target_os = "macos")]
    {
        home_dir().join("Library/Application Support/EHS management system")
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        let base = std::env::var_os("XDG_CONFIG_HOME")
            .map(PathBuf::from)
            .filter(|path| !path.as_os_str().is_empty())
            .unwrap_or_else(|| home_dir().join(".config"));
        base.join("EHS management system")
    }
}

fn home_dir() -> PathBuf {
    std::env::var_os("HOME").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("."))
}

/// 与主进程测试隔离相同：测试用户目录必须是系统临时目录的子目录。
pub fn resolve_user_data_dir() -> Result<PathBuf, AppError> {
    if std::env::var("COMPLIANCE_VAULT_TEST_MODE").ok().as_deref() == Some("1") {
        let requested = std::env::var("COMPLIANCE_VAULT_TEST_USER_DATA").unwrap_or_default();
        if requested.is_empty()
            || requested.contains('\0')
            || requested.split(['\\', '/']).any(|segment| segment == "..")
        {
            return Err(AppError::message(
                "COMPLIANCE_VAULT_TEST_USER_DATA 必须是 temp 目录下的绝对路径",
            ));
        }
        let temp_root = std::env::temp_dir();
        let candidate = validate_secure_path(
            &requested,
            &pathsec::PathOptions {
                check_exists: false,
                allowed_base: Some(temp_root.clone()),
            },
        )?;
        if !strictly_inside(&temp_root, &candidate) {
            return Err(AppError::message(
                "COMPLIANCE_VAULT_TEST_USER_DATA 必须位于 Electron temp 目录内部",
            ));
        }
        return Ok(candidate);
    }
    if let Ok(custom) = std::env::var("COMPLIANCE_VAULT_USER_DATA") {
        if !custom.trim().is_empty() {
            return Ok(PathBuf::from(custom));
        }
    }
    Ok(default_user_data_dir())
}

pub fn strictly_inside(root: &Path, candidate: &Path) -> bool {
    let root = vault_db::nearest_existing_real(root);
    let candidate = vault_db::nearest_existing_real(candidate);
    candidate != root && candidate.starts_with(&root)
}
