use crate::db::RiskDb;
use crate::error::AppError;
use crate::snapshot::{level_label, read_risk_export_snapshot, ActiveCompany, RiskExportSnapshot};

#[derive(Debug, Clone, PartialEq)]
pub enum Cell {
    Empty,
    Text(String),
    Int(i64),
    Number(f64),
}

pub struct Workbook {
    pub risk_sheet: Vec<Vec<Cell>>,
    pub inspection_sheet: Vec<Vec<Cell>>,
    pub risk_summary: Vec<(String, Cell)>,
    pub inspection_summary: Vec<(String, Cell)>,
}

fn text(value: impl Into<String>) -> Cell {
    Cell::Text(value.into())
}

fn opt_number(value: Option<f64>) -> Cell {
    match value {
        Some(number) => Cell::Number(number),
        None => Cell::Empty,
    }
}

fn opt_text(value: &Option<String>) -> Cell {
    match value {
        Some(text) => Cell::Text(text.clone()),
        None => Cell::Empty,
    }
}

pub fn build_risk_workbook(
    db: &RiskDb,
    session_company_id: &str,
    company_id: &str,
    active: Option<&ActiveCompany<'_>>,
    time: String,
) -> Result<Workbook, AppError> {
    let snapshot = db.with_conn(|conn| {
        read_risk_export_snapshot(conn, session_company_id, company_id, active, None, time)
    })?;
    let mut risk_sheet = vec![vec![
        text("风险ID"),
        text("活动ID"),
        text("作业活动"),
        text("危险源"),
        text("危险源类别"),
        text("事故类型"),
        text("评价方法"),
        text("L"),
        text("E"),
        text("C"),
        text("实际D"),
        text("风险等级"),
        text("法规依据"),
        text("管控措施"),
        text("责任岗位"),
        text("矩阵可能性"),
        text("矩阵严重性"),
        text("矩阵等级"),
    ]];
    for risk in &snapshot.risks {
        let controls: Vec<_> = snapshot
            .controls
            .iter()
            .filter(|control| control.risk_item_id == risk.id)
            .collect();
        risk_sheet.push(vec![
            Cell::Int(risk.id),
            Cell::Int(risk.activity_id),
            text(&risk.activity_name),
            text(&risk.hazard_source),
            text(&risk.hazard_category),
            text(&risk.accident_type),
            text(&risk.eval_method),
            opt_number(risk.lec_l),
            opt_number(risk.lec_e),
            opt_number(risk.lec_c),
            opt_number(risk.lec_d),
            text(level_label(&risk.risk_level)),
            opt_text(&risk.legal_basis),
            text(
                controls
                    .iter()
                    .map(|control| control.content.as_str())
                    .collect::<Vec<_>>()
                    .join("\n"),
            ),
            text(
                controls
                    .iter()
                    .map(|control| control.responsible_role.as_deref().unwrap_or(""))
                    .collect::<Vec<_>>()
                    .join("\n"),
            ),
            opt_text(&risk.matrix_likelihood),
            opt_text(&risk.matrix_severity),
            opt_text(&risk.matrix_level),
        ]);
    }
    let mut inspection_sheet = vec![vec![
        text("排查项ID"),
        text("风险ID"),
        text("活动ID"),
        text("作业活动"),
        text("危险源"),
        text("检查内容"),
        text("检查标准"),
        text("检查方式"),
        text("频率"),
        text("管控层级"),
        text("责任岗位"),
    ]];
    for item in &snapshot.inspections {
        inspection_sheet.push(vec![
            Cell::Int(item.id),
            Cell::Int(item.risk_item_id),
            Cell::Int(item.activity_id),
            text(&item.activity_name),
            text(&item.hazard_source),
            text(&item.content),
            text(&item.standard),
            text(item.method.clone().unwrap_or_default()),
            text(&item.frequency),
            text(&item.control_level),
            text(item.responsible_role.clone().unwrap_or_default()),
        ]);
    }
    Ok(Workbook {
        risk_summary: summary(&snapshot, company_id, snapshot.risks.len()),
        inspection_summary: summary(&snapshot, company_id, snapshot.inspections.len()),
        risk_sheet,
        inspection_sheet,
    })
}

fn summary(
    snapshot: &RiskExportSnapshot,
    company_id: &str,
    detail_count: usize,
) -> Vec<(String, Cell)> {
    let mut rows = vec![
        ("企业".to_string(), text(&snapshot.name)),
        ("企业ID".to_string(), text(company_id)),
        ("导出时间".to_string(), text(&snapshot.time)),
        (
            "活动数量".to_string(),
            Cell::Int(snapshot.activity_count as i64),
        ),
        (
            "风险数量".to_string(),
            Cell::Int(snapshot.risks.len() as i64),
        ),
        (
            "排查项数量".to_string(),
            Cell::Int(snapshot.inspections.len() as i64),
        ),
        ("本表明细数量".to_string(), Cell::Int(detail_count as i64)),
    ];
    for (key, label) in crate::snapshot::RISK_LEVELS {
        let count = snapshot
            .risks
            .iter()
            .filter(|risk| risk.risk_level == *key)
            .count() as i64;
        rows.push(((*label).to_string(), Cell::Int(count)));
    }
    let ungraded = snapshot
        .risks
        .iter()
        .filter(|risk| {
            crate::snapshot::RISK_LEVELS
                .iter()
                .all(|(key, _)| risk.risk_level != *key)
        })
        .count() as i64;
    rows.push(("未分级".to_string(), Cell::Int(ungraded)));
    rows.push((
        "评分规则".to_string(),
        text("LEC D=L×E×C；D值和风险等级采用保存值。"),
    ));
    rows
}
