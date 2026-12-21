//! 启动状态：`first_time` / `company_selection` / `config_recovery` / `ready`。

use serde::{Deserialize, Serialize};

use crate::config::{CompanyInfo, CompanyStore};
use crate::AppError;
use vault_db::validate_database_integrity;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredCompany {
    pub data_path: String,
    pub company_name: String,
    pub company_id: String,
    pub industry: String,
    pub created_at: i64,
    pub schema_version: i64,
    pub source: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StartupState {
    FirstTime,
    CompanySelection { companies: Vec<DiscoveredCompany> },
    ConfigRecovery { companies: Vec<DiscoveredCompany> },
    Ready,
}

impl StartupState {
    pub fn kind(&self) -> &'static str {
        match self {
            Self::FirstTime => "first_time",
            Self::CompanySelection { .. } => "company_selection",
            Self::ConfigRecovery { .. } => "config_recovery",
            Self::Ready => "ready",
        }
    }

    pub fn companies(&self) -> &[DiscoveredCompany] {
        match self {
            Self::CompanySelection { companies } | Self::ConfigRecovery { companies } => companies,
            _ => &[],
        }
    }
}

pub fn resolve_startup(store: &CompanyStore) -> Result<(StartupState, Option<String>), AppError> {
    let config = store.read()?;
    if !config.companies.is_empty() && config.active_company_id.is_some() {
        if let Some(active) = config.companies.iter().find(|company| Some(&company.id) == config.active_company_id.as_ref()) {
            let path = std::path::Path::new(&active.data_path);
            if path.exists() && validate_database_integrity(path).valid {
                return Ok((StartupState::Ready, Some(active.id.clone())));
            }
        }
        return Ok((find_valid_or_fallback(store, &config.companies)?, None));
    }
    if !config.companies.is_empty() {
        return Ok((find_valid_or_fallback(store, &config.companies)?, None));
    }
    Ok((scan_or_first_time(store)?, None))
}

fn find_valid_or_fallback(store: &CompanyStore, companies: &[CompanyInfo]) -> Result<StartupState, AppError> {
    let valid = companies
        .iter()
        .filter(|company| {
            let path = std::path::Path::new(&company.data_path);
            path.exists() && validate_database_integrity(path).valid
        })
        .map(|company| DiscoveredCompany {
            data_path: company.data_path.clone(),
            company_name: company.name.clone(),
            company_id: company.id.clone(),
            industry: company.industry.clone(),
            created_at: company.created_at,
            schema_version: 0,
            source: "config".into(),
        })
        .collect::<Vec<_>>();
    if !valid.is_empty() {
        return Ok(StartupState::CompanySelection { companies: valid });
    }
    scan_or_first_time(store)
}

fn scan_or_first_time(store: &CompanyStore) -> Result<StartupState, AppError> {
    let scanned = store.scan(None)?;
    if scanned.is_empty() {
        Ok(StartupState::FirstTime)
    } else {
        Ok(StartupState::ConfigRecovery { companies: scanned })
    }
}
