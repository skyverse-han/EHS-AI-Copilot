use crate::db::RiskDb;
use crate::error::{invalid, AppError};
use crate::repo::{self, require_company};
use crate::types::{
    activity_source_ok, activity_status_ok, activity_type_ok, trimmed_text, Activity, MAX_TEXT,
};

pub fn list_activities(db: &RiskDb, company_id: &str) -> Result<Vec<Activity>, AppError> {
    db.with_conn(|conn| {
        require_company(conn, company_id)?;
        repo::list_activities(conn, company_id)
    })
}

#[derive(Debug, Clone)]
pub struct ActivityInput {
    pub id: Option<i64>,
    pub company_id: String,
    pub name: String,
    pub activity_type: String,
    pub sort_order: i64,
    pub status: String,
    pub source: String,
}

pub fn save_activities(
    db: &RiskDb,
    company_id: &str,
    activities: &[ActivityInput],
) -> Result<Vec<Activity>, AppError> {
    db.transaction(|conn| {
        require_company(conn, company_id)?;
        let mut saved = Vec::with_capacity(activities.len());
        for activity in activities {
            if activity.company_id != company_id {
                return Err(invalid("企业与数据库不匹配"));
            }
            let name =
                trimmed_text(&activity.name, MAX_TEXT).map_err(|_| invalid("作业活动名称无效"))?;
            if !activity_type_ok(&activity.activity_type) {
                return Err(invalid("作业活动类型无效"));
            }
            if !activity_status_ok(&activity.status) || !activity_source_ok(&activity.source) {
                return Err(invalid("作业活动参数无效"));
            }
            if let Some(id) = activity.id {
                let mut row = repo::activity(conn, id)?
                    .ok_or_else(|| invalid("作业活动不存在或不属于当前企业"))?;
                if row.company_id != company_id {
                    return Err(invalid("作业活动不存在或不属于当前企业"));
                }
                row.name = name;
                row.activity_type = activity.activity_type.clone();
                row.sort_order = activity.sort_order;
                row.status = activity.status.clone();
                row.source = activity.source.clone();
                repo::update_activity(conn, &row)?;
                saved.push(repo::activity(conn, id)?.unwrap());
            } else {
                let id = repo::insert_activity(
                    conn,
                    &Activity {
                        id: 0,
                        company_id: company_id.to_string(),
                        name,
                        activity_type: activity.activity_type.clone(),
                        sort_order: activity.sort_order,
                        status: activity.status.clone(),
                        source: activity.source.clone(),
                        created_at: String::new(),
                        updated_at: String::new(),
                    },
                )?;
                saved.push(repo::activity(conn, id)?.unwrap());
            }
        }
        Ok(saved)
    })
}

pub fn delete_activity(db: &RiskDb, company_id: &str, id: i64) -> Result<(), AppError> {
    db.transaction(|conn| {
        require_company(conn, company_id)?;
        repo::delete_activity(conn, company_id, id)
    })
}

pub fn confirm_activities(db: &RiskDb, company_id: &str) -> Result<Vec<Activity>, AppError> {
    let current = list_activities(db, company_id)?;
    let inputs = current
        .into_iter()
        .map(|activity| ActivityInput {
            id: Some(activity.id),
            company_id: activity.company_id,
            name: activity.name,
            activity_type: activity.activity_type,
            sort_order: activity.sort_order,
            status: "confirmed".to_string(),
            source: activity.source,
        })
        .collect::<Vec<_>>();
    save_activities(db, company_id, &inputs)
}
