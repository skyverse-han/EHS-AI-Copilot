use uuid::Uuid;

use crate::db::RiskDb;
use crate::error::{invalid, AppError};
use crate::repo::{self, require_company};
use crate::types::{InspectionExecution, RecordInspectionInput, SourceSnapshot};

pub fn record_inspection(
    db: &RiskDb,
    company_id: &str,
    input: RecordInspectionInput,
    now: i64,
) -> Result<InspectionExecution, AppError> {
    db.transaction(|conn| {
        require_company(conn, company_id)?;
        let Some(item) = repo::inspection(conn, input.inspection_item_id)? else {
            return Err(invalid("检查项不存在或不属于当前企业"));
        };
        if item.company_id != company_id {
            return Err(invalid("检查项不存在或不属于当前企业"));
        }
        let Some(risk) = repo::risk(conn, item.risk_item_id)? else {
            return Err(invalid("检查项不存在或不属于当前企业"));
        };
        if risk.company_id != company_id {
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
                title: item.content,
                content: item.standard,
            },
        };
        repo::insert_execution(conn, &execution)?;
        Ok(execution)
    })
}

pub fn list_inspection_executions(
    db: &RiskDb,
    company_id: &str,
) -> Result<Vec<InspectionExecution>, AppError> {
    db.with_conn(|conn| {
        require_company(conn, company_id)?;
        repo::list_executions(conn, company_id)
    })
}
