use serde_json::Value;

use crate::error::PermitError;
use crate::model::{LifecycleInput, NewWorkPermit, WorkPermitAction, WorkPermitUpdate};
use crate::timeutil::{parse_permit_time_json, JS_DATE_MAX_MILLIS};

const SHORT_TEXT: usize = 20_000;

/// 对照创建、更新和生命周期三个通道的参数形状。多出来的字段、文本时间和越界毫秒都是 `INVALID_PARAMS`。
pub fn parse_create_permit(value: &Value) -> Result<NewWorkPermit, PermitError> {
    let object = expect_object(
        value,
        &[
            "companyId",
            "workTypeId",
            "workLocation",
            "workStartTime",
            "workEndTime",
            "workContent",
            "workAreaDescription",
            "applicantName",
            "applicantDepartment",
            "applicantPhone",
        ],
    )?;
    Ok(NewWorkPermit {
        company_id: required_id(object, "companyId")?,
        work_type_id: required_id(object, "workTypeId")?,
        work_location: required_text(object, "workLocation")?,
        work_start_time: required_time(object, "workStartTime", false)?,
        work_end_time: required_time(object, "workEndTime", false)?,
        work_content: required_text(object, "workContent")?,
        work_area_description: optional_text(object, "workAreaDescription")?,
        applicant_name: required_text(object, "applicantName")?,
        applicant_department: optional_text(object, "applicantDepartment")?,
        applicant_phone: optional_text(object, "applicantPhone")?,
    })
}

pub fn parse_update_permit(value: &Value) -> Result<WorkPermitUpdate, PermitError> {
    let object = expect_object(
        value,
        &[
            "expectedRevision",
            "workTypeId",
            "workLocation",
            "workStartTime",
            "workEndTime",
            "workContent",
            "workAreaDescription",
            "applicantName",
            "applicantDepartment",
            "applicantPhone",
        ],
    )?;
    Ok(WorkPermitUpdate {
        expected_revision: required_revision(object)?,
        work_type_id: optional_id(object, "workTypeId")?,
        work_location: optional_present_text(object, "workLocation")?,
        work_start_time: optional_time(object, "workStartTime")?,
        work_end_time: optional_time(object, "workEndTime")?,
        work_content: optional_present_text(object, "workContent")?,
        work_area_description: optional_present_text(object, "workAreaDescription")?,
        applicant_name: optional_present_text(object, "applicantName")?,
        applicant_department: optional_present_text(object, "applicantDepartment")?,
        applicant_phone: optional_present_text(object, "applicantPhone")?,
    })
}

pub fn parse_lifecycle(value: &Value) -> Result<LifecycleInput, PermitError> {
    let object = expect_object(
        value,
        &["id", "expectedRevision", "action", "actor", "note"],
    )?;
    let action = object.get("action").and_then(Value::as_str).unwrap_or("");
    let Some(action) = WorkPermitAction::parse(action) else {
        return Err(PermitError::invalid_params("许可流程操作无效"));
    };
    let actor = required_bounded(object, "actor", 300)?;
    let note = required_bounded(object, "note", 10_000)?;
    if actor.trim().is_empty() || note.trim().is_empty() {
        return Err(PermitError::invalid_params("请填写操作人和说明"));
    }
    Ok(LifecycleInput {
        id: required_id(object, "id")?,
        expected_revision: required_revision(object)?,
        action,
        actor: actor.trim().to_string(),
        note: note.trim().to_string(),
    })
}

fn expect_object<'a>(
    value: &'a Value,
    allowed: &[&str],
) -> Result<&'a serde_json::Map<String, Value>, PermitError> {
    let Some(object) = value.as_object() else {
        return Err(PermitError::invalid_params("参数无效"));
    };
    if object.len() > 2_000 {
        return Err(PermitError::invalid_params("IPC 对象字段过多"));
    }
    for key in object.keys() {
        if !allowed.contains(&key.as_str())
            || key == "__proto__"
            || key == "prototype"
            || key == "constructor"
        {
            return Err(PermitError::invalid_params("只能修改作业申请的基本资料"));
        }
    }
    Ok(object)
}

fn required_id(object: &serde_json::Map<String, Value>, key: &str) -> Result<String, PermitError> {
    let text = object
        .get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| PermitError::invalid_params("参数无效"))?;
    let trimmed = text.trim();
    if trimmed.is_empty() || trimmed.len() > 256 {
        return Err(PermitError::invalid_params("参数无效"));
    }
    Ok(trimmed.to_string())
}

fn optional_id(
    object: &serde_json::Map<String, Value>,
    key: &str,
) -> Result<Option<String>, PermitError> {
    if !object.contains_key(key) {
        return Ok(None);
    }
    Ok(Some(required_id(object, key)?))
}

fn required_text(
    object: &serde_json::Map<String, Value>,
    key: &str,
) -> Result<String, PermitError> {
    let text = object
        .get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| PermitError::invalid_params("参数无效"))?;
    if text.len() > SHORT_TEXT {
        return Err(PermitError::invalid_params("参数无效"));
    }
    Ok(text.to_string())
}

fn optional_text(
    object: &serde_json::Map<String, Value>,
    key: &str,
) -> Result<Option<String>, PermitError> {
    match object.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(text)) if text.len() <= SHORT_TEXT => Ok(if text.is_empty() {
            None
        } else {
            Some(text.clone())
        }),
        Some(_) => Err(PermitError::invalid_params("参数无效")),
    }
}

fn optional_present_text(
    object: &serde_json::Map<String, Value>,
    key: &str,
) -> Result<Option<String>, PermitError> {
    if !object.contains_key(key) {
        return Ok(None);
    }
    match object.get(key) {
        Some(Value::String(text)) if text.len() <= SHORT_TEXT => Ok(Some(text.clone())),
        _ => Err(PermitError::invalid_params("参数无效")),
    }
}

fn required_time(
    object: &serde_json::Map<String, Value>,
    key: &str,
    update: bool,
) -> Result<i64, PermitError> {
    let value = object
        .get(key)
        .ok_or_else(|| PermitError::invalid_params("参数无效"))?;
    if value.is_null() {
        return Err(PermitError::invalid_params("参数无效"));
    }
    let millis = parse_permit_time_json(value, update)?;
    if millis > JS_DATE_MAX_MILLIS {
        return Err(PermitError::invalid_params("参数无效"));
    }
    Ok(millis)
}

fn optional_time(
    object: &serde_json::Map<String, Value>,
    key: &str,
) -> Result<Option<i64>, PermitError> {
    if !object.contains_key(key) {
        return Ok(None);
    }
    Ok(Some(required_time(object, key, true)?))
}

fn required_revision(object: &serde_json::Map<String, Value>) -> Result<i64, PermitError> {
    let value = object
        .get("expectedRevision")
        .and_then(Value::as_f64)
        .ok_or_else(|| PermitError::invalid_params("参数无效"))?;
    if !value.is_finite()
        || value.fract() != 0.0
        || value < 0.0
        || value > JS_DATE_MAX_MILLIS as f64
    {
        return Err(PermitError::invalid_params("参数无效"));
    }
    Ok(value as i64)
}

fn required_bounded(
    object: &serde_json::Map<String, Value>,
    key: &str,
    max: usize,
) -> Result<String, PermitError> {
    let text = object
        .get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| PermitError::invalid_params("参数无效"))?;
    if text.len() > max {
        return Err(PermitError::invalid_params("参数无效"));
    }
    Ok(text.to_string())
}
