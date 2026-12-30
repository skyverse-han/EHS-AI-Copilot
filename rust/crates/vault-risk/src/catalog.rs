use crate::db::RiskDb;
use crate::error::{invalid, AppError};
use crate::lec::{apply_lec_change, apply_risk_level, apply_risk_matrix};
use crate::repo::{self, require_company};
use crate::types::{
    control_level_ok, eval_method_ok, frequency_ok, hazard_category_ok, hierarchy_ok,
    risk_level_ok, trimmed_text, ControlMeasure, InspectionItem, RiskItem, MAX_TEXT,
};

fn company_ok(conn: &rusqlite::Connection, company_id: &str) -> Result<(), AppError> {
    if require_company(conn, company_id).is_err() {
        return Err(invalid("请先选择企业"));
    }
    Ok(())
}

#[derive(Debug, Clone)]
pub struct RiskItemInput {
    pub id: Option<i64>,
    pub activity_id: i64,
    pub company_id: String,
    pub hazard_source: String,
    pub hazard_category: String,
    pub accident_type: String,
    pub eval_method: String,
    pub lec_l: Option<f64>,
    pub lec_e: Option<f64>,
    pub lec_c: Option<f64>,
    pub lec_d: Option<f64>,
    pub matrix_likelihood: Option<String>,
    pub matrix_severity: Option<String>,
    pub matrix_level: Option<String>,
    pub risk_level: String,
    pub legal_basis: Option<String>,
    pub ai_adjusted: i64,
    pub adjust_reason: Option<String>,
}

pub fn list_risk_items(
    db: &RiskDb,
    company_id: &str,
    activity_id: i64,
) -> Result<Vec<RiskItem>, AppError> {
    db.with_conn(|conn| {
        company_ok(conn, company_id)?;
        let activity = repo::activity(conn, activity_id)?
            .ok_or_else(|| invalid("作业活动不存在或不属于当前企业"))?;
        if activity.company_id != company_id {
            return Err(invalid("作业活动不存在或不属于当前企业"));
        }
        repo::list_risks(conn, company_id, activity_id)
    })
}

pub fn save_risk_items(
    db: &RiskDb,
    company_id: &str,
    items: &[RiskItemInput],
) -> Result<Vec<RiskItem>, AppError> {
    db.transaction(|conn| {
        company_ok(conn, company_id)?;
        let mut saved = Vec::with_capacity(items.len());
        for item in items {
            if !hazard_category_ok(&item.hazard_category)
                || !eval_method_ok(&item.eval_method)
                || !risk_level_ok(&item.risk_level)
            {
                return Err(invalid("风险条目参数无效"));
            }
            let hazard_source = trimmed_text(&item.hazard_source, MAX_TEXT)
                .map_err(|_| invalid("风险条目参数无效"))?;
            let accident_type = trimmed_text(&item.accident_type, MAX_TEXT)
                .map_err(|_| invalid("风险条目参数无效"))?;
            if let Some(id) = item.id {
                let mut row = repo::owned_risk(conn, company_id, id)?;
                row.hazard_source = hazard_source;
                row.hazard_category = item.hazard_category.clone();
                row.accident_type = accident_type;
                row.eval_method = item.eval_method.clone();
                row.lec_l = item.lec_l;
                row.lec_e = item.lec_e;
                row.lec_c = item.lec_c;
                row.lec_d = item.lec_d;
                row.matrix_likelihood = item.matrix_likelihood.clone();
                row.matrix_severity = item.matrix_severity.clone();
                row.matrix_level = item.matrix_level.clone();
                row.risk_level = item.risk_level.clone();
                row.legal_basis = item.legal_basis.clone();
                row.ai_adjusted = item.ai_adjusted;
                row.adjust_reason = item.adjust_reason.clone();
                repo::update_risk(conn, &row)?;
                saved.push(row);
            } else {
                if item.company_id != company_id {
                    return Err(invalid("企业与数据库不匹配"));
                }
                let activity = repo::activity(conn, item.activity_id)?
                    .ok_or_else(|| invalid("作业活动不存在或不属于当前企业"))?;
                if activity.company_id != company_id {
                    return Err(invalid("作业活动不存在或不属于当前企业"));
                }
                let row = RiskItem {
                    id: 0,
                    activity_id: item.activity_id,
                    company_id: company_id.to_string(),
                    hazard_source,
                    hazard_category: item.hazard_category.clone(),
                    accident_type,
                    eval_method: item.eval_method.clone(),
                    lec_l: item.lec_l,
                    lec_e: item.lec_e,
                    lec_c: item.lec_c,
                    lec_d: item.lec_d,
                    matrix_likelihood: item.matrix_likelihood.clone(),
                    matrix_severity: item.matrix_severity.clone(),
                    matrix_level: item.matrix_level.clone(),
                    risk_level: item.risk_level.clone(),
                    legal_basis: item.legal_basis.clone(),
                    ai_adjusted: item.ai_adjusted,
                    adjust_reason: item.adjust_reason.clone(),
                };
                let id = repo::insert_risk(conn, &row)?;
                saved.push(repo::risk(conn, id)?.unwrap());
            }
        }
        Ok(saved)
    })
}

pub fn update_risk_lec(
    db: &RiskDb,
    company_id: &str,
    id: i64,
    field: &str,
    value: f64,
    reason: Option<&str>,
) -> Result<RiskItem, AppError> {
    db.transaction(|conn| {
        company_ok(conn, company_id)?;
        let mut row = repo::owned_risk(conn, company_id, id)?;
        apply_lec_change(&mut row, field, value, reason)?;
        repo::update_risk(conn, &row)?;
        Ok(row)
    })
}

pub fn update_risk_level(
    db: &RiskDb,
    company_id: &str,
    id: i64,
    level: &str,
    reason: Option<&str>,
) -> Result<RiskItem, AppError> {
    db.transaction(|conn| {
        company_ok(conn, company_id)?;
        let mut row = repo::owned_risk(conn, company_id, id)?;
        apply_risk_level(&mut row, level, reason)?;
        repo::update_risk(conn, &row)?;
        Ok(row)
    })
}

pub fn update_risk_matrix(
    db: &RiskDb,
    company_id: &str,
    id: i64,
    likelihood: &str,
    severity: &str,
    matrix_level: &str,
    risk_level: Option<&str>,
    reason: Option<&str>,
) -> Result<RiskItem, AppError> {
    db.transaction(|conn| {
        company_ok(conn, company_id)?;
        let mut row = repo::owned_risk(conn, company_id, id)?;
        apply_risk_matrix(
            &mut row,
            likelihood,
            severity,
            matrix_level,
            risk_level,
            reason,
        )?;
        repo::update_risk(conn, &row)?;
        Ok(row)
    })
}

#[derive(Debug, Clone)]
pub struct ControlInput {
    pub id: Option<i64>,
    pub risk_item_id: i64,
    pub hierarchy: String,
    pub control_level: String,
    pub content: String,
    pub responsible_role: Option<String>,
}

pub fn list_controls(
    db: &RiskDb,
    company_id: &str,
    risk_item_id: i64,
) -> Result<Vec<ControlMeasure>, AppError> {
    db.with_conn(|conn| {
        company_ok(conn, company_id)?;
        repo::owned_risk(conn, company_id, risk_item_id)?;
        repo::list_controls(conn, risk_item_id)
    })
}

pub fn save_controls(
    db: &RiskDb,
    company_id: &str,
    measures: &[ControlInput],
) -> Result<Vec<ControlMeasure>, AppError> {
    db.transaction(|conn| {
        company_ok(conn, company_id)?;
        let mut saved = Vec::with_capacity(measures.len());
        for measure in measures {
            repo::owned_risk(conn, company_id, measure.risk_item_id)?;
            if !hierarchy_ok(&measure.hierarchy) || !control_level_ok(&measure.control_level) {
                return Err(invalid("管控措施参数无效"));
            }
            let content = trimmed_text(&measure.content, MAX_TEXT)
                .map_err(|_| invalid("管控措施参数无效"))?;
            if let Some(id) = measure.id {
                let mut row = repo::control(conn, id)?
                    .ok_or_else(|| invalid("条目不存在或不属于当前企业和风险"))?;
                if row.risk_item_id != measure.risk_item_id {
                    return Err(invalid("条目不存在或不属于当前企业和风险"));
                }
                row.hierarchy = measure.hierarchy.clone();
                row.control_level = measure.control_level.clone();
                row.content = content;
                row.responsible_role = measure.responsible_role.clone();
                repo::update_control(conn, &row)?;
                saved.push(row);
            } else {
                let row = ControlMeasure {
                    id: 0,
                    risk_item_id: measure.risk_item_id,
                    hierarchy: measure.hierarchy.clone(),
                    control_level: measure.control_level.clone(),
                    content,
                    responsible_role: measure.responsible_role.clone(),
                };
                let id = repo::insert_control(conn, &row)?;
                saved.push(repo::control(conn, id)?.unwrap());
            }
        }
        Ok(saved)
    })
}

pub fn delete_control(db: &RiskDb, company_id: &str, id: i64) -> Result<(), AppError> {
    db.transaction(|conn| {
        company_ok(conn, company_id)?;
        let row =
            repo::control(conn, id)?.ok_or_else(|| invalid("条目不存在或不属于当前企业和风险"))?;
        repo::owned_risk(conn, company_id, row.risk_item_id)?;
        repo::delete_control(conn, id)
    })
}

#[derive(Debug, Clone)]
pub struct InspectionInput {
    pub id: Option<i64>,
    pub risk_item_id: i64,
    pub company_id: String,
    pub frequency: String,
    pub control_level: String,
    pub content: String,
    pub standard: String,
    pub method: Option<String>,
    pub responsible_role: Option<String>,
}

pub fn list_inspection_items(
    db: &RiskDb,
    company_id: &str,
    risk_item_id: i64,
) -> Result<Vec<InspectionItem>, AppError> {
    db.with_conn(|conn| {
        company_ok(conn, company_id)?;
        repo::owned_risk(conn, company_id, risk_item_id)?;
        repo::list_inspections(conn, company_id, risk_item_id)
    })
}

pub fn save_inspection_items(
    db: &RiskDb,
    company_id: &str,
    items: &[InspectionInput],
) -> Result<Vec<InspectionItem>, AppError> {
    db.transaction(|conn| {
        company_ok(conn, company_id)?;
        let mut saved = Vec::with_capacity(items.len());
        for item in items {
            if item.company_id != company_id {
                return Err(invalid("企业与数据库不匹配"));
            }
            repo::owned_risk(conn, company_id, item.risk_item_id)?;
            if !frequency_ok(&item.frequency) || !control_level_ok(&item.control_level) {
                return Err(invalid("排查项参数无效"));
            }
            let content =
                trimmed_text(&item.content, MAX_TEXT).map_err(|_| invalid("排查项参数无效"))?;
            let standard =
                trimmed_text(&item.standard, MAX_TEXT).map_err(|_| invalid("排查项参数无效"))?;
            if let Some(id) = item.id {
                let mut row = repo::inspection(conn, id)?
                    .ok_or_else(|| invalid("条目不存在或不属于当前企业和风险"))?;
                if row.company_id != company_id || row.risk_item_id != item.risk_item_id {
                    return Err(invalid("条目不存在或不属于当前企业和风险"));
                }
                row.frequency = item.frequency.clone();
                row.control_level = item.control_level.clone();
                row.content = content;
                row.standard = standard;
                row.method = item.method.clone();
                row.responsible_role = item.responsible_role.clone();
                repo::update_inspection(conn, &row)?;
                saved.push(row);
            } else {
                let row = InspectionItem {
                    id: 0,
                    risk_item_id: item.risk_item_id,
                    company_id: company_id.to_string(),
                    frequency: item.frequency.clone(),
                    control_level: item.control_level.clone(),
                    content,
                    standard,
                    method: item.method.clone(),
                    responsible_role: item.responsible_role.clone(),
                };
                let id = repo::insert_inspection(conn, &row)?;
                saved.push(repo::inspection(conn, id)?.unwrap());
            }
        }
        Ok(saved)
    })
}

pub fn delete_inspection_item(db: &RiskDb, company_id: &str, id: i64) -> Result<(), AppError> {
    db.transaction(|conn| {
        company_ok(conn, company_id)?;
        let row = repo::inspection(conn, id)?
            .ok_or_else(|| invalid("条目不存在或不属于当前企业和风险"))?;
        if row.company_id != company_id {
            return Err(invalid("条目不存在或不属于当前企业和风险"));
        }
        repo::owned_risk(conn, company_id, row.risk_item_id)?;
        repo::delete_inspection(conn, id)
    })
}
