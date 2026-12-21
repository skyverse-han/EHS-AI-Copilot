use rusqlite::{params, Connection};

use crate::error::{invalid, AppError};
use crate::repo::sql_err;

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
    conn: &Connection,
    session_company_id: &str,
    company_id: &str,
    active: Option<&ActiveCompany<'_>>,
    limits: Option<&SnapshotLimits>,
    time: String,
) -> Result<RiskExportSnapshot, AppError> {
    if company_id.is_empty() || session_company_id != company_id {
        return Err(invalid("企业会话已改变"));
    }
    let activity_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM dp_activities WHERE company_id = ?1",
            [company_id],
            |row| row.get(0),
        )
        .map_err(sql_err)?;
    let mut risks = Vec::new();
    let mut risk_query = conn
        .prepare(
            "SELECT r.id, r.activity_id, a.name, r.hazard_source, r.hazard_category, r.accident_type,
                    r.eval_method, r.lec_l, r.lec_e, r.lec_c, r.lec_d, r.risk_level, r.legal_basis,
                    r.matrix_likelihood, r.matrix_severity, r.matrix_level
             FROM dp_risk_items r
             JOIN dp_activities a ON a.id = r.activity_id AND a.company_id = r.company_id
             WHERE r.company_id = ?1 ORDER BY r.id",
        )
        .map_err(sql_err)?;
    let risk_rows = risk_query
        .query_map([company_id], |row| {
            Ok(RiskRow {
                id: row.get(0)?,
                activity_id: row.get(1)?,
                activity_name: row.get(2)?,
                hazard_source: row.get(3)?,
                hazard_category: row.get(4)?,
                accident_type: row.get(5)?,
                eval_method: row.get(6)?,
                lec_l: row.get(7)?,
                lec_e: row.get(8)?,
                lec_c: row.get(9)?,
                lec_d: row.get(10)?,
                risk_level: row.get(11)?,
                legal_basis: row.get(12)?,
                matrix_likelihood: row.get(13)?,
                matrix_severity: row.get(14)?,
                matrix_level: row.get(15)?,
            })
        })
        .map_err(sql_err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(sql_err)?;
    risks.extend(risk_rows);
    drop(risk_query);
    let mut inspections = Vec::new();
    let mut inspection_query = conn
        .prepare(
            "SELECT i.id, i.risk_item_id, r.activity_id, a.name, r.hazard_source, i.content, i.standard,
                    i.method, i.frequency, i.control_level, i.responsible_role
             FROM dp_inspection_items i
             JOIN dp_risk_items r ON r.id = i.risk_item_id AND r.company_id = i.company_id
             JOIN dp_activities a ON a.id = r.activity_id AND a.company_id = r.company_id
             WHERE i.company_id = ?1 ORDER BY i.id",
        )
        .map_err(sql_err)?;
    inspections.extend(
        inspection_query
            .query_map([company_id], |row| {
                Ok(InspectionRow {
                    id: row.get(0)?,
                    risk_item_id: row.get(1)?,
                    activity_id: row.get(2)?,
                    activity_name: row.get(3)?,
                    hazard_source: row.get(4)?,
                    content: row.get(5)?,
                    standard: row.get(6)?,
                    method: row.get(7)?,
                    frequency: row.get(8)?,
                    control_level: row.get(9)?,
                    responsible_role: row.get(10)?,
                })
            })
            .map_err(sql_err)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(sql_err)?,
    );
    drop(inspection_query);
    let mut controls = Vec::new();
    let mut control_query = conn
        .prepare(
            "SELECT c.id, c.risk_item_id, c.hierarchy, c.control_level, c.content, c.responsible_role
             FROM dp_control_measures c
             JOIN dp_risk_items r ON r.id = c.risk_item_id
             JOIN dp_activities a ON a.id = r.activity_id AND a.company_id = r.company_id
             WHERE r.company_id = ?1 ORDER BY c.id",
        )
        .map_err(sql_err)?;
    controls.extend(
        control_query
            .query_map([company_id], |row| {
                Ok(ControlRow {
                    id: row.get(0)?,
                    risk_item_id: row.get(1)?,
                    hierarchy: row.get(2)?,
                    control_level: row.get(3)?,
                    content: row.get(4)?,
                    responsible_role: row.get(5)?,
                })
            })
            .map_err(sql_err)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(sql_err)?,
    );
    drop(control_query);
    let _ = params![];
    if let Some(limits) = limits {
        enforce_limits(&risks, &inspections, &controls, limits)?;
    }
    let name = match active {
        Some(company) if company.id == company_id => company.name.to_string(),
        _ => company_id.to_string(),
    };
    Ok(RiskExportSnapshot {
        activity_count: activity_count as usize,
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
