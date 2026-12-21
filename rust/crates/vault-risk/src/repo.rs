use rusqlite::{params, Connection, OptionalExtension};

use crate::error::{invalid, AppError};
use crate::types::{
    Activity, Article, Company, ControlMeasure, FollowupAdoption, InspectionExecution,
    InspectionItem, RemediationEvent, RemediationEvidence, RemediationOrder, RemediationRequest,
    RiskAdoption, RiskItem, SourceSnapshot,
};

pub fn sql_err(error: rusqlite::Error) -> AppError {
    invalid(error.to_string())
}

pub fn company(conn: &Connection, id: &str) -> Result<Option<Company>, AppError> {
    conn.query_row(
        "SELECT id, name, IFNULL(industry, ''), IFNULL(scale, ''), IFNULL(contact_person, '') FROM companies WHERE id = ?1",
        [id],
        |row| {
            Ok(Company {
                id: row.get(0)?,
                name: row.get(1)?,
                industry: row.get(2)?,
                scale: row.get(3)?,
                contact_person: row.get(4)?,
            })
        },
    )
    .optional()
    .map_err(sql_err)
}

pub fn require_company(conn: &Connection, id: &str) -> Result<Company, AppError> {
    company(conn, id)?.ok_or_else(|| invalid("企业与数据库不匹配"))
}

pub fn list_activities(conn: &Connection, company_id: &str) -> Result<Vec<Activity>, AppError> {
    let mut statement = conn
        .prepare(
            "SELECT id, company_id, name, activity_type, sort_order, status, source, created_at, updated_at
             FROM dp_activities WHERE company_id = ?1 ORDER BY sort_order, id",
        )
        .map_err(sql_err)?;
    let rows = statement
        .query_map([company_id], map_activity)
        .map_err(sql_err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(sql_err)?;
    Ok(rows)
}

pub fn activity(conn: &Connection, id: i64) -> Result<Option<Activity>, AppError> {
    conn.query_row(
        "SELECT id, company_id, name, activity_type, sort_order, status, source, created_at, updated_at
         FROM dp_activities WHERE id = ?1",
        [id],
        map_activity,
    )
    .optional()
    .map_err(sql_err)
}

pub fn confirmed_activity(
    conn: &Connection,
    company_id: &str,
    id: i64,
) -> Result<Activity, AppError> {
    match activity(conn, id)? {
        Some(row) if row.company_id == company_id && row.status == "confirmed" => Ok(row),
        _ => Err(invalid("请先确认当前企业的作业活动")),
    }
}

fn map_activity(row: &rusqlite::Row<'_>) -> rusqlite::Result<Activity> {
    Ok(Activity {
        id: row.get(0)?,
        company_id: row.get(1)?,
        name: row.get(2)?,
        activity_type: row.get(3)?,
        sort_order: row.get(4)?,
        status: row.get(5)?,
        source: row.get(6)?,
        created_at: row.get(7)?,
        updated_at: row.get(8)?,
    })
}

pub fn insert_activity(conn: &Connection, activity: &Activity) -> Result<i64, AppError> {
    conn.execute(
        "INSERT INTO dp_activities (company_id, name, activity_type, sort_order, status, source)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![
            activity.company_id,
            activity.name,
            activity.activity_type,
            activity.sort_order,
            activity.status,
            activity.source
        ],
    )
    .map_err(sql_err)?;
    Ok(conn.last_insert_rowid())
}

pub fn update_activity(conn: &Connection, activity: &Activity) -> Result<(), AppError> {
    let changed = conn
        .execute(
            "UPDATE dp_activities
             SET name = ?1, activity_type = ?2, sort_order = ?3, status = ?4, source = ?5, updated_at = datetime('now')
             WHERE id = ?6 AND company_id = ?7",
            params![
                activity.name,
                activity.activity_type,
                activity.sort_order,
                activity.status,
                activity.source,
                activity.id,
                activity.company_id
            ],
        )
        .map_err(sql_err)?;
    if changed == 0 {
        return Err(invalid("作业活动不存在或不属于当前企业"));
    }
    Ok(())
}

pub fn delete_activity(conn: &Connection, company_id: &str, id: i64) -> Result<(), AppError> {
    let changed = conn
        .execute(
            "DELETE FROM dp_activities WHERE id = ?1 AND company_id = ?2",
            params![id, company_id],
        )
        .map_err(sql_err)?;
    if changed == 0 {
        return Err(invalid("作业活动不存在或不属于当前企业"));
    }
    Ok(())
}

pub fn list_risks(
    conn: &Connection,
    company_id: &str,
    activity_id: i64,
) -> Result<Vec<RiskItem>, AppError> {
    let mut statement = conn
        .prepare(
            "SELECT id, activity_id, company_id, hazard_source, hazard_category, accident_type, eval_method,
                    lec_l, lec_e, lec_c, lec_d, matrix_likelihood, matrix_severity, matrix_level, risk_level,
                    legal_basis, ai_adjusted, adjust_reason
             FROM dp_risk_items WHERE company_id = ?1 AND activity_id = ?2 ORDER BY id",
        )
        .map_err(sql_err)?;
    let rows = statement
        .query_map(params![company_id, activity_id], map_risk)
        .map_err(sql_err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(sql_err)?;
    Ok(rows)
}

pub fn risk(conn: &Connection, id: i64) -> Result<Option<RiskItem>, AppError> {
    conn.query_row(
        "SELECT id, activity_id, company_id, hazard_source, hazard_category, accident_type, eval_method,
                lec_l, lec_e, lec_c, lec_d, matrix_likelihood, matrix_severity, matrix_level, risk_level,
                legal_basis, ai_adjusted, adjust_reason
         FROM dp_risk_items WHERE id = ?1",
        [id],
        map_risk,
    )
    .optional()
    .map_err(sql_err)
}

pub fn owned_risk(conn: &Connection, company_id: &str, id: i64) -> Result<RiskItem, AppError> {
    let Some(row) = risk(conn, id)? else {
        return Err(invalid("风险条目不存在或不属于当前企业"));
    };
    let activity = activity(conn, row.activity_id)?
        .ok_or_else(|| invalid("风险条目不存在或不属于当前企业"))?;
    if row.company_id != company_id || activity.company_id != row.company_id {
        return Err(invalid("风险条目不存在或不属于当前企业"));
    }
    Ok(row)
}

fn map_risk(row: &rusqlite::Row<'_>) -> rusqlite::Result<RiskItem> {
    Ok(RiskItem {
        id: row.get(0)?,
        activity_id: row.get(1)?,
        company_id: row.get(2)?,
        hazard_source: row.get(3)?,
        hazard_category: row.get(4)?,
        accident_type: row.get(5)?,
        eval_method: row.get(6)?,
        lec_l: row.get(7)?,
        lec_e: row.get(8)?,
        lec_c: row.get(9)?,
        lec_d: row.get(10)?,
        matrix_likelihood: row.get(11)?,
        matrix_severity: row.get(12)?,
        matrix_level: row.get(13)?,
        risk_level: row.get(14)?,
        legal_basis: row.get(15)?,
        ai_adjusted: row.get(16)?,
        adjust_reason: row.get(17)?,
    })
}

pub fn insert_risk(conn: &Connection, item: &RiskItem) -> Result<i64, AppError> {
    conn.execute(
        "INSERT INTO dp_risk_items (
            activity_id, company_id, hazard_source, hazard_category, accident_type, eval_method,
            lec_l, lec_e, lec_c, lec_d, matrix_likelihood, matrix_severity, matrix_level, risk_level,
            legal_basis, ai_adjusted, adjust_reason
         ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17)",
        params![
            item.activity_id,
            item.company_id,
            item.hazard_source,
            item.hazard_category,
            item.accident_type,
            item.eval_method,
            item.lec_l,
            item.lec_e,
            item.lec_c,
            item.lec_d,
            item.matrix_likelihood,
            item.matrix_severity,
            item.matrix_level,
            item.risk_level,
            item.legal_basis,
            item.ai_adjusted,
            item.adjust_reason
        ],
    )
    .map_err(sql_err)?;
    Ok(conn.last_insert_rowid())
}

pub fn update_risk(conn: &Connection, item: &RiskItem) -> Result<(), AppError> {
    conn.execute(
        "UPDATE dp_risk_items SET
            hazard_source=?1, hazard_category=?2, accident_type=?3, eval_method=?4,
            lec_l=?5, lec_e=?6, lec_c=?7, lec_d=?8, matrix_likelihood=?9, matrix_severity=?10,
            matrix_level=?11, risk_level=?12, legal_basis=?13, ai_adjusted=?14, adjust_reason=?15,
            updated_at=datetime('now')
         WHERE id=?16",
        params![
            item.hazard_source,
            item.hazard_category,
            item.accident_type,
            item.eval_method,
            item.lec_l,
            item.lec_e,
            item.lec_c,
            item.lec_d,
            item.matrix_likelihood,
            item.matrix_severity,
            item.matrix_level,
            item.risk_level,
            item.legal_basis,
            item.ai_adjusted,
            item.adjust_reason,
            item.id
        ],
    )
    .map_err(sql_err)?;
    Ok(())
}

pub fn delete_risk(conn: &Connection, id: i64) -> Result<(), AppError> {
    conn.execute("DELETE FROM dp_risk_items WHERE id = ?1", [id])
        .map_err(sql_err)?;
    Ok(())
}

pub fn list_controls(
    conn: &Connection,
    risk_item_id: i64,
) -> Result<Vec<ControlMeasure>, AppError> {
    let mut statement = conn
        .prepare(
            "SELECT id, risk_item_id, hierarchy, control_level, content, responsible_role
             FROM dp_control_measures WHERE risk_item_id = ?1 ORDER BY id",
        )
        .map_err(sql_err)?;
    let rows = statement
        .query_map([risk_item_id], |row| {
            Ok(ControlMeasure {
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
        .map_err(sql_err)?;
    Ok(rows)
}

pub fn control(conn: &Connection, id: i64) -> Result<Option<ControlMeasure>, AppError> {
    conn.query_row(
        "SELECT id, risk_item_id, hierarchy, control_level, content, responsible_role FROM dp_control_measures WHERE id = ?1",
        [id],
        |row| {
            Ok(ControlMeasure {
                id: row.get(0)?,
                risk_item_id: row.get(1)?,
                hierarchy: row.get(2)?,
                control_level: row.get(3)?,
                content: row.get(4)?,
                responsible_role: row.get(5)?,
            })
        },
    )
    .optional()
    .map_err(sql_err)
}

pub fn insert_control(conn: &Connection, item: &ControlMeasure) -> Result<i64, AppError> {
    conn.execute(
        "INSERT INTO dp_control_measures (risk_item_id, hierarchy, control_level, content, responsible_role)
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![item.risk_item_id, item.hierarchy, item.control_level, item.content, item.responsible_role],
    )
    .map_err(sql_err)?;
    Ok(conn.last_insert_rowid())
}

pub fn update_control(conn: &Connection, item: &ControlMeasure) -> Result<(), AppError> {
    let changed = conn
        .execute(
            "UPDATE dp_control_measures
             SET hierarchy=?1, control_level=?2, content=?3, responsible_role=?4, updated_at=datetime('now')
             WHERE id=?5 AND risk_item_id=?6",
            params![item.hierarchy, item.control_level, item.content, item.responsible_role, item.id, item.risk_item_id],
        )
        .map_err(sql_err)?;
    if changed == 0 {
        return Err(invalid("条目不存在或不属于当前企业和风险"));
    }
    Ok(())
}

pub fn delete_control(conn: &Connection, id: i64) -> Result<(), AppError> {
    conn.execute("DELETE FROM dp_control_measures WHERE id = ?1", [id])
        .map_err(sql_err)?;
    Ok(())
}

pub fn list_inspections(
    conn: &Connection,
    company_id: &str,
    risk_item_id: i64,
) -> Result<Vec<InspectionItem>, AppError> {
    let mut statement = conn
        .prepare(
            "SELECT id, risk_item_id, company_id, frequency, control_level, content, standard, method, responsible_role
             FROM dp_inspection_items WHERE company_id = ?1 AND risk_item_id = ?2 ORDER BY id",
        )
        .map_err(sql_err)?;
    let rows = statement
        .query_map(params![company_id, risk_item_id], map_inspection)
        .map_err(sql_err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(sql_err)?;
    Ok(rows)
}

pub fn inspection(conn: &Connection, id: i64) -> Result<Option<InspectionItem>, AppError> {
    conn.query_row(
        "SELECT id, risk_item_id, company_id, frequency, control_level, content, standard, method, responsible_role
         FROM dp_inspection_items WHERE id = ?1",
        [id],
        map_inspection,
    )
    .optional()
    .map_err(sql_err)
}

fn map_inspection(row: &rusqlite::Row<'_>) -> rusqlite::Result<InspectionItem> {
    Ok(InspectionItem {
        id: row.get(0)?,
        risk_item_id: row.get(1)?,
        company_id: row.get(2)?,
        frequency: row.get(3)?,
        control_level: row.get(4)?,
        content: row.get(5)?,
        standard: row.get(6)?,
        method: row.get(7)?,
        responsible_role: row.get(8)?,
    })
}

pub fn insert_inspection(conn: &Connection, item: &InspectionItem) -> Result<i64, AppError> {
    conn.execute(
        "INSERT INTO dp_inspection_items (risk_item_id, company_id, frequency, control_level, content, standard, method, responsible_role)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8)",
        params![
            item.risk_item_id,
            item.company_id,
            item.frequency,
            item.control_level,
            item.content,
            item.standard,
            item.method,
            item.responsible_role
        ],
    )
    .map_err(sql_err)?;
    Ok(conn.last_insert_rowid())
}

pub fn update_inspection(conn: &Connection, item: &InspectionItem) -> Result<(), AppError> {
    let changed = conn
        .execute(
            "UPDATE dp_inspection_items SET frequency=?1, control_level=?2, content=?3, standard=?4, method=?5,
             responsible_role=?6, updated_at=datetime('now') WHERE id=?7 AND company_id=?8 AND risk_item_id=?9",
            params![
                item.frequency,
                item.control_level,
                item.content,
                item.standard,
                item.method,
                item.responsible_role,
                item.id,
                item.company_id,
                item.risk_item_id
            ],
        )
        .map_err(sql_err)?;
    if changed == 0 {
        return Err(invalid("条目不存在或不属于当前企业和风险"));
    }
    Ok(())
}

pub fn delete_inspection(conn: &Connection, id: i64) -> Result<(), AppError> {
    conn.execute("DELETE FROM dp_inspection_items WHERE id = ?1", [id])
        .map_err(sql_err)?;
    Ok(())
}

pub fn article(conn: &Connection, id: &str) -> Result<Option<Article>, AppError> {
    conn.query_row(
        "SELECT a.id, a.regulation_file_id, a.article_number, IFNULL(a.title, ''), a.content, IFNULL(a.content_hash, ''),
                r.regulation_name, a.is_compliant, a.assessment_status
         FROM articles a JOIN regulation_files r ON r.id = a.regulation_file_id WHERE a.id = ?1",
        [id],
        |row| {
            Ok(Article {
                id: row.get(0)?,
                regulation_file_id: row.get(1)?,
                article_number: row.get(2)?,
                title: row.get(3)?,
                content: row.get(4)?,
                content_hash: row.get(5)?,
                regulation_name: row.get(6)?,
                is_compliant: row.get(7)?,
                assessment_status: row.get(8)?,
            })
        },
    )
    .optional()
    .map_err(sql_err)
}

pub fn search_articles(
    conn: &Connection,
    query: &str,
    file_ids: Option<&[String]>,
) -> Result<Vec<Article>, AppError> {
    if query.is_empty() {
        return Ok(Vec::new());
    }
    if let Some(ids) = file_ids {
        if ids.is_empty() {
            return Ok(Vec::new());
        }
    }
    let file_json =
        file_ids.map(|ids| serde_json::to_string(ids).unwrap_or_else(|_| "[]".to_string()));
    let mut statement = conn
        .prepare(
            "SELECT a.id, a.regulation_file_id, a.article_number, IFNULL(a.title, ''), a.content, IFNULL(a.content_hash, ''),
                    r.regulation_name, a.is_compliant, a.assessment_status
             FROM articles a JOIN regulation_files r ON r.id = a.regulation_file_id
             WHERE instr(a.content, ?1) > 0
               AND (?2 IS NULL OR a.regulation_file_id IN (SELECT value FROM json_each(?2)))
             ORDER BY a.id LIMIT 6",
        )
        .map_err(sql_err)?;
    let rows = statement
        .query_map(params![query, file_json], |row| {
            Ok(Article {
                id: row.get(0)?,
                regulation_file_id: row.get(1)?,
                article_number: row.get(2)?,
                title: row.get(3)?,
                content: row.get(4)?,
                content_hash: row.get(5)?,
                regulation_name: row.get(6)?,
                is_compliant: row.get(7)?,
                assessment_status: row.get(8)?,
            })
        })
        .map_err(sql_err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(sql_err)?;
    Ok(rows)
}

pub fn profile_json(conn: &Connection, company_id: &str) -> Result<Option<String>, AppError> {
    conn.query_row(
        "SELECT profile_json FROM risk_company_profiles WHERE company_id = ?1",
        [company_id],
        |row| row.get(0),
    )
    .optional()
    .map_err(sql_err)
}

pub fn save_profile_json(conn: &Connection, company_id: &str, json: &str) -> Result<(), AppError> {
    conn.execute(
        "INSERT INTO risk_company_profiles (company_id, profile_json) VALUES (?1, ?2)
         ON CONFLICT(company_id) DO UPDATE SET profile_json = excluded.profile_json",
        params![company_id, json],
    )
    .map_err(sql_err)?;
    Ok(())
}

pub fn insert_execution(
    conn: &Connection,
    execution: &InspectionExecution,
) -> Result<(), AppError> {
    let payload = serde_json::to_string(execution).map_err(|error| invalid(error.to_string()))?;
    conn.execute(
        "INSERT INTO inspection_executions (id, company_id, payload, created_at) VALUES (?1, ?2, ?3, ?4)",
        params![execution.id, execution.company_id, payload, execution.inspected_at],
    )
    .map_err(sql_err)?;
    Ok(())
}

pub fn list_executions(
    conn: &Connection,
    company_id: &str,
) -> Result<Vec<InspectionExecution>, AppError> {
    let mut statement = conn
        .prepare(
            "SELECT payload FROM inspection_executions WHERE company_id = ?1 ORDER BY created_at DESC LIMIT 1000",
        )
        .map_err(sql_err)?;
    let rows = statement
        .query_map([company_id], |row| row.get::<_, String>(0))
        .map_err(sql_err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(sql_err)?;
    rows.into_iter()
        .map(|payload| serde_json::from_str(&payload).map_err(|error| invalid(error.to_string())))
        .collect()
}

pub fn execution(
    conn: &Connection,
    company_id: &str,
    id: &str,
) -> Result<Option<InspectionExecution>, AppError> {
    let payload: Option<String> = conn
        .query_row(
            "SELECT payload FROM inspection_executions WHERE id = ?1 AND company_id = ?2",
            params![id, company_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(sql_err)?;
    payload
        .map(|payload| serde_json::from_str(&payload).map_err(|error| invalid(error.to_string())))
        .transpose()
}

pub fn adoption(
    conn: &Connection,
    company_id: &str,
    candidate_id: &str,
) -> Result<Option<RiskAdoption>, AppError> {
    conn.query_row(
        "SELECT candidate_id, company_id, activity_id, activity_hash, risk_id, suggestion_json, citations_json,
                prompt_version, model, lec_l, lec_e, lec_c, lec_d, risk_level, adopted_at
         FROM risk_candidate_adoptions WHERE candidate_id = ?1 AND company_id = ?2",
        params![candidate_id, company_id],
        |row| {
            Ok(RiskAdoption {
                candidate_id: row.get(0)?,
                company_id: row.get(1)?,
                activity_id: row.get(2)?,
                activity_hash: row.get(3)?,
                risk_id: row.get(4)?,
                suggestion_json: row.get(5)?,
                citations_json: row.get(6)?,
                prompt_version: row.get(7)?,
                model: row.get(8)?,
                lec_l: row.get(9)?,
                lec_e: row.get(10)?,
                lec_c: row.get(11)?,
                lec_d: row.get(12)?,
                risk_level: row.get(13)?,
                adopted_at: row.get(14)?,
            })
        },
    )
    .optional()
    .map_err(sql_err)
}

pub fn insert_adoption(conn: &Connection, row: &RiskAdoption) -> Result<(), AppError> {
    conn.execute(
        "INSERT INTO risk_candidate_adoptions (
            candidate_id, company_id, activity_id, activity_hash, risk_id, suggestion_json, citations_json,
            prompt_version, model, lec_l, lec_e, lec_c, lec_d, risk_level, adopted_at
         ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15)",
        params![
            row.candidate_id,
            row.company_id,
            row.activity_id,
            row.activity_hash,
            row.risk_id,
            row.suggestion_json,
            row.citations_json,
            row.prompt_version,
            row.model,
            row.lec_l,
            row.lec_e,
            row.lec_c,
            row.lec_d,
            row.risk_level,
            row.adopted_at
        ],
    )
    .map_err(sql_err)?;
    Ok(())
}

pub fn followup(
    conn: &Connection,
    company_id: &str,
    candidate_id: &str,
) -> Result<Option<FollowupAdoption>, AppError> {
    conn.query_row(
        "SELECT candidate_id, company_id, kind, risk_id, item_id, control_measure_id, suggestion_json, source_json,
                source_hash, citations_json, prompt_version, model, adopted_at
         FROM risk_followup_adoptions WHERE candidate_id = ?1 AND company_id = ?2",
        params![candidate_id, company_id],
        |row| {
            Ok(FollowupAdoption {
                candidate_id: row.get(0)?,
                company_id: row.get(1)?,
                kind: row.get(2)?,
                risk_id: row.get(3)?,
                item_id: row.get(4)?,
                control_measure_id: row.get(5)?,
                suggestion_json: row.get(6)?,
                source_json: row.get(7)?,
                source_hash: row.get(8)?,
                citations_json: row.get(9)?,
                prompt_version: row.get(10)?,
                model: row.get(11)?,
                adopted_at: row.get(12)?,
            })
        },
    )
    .optional()
    .map_err(sql_err)
}

pub fn insert_followup(conn: &Connection, row: &FollowupAdoption) -> Result<(), AppError> {
    conn.execute(
        "INSERT INTO risk_followup_adoptions (
            candidate_id, company_id, kind, risk_id, item_id, control_measure_id, suggestion_json, source_json,
            source_hash, citations_json, prompt_version, model, adopted_at
         ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13)",
        params![
            row.candidate_id,
            row.company_id,
            row.kind,
            row.risk_id,
            row.item_id,
            row.control_measure_id,
            row.suggestion_json,
            row.source_json,
            row.source_hash,
            row.citations_json,
            row.prompt_version,
            row.model,
            row.adopted_at
        ],
    )
    .map_err(sql_err)?;
    Ok(())
}

pub fn request_by_id(
    conn: &Connection,
    company_id: &str,
    request_id: &str,
) -> Result<Option<RemediationRequest>, AppError> {
    conn.query_row(
        "SELECT company_id, request_id, order_id, input_json FROM remediation_requests WHERE company_id = ?1 AND request_id = ?2",
        params![company_id, request_id],
        |row| {
            Ok(RemediationRequest {
                company_id: row.get(0)?,
                request_id: row.get(1)?,
                order_id: row.get(2)?,
                input_json: row.get(3)?,
            })
        },
    )
    .optional()
    .map_err(sql_err)
}

pub fn insert_request(conn: &Connection, request: &RemediationRequest) -> Result<(), AppError> {
    conn.execute(
        "INSERT INTO remediation_requests (company_id, request_id, order_id, input_json) VALUES (?1, ?2, ?3, ?4)",
        params![request.company_id, request.request_id, request.order_id, request.input_json],
    )
    .map_err(sql_err)?;
    Ok(())
}

fn order_payload(order: &RemediationOrder) -> Result<String, AppError> {
    let value = serde_json::json!({
        "id": order.id,
        "companyId": order.company_id,
        "sourceKind": order.source_kind,
        "sourceId": order.source_id,
        "sourceSnapshot": order.source_snapshot,
        "title": order.title,
        "description": order.description,
        "responsiblePerson": order.responsible_person,
        "deadline": order.deadline,
        "plan": order.plan,
        "status": order.status,
        "revision": order.revision,
        "createdAt": order.created_at,
        "updatedAt": order.updated_at,
    });
    Ok(value.to_string())
}

pub fn insert_order(conn: &Connection, order: &RemediationOrder) -> Result<(), AppError> {
    conn.execute(
        "INSERT INTO remediation_orders (id, company_id, source_kind, source_id, status, revision, payload, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![
            order.id,
            order.company_id,
            order.source_kind,
            order.source_id,
            order.status,
            order.revision,
            order_payload(order)?,
            order.updated_at
        ],
    )
    .map_err(sql_err)?;
    Ok(())
}

pub fn update_order(conn: &Connection, order: &RemediationOrder) -> Result<(), AppError> {
    conn.execute(
        "UPDATE remediation_orders SET status=?1, revision=?2, payload=?3, updated_at=?4 WHERE id=?5 AND company_id=?6",
        params![order.status, order.revision, order_payload(order)?, order.updated_at, order.id, order.company_id],
    )
    .map_err(sql_err)?;
    Ok(())
}

pub fn insert_event(
    conn: &Connection,
    order_id: &str,
    event: &RemediationEvent,
) -> Result<(), AppError> {
    let payload = serde_json::to_string(event).map_err(|error| invalid(error.to_string()))?;
    conn.execute(
        "INSERT INTO remediation_events (id, order_id, payload) VALUES (?1, ?2, ?3)",
        params![event.id, order_id, payload],
    )
    .map_err(sql_err)?;
    Ok(())
}

pub fn insert_evidence(conn: &Connection, evidence: &RemediationEvidence) -> Result<(), AppError> {
    let payload = serde_json::json!({
        "id": evidence.id,
        "orderId": evidence.order_id,
        "fileName": evidence.file_name,
        "sha256": evidence.sha256,
        "byteSize": evidence.byte_size,
        "note": evidence.note,
        "createdAt": evidence.created_at,
    });
    conn.execute(
        "INSERT INTO remediation_evidence (id, order_id, payload, removed_at) VALUES (?1, ?2, ?3, NULL)",
        params![evidence.id, evidence.order_id, payload.to_string()],
    )
    .map_err(sql_err)?;
    Ok(())
}

pub fn mark_evidence_removed(conn: &Connection, id: &str, removed_at: i64) -> Result<(), AppError> {
    conn.execute(
        "UPDATE remediation_evidence SET removed_at = ?1 WHERE id = ?2",
        params![removed_at, id],
    )
    .map_err(sql_err)?;
    Ok(())
}

pub fn load_order(
    conn: &Connection,
    company_id: &str,
    id: &str,
) -> Result<Option<RemediationOrder>, AppError> {
    let row: Option<(String, String, String, String, i64, String, i64)> = conn
        .query_row(
            "SELECT source_kind, source_id, status, payload, revision, company_id, updated_at
             FROM remediation_orders WHERE id = ?1 AND company_id = ?2",
            params![id, company_id],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                    row.get(6)?,
                ))
            },
        )
        .optional()
        .map_err(sql_err)?;
    let Some((source_kind, source_id, status, payload, revision, owner, updated_at)) = row else {
        return Ok(None);
    };
    let value: serde_json::Value =
        serde_json::from_str(&payload).map_err(|error| invalid(error.to_string()))?;
    let snapshot = serde_json::from_value::<SourceSnapshot>(
        value
            .get("sourceSnapshot")
            .cloned()
            .unwrap_or(serde_json::Value::Null),
    )
    .unwrap_or(SourceSnapshot {
        title: String::new(),
        content: String::new(),
    });
    let events = load_events(conn, id)?;
    let evidence = load_evidence(conn, id, false)?;
    Ok(Some(RemediationOrder {
        id: id.to_string(),
        company_id: owner,
        source_kind,
        source_id,
        source_snapshot: snapshot,
        title: value
            .get("title")
            .and_then(|item| item.as_str())
            .unwrap_or("")
            .to_string(),
        description: value
            .get("description")
            .and_then(|item| item.as_str())
            .unwrap_or("")
            .to_string(),
        responsible_person: value
            .get("responsiblePerson")
            .and_then(|item| item.as_str())
            .unwrap_or("")
            .to_string(),
        deadline: value
            .get("deadline")
            .and_then(|item| item.as_str())
            .unwrap_or("")
            .to_string(),
        plan: value
            .get("plan")
            .and_then(|item| item.as_str())
            .unwrap_or("")
            .to_string(),
        status,
        revision,
        created_at: value
            .get("createdAt")
            .and_then(|item| item.as_i64())
            .unwrap_or(0),
        updated_at,
        events,
        evidence,
    }))
}

fn load_events(conn: &Connection, order_id: &str) -> Result<Vec<RemediationEvent>, AppError> {
    let mut statement = conn
        .prepare("SELECT payload FROM remediation_events WHERE order_id = ?1 ORDER BY rowid")
        .map_err(sql_err)?;
    let rows = statement
        .query_map([order_id], |row| row.get::<_, String>(0))
        .map_err(sql_err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(sql_err)?;
    rows.into_iter()
        .map(|payload| serde_json::from_str(&payload).map_err(|error| invalid(error.to_string())))
        .collect()
}

pub fn load_evidence(
    conn: &Connection,
    order_id: &str,
    include_removed: bool,
) -> Result<Vec<RemediationEvidence>, AppError> {
    let sql = if include_removed {
        "SELECT payload, removed_at FROM remediation_evidence WHERE order_id = ?1 ORDER BY rowid"
    } else {
        "SELECT payload, removed_at FROM remediation_evidence WHERE order_id = ?1 AND removed_at IS NULL ORDER BY rowid"
    };
    let mut statement = conn.prepare(sql).map_err(sql_err)?;
    let rows = statement
        .query_map([order_id], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, Option<i64>>(1)?))
        })
        .map_err(sql_err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(sql_err)?;
    rows.into_iter()
        .map(|(payload, removed_at)| {
            let mut evidence: RemediationEvidence =
                serde_json::from_str(&payload).map_err(|error| invalid(error.to_string()))?;
            evidence.removed_at = removed_at;
            Ok(evidence)
        })
        .collect()
}

pub fn evidence_anywhere(
    conn: &Connection,
    id: &str,
) -> Result<Option<(String, RemediationEvidence)>, AppError> {
    let row: Option<(String, String, Option<i64>)> = conn
        .query_row(
            "SELECT e.order_id, e.payload, e.removed_at, o.company_id
             FROM remediation_evidence e JOIN remediation_orders o ON o.id = e.order_id WHERE e.id = ?1",
            [id],
            |row| Ok((row.get::<_, String>(3)?, row.get::<_, String>(1)?, row.get::<_, Option<i64>>(2)?)),
        )
        .optional()
        .map_err(sql_err)?;
    row.map(|(company_id, payload, removed_at)| {
        let mut evidence: RemediationEvidence =
            serde_json::from_str(&payload).map_err(|error| invalid(error.to_string()))?;
        evidence.removed_at = removed_at;
        Ok((company_id, evidence))
    })
    .transpose()
}

pub fn active_order_id(
    conn: &Connection,
    company_id: &str,
    source_kind: &str,
    source_id: &str,
) -> Result<Option<String>, AppError> {
    conn.query_row(
        "SELECT id FROM remediation_orders WHERE company_id = ?1 AND source_kind = ?2 AND source_id = ?3 AND status != 'closed'",
        params![company_id, source_kind, source_id],
        |row| row.get(0),
    )
    .optional()
    .map_err(sql_err)
}

pub fn list_order_ids(conn: &Connection, company_id: &str) -> Result<Vec<(String, i64)>, AppError> {
    let mut statement = conn
        .prepare("SELECT id, updated_at FROM remediation_orders WHERE company_id = ?1 ORDER BY updated_at DESC, id DESC")
        .map_err(sql_err)?;
    let rows = statement
        .query_map([company_id], |row| Ok((row.get(0)?, row.get(1)?)))
        .map_err(sql_err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(sql_err)?;
    Ok(rows)
}

pub fn count_risks(conn: &Connection) -> Result<i64, AppError> {
    conn.query_row("SELECT COUNT(*) FROM dp_risk_items", [], |row| row.get(0))
        .map_err(sql_err)
}

pub fn count_adoptions(conn: &Connection) -> Result<i64, AppError> {
    conn.query_row("SELECT COUNT(*) FROM risk_candidate_adoptions", [], |row| {
        row.get(0)
    })
    .map_err(sql_err)
}
