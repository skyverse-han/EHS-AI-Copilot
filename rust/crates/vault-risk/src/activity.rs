use crate::db::Data;
use crate::error::{invalid, AppError};
use crate::types::{
    activity_source_ok, activity_status_ok, activity_type_ok, trimmed_text, Activity, MAX_TEXT,
};

fn require_company(data: &Data, company_id: &str) -> Result<(), AppError> {
    if company_id.is_empty() || data.company(company_id).is_none() {
        return Err(invalid("企业与数据库不匹配"));
    }
    Ok(())
}

pub fn list_activities(data: &Data, company_id: &str) -> Result<Vec<Activity>, AppError> {
    require_company(data, company_id)?;
    let mut rows: Vec<Activity> = data
        .activities
        .iter()
        .filter(|activity| activity.company_id == company_id)
        .cloned()
        .collect();
    rows.sort_by(|left, right| {
        left.sort_order
            .cmp(&right.sort_order)
            .then(left.id.cmp(&right.id))
    });
    Ok(rows)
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
    data: &mut Data,
    company_id: &str,
    activities: &[ActivityInput],
) -> Result<Vec<Activity>, AppError> {
    require_company(data, company_id)?;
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
            let row = data
                .activity_mut(id)
                .ok_or_else(|| invalid("作业活动不存在或不属于当前企业"))?;
            if row.company_id != company_id {
                return Err(invalid("作业活动不存在或不属于当前企业"));
            }
            row.name = name;
            row.activity_type = activity.activity_type.clone();
            row.sort_order = activity.sort_order;
            row.status = activity.status.clone();
            row.source = activity.source.clone();
            row.updated_at = "datetime('now')".to_string();
            saved.push(row.clone());
        } else {
            let id = data.alloc_activity_id();
            let row = Activity {
                id,
                company_id: company_id.to_string(),
                name,
                activity_type: activity.activity_type.clone(),
                sort_order: activity.sort_order,
                status: activity.status.clone(),
                source: activity.source.clone(),
                created_at: String::new(),
                updated_at: String::new(),
            };
            data.activities.push(row.clone());
            saved.push(row);
        }
    }
    Ok(saved)
}

pub fn delete_activity(data: &mut Data, company_id: &str, id: i64) -> Result<(), AppError> {
    require_company(data, company_id)?;
    let Some(index) = data
        .activities
        .iter()
        .position(|activity| activity.id == id && activity.company_id == company_id)
    else {
        return Err(invalid("作业活动不存在或不属于当前企业"));
    };
    data.activities.remove(index);
    let risk_ids: Vec<i64> = data
        .risks
        .iter()
        .filter(|risk| risk.activity_id == id)
        .map(|risk| risk.id)
        .collect();
    data.risks.retain(|risk| risk.activity_id != id);
    data.controls
        .retain(|control| !risk_ids.contains(&control.risk_item_id));
    data.inspections
        .retain(|item| !risk_ids.contains(&item.risk_item_id));
    Ok(())
}

pub fn confirm_activities(data: &mut Data, company_id: &str) -> Result<Vec<Activity>, AppError> {
    let inputs: Vec<ActivityInput> = list_activities(data, company_id)?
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
        .collect();
    save_activities(data, company_id, &inputs)
}
