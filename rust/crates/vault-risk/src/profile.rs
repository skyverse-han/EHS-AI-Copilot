use crate::db::RiskDb;
use crate::error::{invalid, AppError};
use crate::repo::{self, require_company};
use crate::types::RiskCompanyProfile;

pub fn get_risk_company_profile(
    db: &RiskDb,
    company_id: &str,
) -> Result<RiskCompanyProfile, AppError> {
    db.with_conn(|conn| load_profile(conn, company_id))
}

fn load_profile(
    conn: &rusqlite::Connection,
    company_id: &str,
) -> Result<RiskCompanyProfile, AppError> {
    let company = require_company(conn, company_id)?;
    let mut profile = if let Some(json) = repo::profile_json(conn, company_id)? {
        serde_json::from_str::<RiskCompanyProfile>(&json).unwrap_or(RiskCompanyProfile {
            id: company_id.to_string(),
            name: String::new(),
            industry: String::new(),
            scale: company.scale.clone(),
            process_desc: String::new(),
            special_equipment: Vec::new(),
            chemicals: Vec::new(),
            risk_tags: Vec::new(),
        })
    } else {
        RiskCompanyProfile {
            id: company_id.to_string(),
            name: String::new(),
            industry: String::new(),
            scale: company.scale.clone(),
            process_desc: String::new(),
            special_equipment: Vec::new(),
            chemicals: Vec::new(),
            risk_tags: Vec::new(),
        }
    };
    profile.id = company_id.to_string();
    profile.name = company.name;
    profile.industry = company.industry;
    Ok(profile)
}

pub fn save_risk_company_profile(
    db: &RiskDb,
    company_id: &str,
    profile: RiskCompanyProfile,
) -> Result<RiskCompanyProfile, AppError> {
    db.transaction(|conn| {
        require_company(conn, company_id)?;
        if profile.id != company_id {
            return Err(invalid("不能保存其他企业画像"));
        }
        let json = serde_json::to_string(&profile).map_err(|error| invalid(error.to_string()))?;
        repo::save_profile_json(conn, company_id, &json)?;
        load_profile(conn, company_id)
    })
}

pub fn seed_company_name(db: &RiskDb, company_id: &str, name: &str) -> Result<(), AppError> {
    db.transaction(|conn| {
        let changed = conn
            .execute(
                "UPDATE companies SET name = ?1 WHERE id = ?2",
                rusqlite::params![name, company_id],
            )
            .map_err(repo::sql_err)?;
        if changed == 0 {
            return Err(invalid("企业与数据库不匹配"));
        }
        Ok(())
    })
}
