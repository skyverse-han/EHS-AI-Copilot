use crate::db::Data;
use crate::error::{invalid, AppError};

pub const RISK_LEVELS: &[(&str, &str)] = &[
    ("red", "重大风险"),
    ("orange", "较大风险"),
    ("yellow", "一般风险"),
    ("blue", "低风险"),
];
pub const SIZE_ERROR: &str =
    "风险报告过大。PDF 支持合计最多 5000 条风险、措施和排查项，打印内容最多 4 MiB。";
pub const MAX_ROWS: usize = 5000;
pub const MAX_HTML_BYTES: usize = 4 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq)]
pub struct RiskRow {
    pub id: i64,
    pub activity_id: i64,
    pub activity_name: String,
    pub hazard_source: String,
    pub hazard_category: String,
    pub accident_type: String,
    pub eval_method: String,
    pub lec_l: Option<f64>,
    pub lec_e: Option<f64>,
    pub lec_c: Option<f64>,
    pub lec_d: Option<f64>,
    pub risk_level: String,
    pub legal_basis: Option<String>,
    pub matrix_likelihood: Option<String>,
    pub matrix_severity: Option<String>,
    pub matrix_level: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InspectionRow {
    pub id: i64,
    pub risk_item_id: i64,
    pub activity_id: i64,
    pub activity_name: String,
    pub hazard_source: String,
    pub content: String,
    pub standard: String,
    pub method: Option<String>,
    pub frequency: String,
    pub control_level: String,
    pub responsible_role: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ControlRow {
    pub id: i64,
    pub risk_item_id: i64,
    pub hierarchy: String,
    pub control_level: String,
    pub content: String,
    pub responsible_role: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct RiskExportSnapshot {
    pub activity_count: usize,
    pub risks: Vec<RiskRow>,
    pub inspections: Vec<InspectionRow>,
    pub controls: Vec<ControlRow>,
    pub name: String,
    pub time: String,
}

#[derive(Debug, Clone)]
pub struct SnapshotLimits {
    pub max_rows: usize,
    pub max_text_bytes: usize,
    pub error_message: String,
}

pub struct ActiveCompany<'a> {
    pub id: &'a str,
    pub name: &'a str,
}

pub fn read_risk_export_snapshot(
    data: &Data,
    session_company_id: &str,
    company_id: &str,
    active: Option<&ActiveCompany<'_>>,
    limits: Option<&SnapshotLimits>,
    time: String,
) -> Result<RiskExportSnapshot, AppError> {
    if company_id.is_empty() || session_company_id != company_id {
        return Err(invalid("企业会话已改变"));
    }
    let activity_count = data
        .activities
        .iter()
        .filter(|activity| activity.company_id == company_id)
        .count();
    let mut risks = Vec::new();
    for risk in data
        .risks
        .iter()
        .filter(|risk| risk.company_id == company_id)
    {
        let Some(activity) = data.activities.iter().find(|activity| {
            activity.id == risk.activity_id && activity.company_id == risk.company_id
        }) else {
            continue;
        };
        risks.push(RiskRow {
            id: risk.id,
            activity_id: risk.activity_id,
            activity_name: activity.name.clone(),
            hazard_source: risk.hazard_source.clone(),
            hazard_category: risk.hazard_category.clone(),
            accident_type: risk.accident_type.clone(),
            eval_method: risk.eval_method.clone(),
            lec_l: risk.lec_l,
            lec_e: risk.lec_e,
            lec_c: risk.lec_c,
            lec_d: risk.lec_d,
            risk_level: risk.risk_level.clone(),
            legal_basis: risk.legal_basis.clone(),
            matrix_likelihood: risk.matrix_likelihood.clone(),
            matrix_severity: risk.matrix_severity.clone(),
            matrix_level: risk.matrix_level.clone(),
        });
    }
    risks.sort_by_key(|risk| risk.id);
    let mut inspections = Vec::new();
    for item in data
        .inspections
        .iter()
        .filter(|item| item.company_id == company_id)
    {
        let Some(risk) = data
            .risks
            .iter()
            .find(|risk| risk.id == item.risk_item_id && risk.company_id == item.company_id)
        else {
            continue;
        };
        let Some(activity) = data.activities.iter().find(|activity| {
            activity.id == risk.activity_id && activity.company_id == risk.company_id
        }) else {
            continue;
        };
        inspections.push(InspectionRow {
            id: item.id,
            risk_item_id: item.risk_item_id,
            activity_id: risk.activity_id,
            activity_name: activity.name.clone(),
            hazard_source: risk.hazard_source.clone(),
            content: item.content.clone(),
            standard: item.standard.clone(),
            method: item.method.clone(),
            frequency: item.frequency.clone(),
            control_level: item.control_level.clone(),
            responsible_role: item.responsible_role.clone(),
        });
    }
    inspections.sort_by_key(|item| item.id);
    let mut controls = Vec::new();
    for control in &data.controls {
        let Some(risk) = data
            .risks
            .iter()
            .find(|risk| risk.id == control.risk_item_id && risk.company_id == company_id)
        else {
            continue;
        };
        if data.activities.iter().any(|activity| {
            activity.id == risk.activity_id && activity.company_id == risk.company_id
        }) {
            controls.push(ControlRow {
                id: control.id,
                risk_item_id: control.risk_item_id,
                hierarchy: control.hierarchy.clone(),
                control_level: control.control_level.clone(),
                content: control.content.clone(),
                responsible_role: control.responsible_role.clone(),
            });
        }
    }
    controls.sort_by_key(|control| control.id);
    if let Some(limits) = limits {
        enforce_limits(&risks, &inspections, &controls, limits)?;
    }
    let name = match active {
        Some(company) if company.id == company_id => company.name.to_string(),
        _ => company_id.to_string(),
    };
    Ok(RiskExportSnapshot {
        activity_count,
        risks,
        inspections,
        controls,
        name,
        time,
    })
}

fn enforce_limits(
    risks: &[RiskRow],
    inspections: &[InspectionRow],
    controls: &[ControlRow],
    limits: &SnapshotLimits,
) -> Result<(), AppError> {
    let mut row_count = 0usize;
    let mut text_bytes = 0usize;
    let mut push = |bytes: usize| -> Result<(), AppError> {
        row_count += 1;
        text_bytes += bytes;
        if row_count > limits.max_rows || text_bytes > limits.max_text_bytes {
            Err(invalid(limits.error_message.clone()))
        } else {
            Ok(())
        }
    };
    for risk in risks {
        push(
            str_len(&risk.activity_name)
                + str_len(&risk.hazard_source)
                + str_len(&risk.hazard_category)
                + str_len(&risk.accident_type)
                + str_len(&risk.eval_method)
                + str_len(&risk.risk_level)
                + opt_len(&risk.legal_basis)
                + opt_len(&risk.matrix_likelihood)
                + opt_len(&risk.matrix_severity)
                + opt_len(&risk.matrix_level),
        )?;
    }
    for item in inspections {
        push(
            str_len(&item.activity_name)
                + str_len(&item.hazard_source)
                + str_len(&item.content)
                + str_len(&item.standard)
                + opt_len(&item.method)
                + str_len(&item.frequency)
                + str_len(&item.control_level)
                + opt_len(&item.responsible_role),
        )?;
    }
    for control in controls {
        push(
            str_len(&control.hierarchy)
                + str_len(&control.control_level)
                + str_len(&control.content)
                + opt_len(&control.responsible_role),
        )?;
    }
    Ok(())
}

fn str_len(value: &str) -> usize {
    value.len()
}

fn opt_len(value: &Option<String>) -> usize {
    value.as_ref().map(|text| text.len()).unwrap_or(0)
}

pub fn level_label(value: &str) -> &'static str {
    RISK_LEVELS
        .iter()
        .find(|(key, _)| *key == value)
        .map(|(_, label)| *label)
        .unwrap_or("未分级")
}
