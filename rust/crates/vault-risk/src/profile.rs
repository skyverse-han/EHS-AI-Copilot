use crate::db::{Data, RiskDb};
use crate::error::{invalid, AppError};
use crate::types::RiskCompanyProfile;

fn require_company(data: &Data, company_id: &str) -> Result<(), AppError> {
    if company_id.is_empty() || data.company(company_id).is_none() {
        return Err(invalid("企业与数据库不匹配"));
    }
    Ok(())
}

pub fn get_risk_company_profile(
    db: &RiskDb,
    company_id: &str,
) -> Result<RiskCompanyProfile, AppError> {
    db.with(|data| get_profile(data, company_id))
}

fn get_profile(data: &Data, company_id: &str) -> Result<RiskCompanyProfile, AppError> {
    require_company(data, company_id)?;
    let company = data.company(company_id).unwrap();
    let mut profile = data
        .profiles
        .iter()
        .find(|profile| profile.id == company_id)
        .cloned()
        .unwrap_or(RiskCompanyProfile {
            id: company_id.to_string(),
            name: String::new(),
            industry: String::new(),
            scale: company.scale.clone(),
            process_desc: String::new(),
            special_equipment: Vec::new(),
            chemicals: Vec::new(),
            risk_tags: Vec::new(),
        });
    profile.id = company_id.to_string();
    profile.name = company.name.clone();
    profile.industry = company.industry.clone();
    Ok(profile)
}

pub fn save_risk_company_profile(
    db: &RiskDb,
    company_id: &str,
    profile: RiskCompanyProfile,
) -> Result<RiskCompanyProfile, AppError> {
    db.transaction(|data| {
        require_company(data, company_id)?;
        if profile.id != company_id {
            return Err(invalid("不能保存其他企业画像"));
        }
        if let Some(existing) = data.profiles.iter_mut().find(|item| item.id == company_id) {
            *existing = profile.clone();
        } else {
            data.profiles.push(profile.clone());
        }
        get_profile(data, company_id)
    })
}

/// 重新写入企业名称，不覆盖已保存的风险画像。
pub fn seed_company_name(db: &RiskDb, company_id: &str, name: &str) -> Result<(), AppError> {
    db.with_mut(|data| seed_company_name_data(data, company_id, name))
}

fn seed_company_name_data(data: &mut Data, company_id: &str, name: &str) -> Result<(), AppError> {
    let company = data
        .company_mut(company_id)
        .ok_or_else(|| invalid("企业与数据库不匹配"))?;
    company.name = name.to_string();
    Ok(())
}
