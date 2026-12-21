use uuid::Uuid;

use crate::db::Data;
use crate::error::{invalid, AppError};
use crate::types::{InspectionExecution, RecordInspectionInput, SourceSnapshot};

pub fn record_inspection(
    data: &mut Data,
    company_id: &str,
    input: RecordInspectionInput,
    now: i64,
) -> Result<InspectionExecution, AppError> {
    if company_id.is_empty() || data.company(company_id).is_none() {
        return Err(invalid("企业与数据库不匹配"));
    }
    let located = data
        .inspections
        .iter()
        .find(|item| item.id == input.inspection_item_id)
        .map(|item| {
            (
                item.company_id.clone(),
                item.risk_item_id,
                item.content.clone(),
                item.standard.clone(),
            )
        });
    let Some((item_company, risk_id, title, standard)) = located else {
        return Err(invalid("检查项不存在或不属于当前企业"));
    };
    if item_company != company_id {
        return Err(invalid("检查项不存在或不属于当前企业"));
    }
    let risk_company = data.risk(risk_id).map(|risk| risk.company_id.clone());
    if risk_company.as_deref() != Some(company_id) {
        return Err(invalid("检查项不存在或不属于当前企业"));
    }
    let execution = InspectionExecution {
        id: Uuid::new_v4().to_string(),
        company_id: company_id.to_string(),
        inspection_item_id: input.inspection_item_id,
        result: input.result,
        inspector: input.inspector,
        note: input.note,
        inspected_at: input.inspected_at.unwrap_or(now),
        source_snapshot: SourceSnapshot {
            title,
            content: standard,
        },
    };
    data.executions.push(execution.clone());
    Ok(execution)
}

pub fn list_inspection_executions(
    data: &Data,
    company_id: &str,
) -> Result<Vec<InspectionExecution>, AppError> {
    if company_id.is_empty() || data.company(company_id).is_none() {
        return Err(invalid("企业与数据库不匹配"));
    }
    let mut rows: Vec<_> = data
        .executions
        .iter()
        .filter(|item| item.company_id == company_id)
        .cloned()
        .collect();
    rows.sort_by(|left, right| right.inspected_at.cmp(&left.inspected_at));
    rows.truncate(1000);
    Ok(rows)
}
