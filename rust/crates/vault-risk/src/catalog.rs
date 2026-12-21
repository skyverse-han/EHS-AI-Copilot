use crate::db::Data;
use crate::error::{invalid, AppError};
use crate::lec::{apply_lec_change, apply_risk_level};
use crate::types::{
    control_level_ok, eval_method_ok, frequency_ok, hazard_category_ok, hierarchy_ok,
    risk_level_ok, trimmed_text, ControlMeasure, InspectionItem, RiskItem, MAX_TEXT,
};

fn company_ok(data: &Data, company_id: &str) -> Result<(), AppError> {
    if company_id.is_empty() || data.company(company_id).is_none() {
        return Err(invalid("请先选择企业"));
    }
    Ok(())
}

fn owned_risk<'a>(
    data: &'a Data,
    company_id: &str,
    risk_id: i64,
) -> Result<&'a RiskItem, AppError> {
    let risk = data
        .risk(risk_id)
        .ok_or_else(|| invalid("风险条目不存在或不属于当前企业"))?;
    let activity = data
        .activity(risk.activity_id)
        .ok_or_else(|| invalid("风险条目不存在或不属于当前企业"))?;
    if risk.company_id != company_id || activity.company_id != risk.company_id {
        return Err(invalid("风险条目不存在或不属于当前企业"));
    }
    Ok(risk)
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
    data: &Data,
    company_id: &str,
    activity_id: i64,
) -> Result<Vec<RiskItem>, AppError> {
    company_ok(data, company_id)?;
    let activity = data
        .activity(activity_id)
        .ok_or_else(|| invalid("作业活动不存在或不属于当前企业"))?;
    if activity.company_id != company_id {
        return Err(invalid("作业活动不存在或不属于当前企业"));
    }
    let mut rows: Vec<RiskItem> = data
        .risks
        .iter()
        .filter(|risk| risk.activity_id == activity_id && risk.company_id == company_id)
        .cloned()
        .collect();
    rows.sort_by_key(|risk| risk.id);
    Ok(rows)
}

pub fn save_risk_items(
    data: &mut Data,
    company_id: &str,
    items: &[RiskItemInput],
) -> Result<Vec<RiskItem>, AppError> {
    company_ok(data, company_id)?;
    let mut saved = Vec::with_capacity(items.len());
    for item in items {
        if !hazard_category_ok(&item.hazard_category)
            || !eval_method_ok(&item.eval_method)
            || !risk_level_ok(&item.risk_level)
        {
            return Err(invalid("风险条目参数无效"));
        }
        let hazard_source =
            trimmed_text(&item.hazard_source, MAX_TEXT).map_err(|_| invalid("风险条目参数无效"))?;
        let accident_type =
            trimmed_text(&item.accident_type, MAX_TEXT).map_err(|_| invalid("风险条目参数无效"))?;
        if let Some(id) = item.id {
            owned_risk(data, company_id, id)?;
            let row = data.risks.iter_mut().find(|risk| risk.id == id).unwrap();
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
            saved.push(row.clone());
        } else {
            if item.company_id != company_id {
                return Err(invalid("企业与数据库不匹配"));
            }
            let activity = data
                .activity(item.activity_id)
                .ok_or_else(|| invalid("作业活动不存在或不属于当前企业"))?;
            if activity.company_id != company_id {
                return Err(invalid("作业活动不存在或不属于当前企业"));
            }
            let id = data.alloc_risk_id();
            let row = RiskItem {
                id,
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
            data.risks.push(row.clone());
            saved.push(row);
        }
    }
    Ok(saved)
}

pub fn update_risk_lec(
    data: &mut Data,
    company_id: &str,
    id: i64,
    field: &str,
    value: f64,
    reason: Option<&str>,
) -> Result<RiskItem, AppError> {
    company_ok(data, company_id)?;
    owned_risk(data, company_id, id)?;
    let row = data.risks.iter_mut().find(|risk| risk.id == id).unwrap();
    apply_lec_change(row, field, value, reason)?;
    Ok(row.clone())
}

pub fn update_risk_level(
    data: &mut Data,
    company_id: &str,
    id: i64,
    level: &str,
    reason: Option<&str>,
) -> Result<RiskItem, AppError> {
    company_ok(data, company_id)?;
    owned_risk(data, company_id, id)?;
    let row = data.risks.iter_mut().find(|risk| risk.id == id).unwrap();
    apply_risk_level(row, level, reason)?;
    Ok(row.clone())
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
    data: &Data,
    company_id: &str,
    risk_item_id: i64,
) -> Result<Vec<ControlMeasure>, AppError> {
    company_ok(data, company_id)?;
    owned_risk(data, company_id, risk_item_id)?;
    let mut rows: Vec<_> = data
        .controls
        .iter()
        .filter(|control| control.risk_item_id == risk_item_id)
        .cloned()
        .collect();
    rows.sort_by_key(|control| control.id);
    Ok(rows)
}

pub fn save_controls(
    data: &mut Data,
    company_id: &str,
    measures: &[ControlInput],
) -> Result<Vec<ControlMeasure>, AppError> {
    company_ok(data, company_id)?;
    let mut saved = Vec::with_capacity(measures.len());
    for measure in measures {
        owned_risk(data, company_id, measure.risk_item_id)?;
        if !hierarchy_ok(&measure.hierarchy) || !control_level_ok(&measure.control_level) {
            return Err(invalid("管控措施参数无效"));
        }
        let content =
            trimmed_text(&measure.content, MAX_TEXT).map_err(|_| invalid("管控措施参数无效"))?;
        if let Some(id) = measure.id {
            let row = data
                .controls
                .iter_mut()
                .find(|control| control.id == id)
                .ok_or_else(|| invalid("条目不存在或不属于当前企业和风险"))?;
            if row.risk_item_id != measure.risk_item_id {
                return Err(invalid("条目不存在或不属于当前企业和风险"));
            }
            row.hierarchy = measure.hierarchy.clone();
            row.control_level = measure.control_level.clone();
            row.content = content;
            row.responsible_role = measure.responsible_role.clone();
            saved.push(row.clone());
        } else {
            let id = data.alloc_control_id();
            let row = ControlMeasure {
                id,
                risk_item_id: measure.risk_item_id,
                hierarchy: measure.hierarchy.clone(),
                control_level: measure.control_level.clone(),
                content,
                responsible_role: measure.responsible_role.clone(),
            };
            data.controls.push(row.clone());
            saved.push(row);
        }
    }
    Ok(saved)
}

pub fn delete_control(data: &mut Data, company_id: &str, id: i64) -> Result<(), AppError> {
    company_ok(data, company_id)?;
    let risk_id = data
        .controls
        .iter()
        .find(|control| control.id == id)
        .map(|control| control.risk_item_id)
        .ok_or_else(|| invalid("条目不存在或不属于当前企业和风险"))?;
    owned_risk(data, company_id, risk_id)?;
    data.controls.retain(|control| control.id != id);
    Ok(())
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
    data: &Data,
    company_id: &str,
    risk_item_id: i64,
) -> Result<Vec<InspectionItem>, AppError> {
    company_ok(data, company_id)?;
    owned_risk(data, company_id, risk_item_id)?;
    let mut rows: Vec<_> = data
        .inspections
        .iter()
        .filter(|item| item.risk_item_id == risk_item_id && item.company_id == company_id)
        .cloned()
        .collect();
    rows.sort_by_key(|item| item.id);
    Ok(rows)
}

pub fn save_inspection_items(
    data: &mut Data,
    company_id: &str,
    items: &[InspectionInput],
) -> Result<Vec<InspectionItem>, AppError> {
    company_ok(data, company_id)?;
    let mut saved = Vec::with_capacity(items.len());
    for item in items {
        if item.company_id != company_id {
            return Err(invalid("企业与数据库不匹配"));
        }
        owned_risk(data, company_id, item.risk_item_id)?;
        if !frequency_ok(&item.frequency) || !control_level_ok(&item.control_level) {
            return Err(invalid("排查项参数无效"));
        }
        let content =
            trimmed_text(&item.content, MAX_TEXT).map_err(|_| invalid("排查项参数无效"))?;
        let standard =
            trimmed_text(&item.standard, MAX_TEXT).map_err(|_| invalid("排查项参数无效"))?;
        if let Some(id) = item.id {
            let row = data
                .inspections
                .iter_mut()
                .find(|row| row.id == id)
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
            saved.push(row.clone());
        } else {
            let id = data.alloc_inspection_id();
            let row = InspectionItem {
                id,
                risk_item_id: item.risk_item_id,
                company_id: company_id.to_string(),
                frequency: item.frequency.clone(),
                control_level: item.control_level.clone(),
                content,
                standard,
                method: item.method.clone(),
                responsible_role: item.responsible_role.clone(),
            };
            data.inspections.push(row.clone());
            saved.push(row);
        }
    }
    Ok(saved)
}

pub fn delete_inspection_item(data: &mut Data, company_id: &str, id: i64) -> Result<(), AppError> {
    company_ok(data, company_id)?;
    let located = data
        .inspections
        .iter()
        .find(|item| item.id == id)
        .map(|item| (item.risk_item_id, item.company_id.clone()));
    let Some((risk_id, item_company)) = located else {
        return Err(invalid("条目不存在或不属于当前企业和风险"));
    };
    if item_company != company_id {
        return Err(invalid("条目不存在或不属于当前企业和风险"));
    }
    owned_risk(data, company_id, risk_id)?;
    data.inspections.retain(|item| item.id != id);
    Ok(())
}
