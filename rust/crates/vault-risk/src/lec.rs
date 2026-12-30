use crate::error::{invalid, AppError};
use crate::types::{RiskItem, RiskLevel};

pub fn calculate_risk_candidate_lec(l: f64, e: f64, c: f64) -> (f64, RiskLevel) {
    let lec_d = l * e * c;
    let level = if lec_d > 160.0 {
        RiskLevel::Red
    } else if lec_d > 70.0 {
        RiskLevel::Orange
    } else if lec_d > 20.0 {
        RiskLevel::Yellow
    } else {
        RiskLevel::Blue
    };
    (lec_d, level)
}

pub fn validate_lec(l: f64, e: f64, c: f64) -> Result<(), AppError> {
    if !l.is_finite()
        || !(0.1..=10.0).contains(&l)
        || !e.is_finite()
        || !(0.5..=10.0).contains(&e)
        || !c.is_finite()
        || !(1.0..=100.0).contains(&c)
    {
        return Err(invalid(
            "请填写有效的 L、E、C 参数（L 0.1–10、E 0.5–10、C 1–100）",
        ));
    }
    Ok(())
}

fn truthy(value: Option<f64>) -> bool {
    value.is_some_and(|number| number != 0.0 && !number.is_nan())
}

/// 与现有评价页一致：三项都是非 0 数值时重算 D 和等级。
pub fn apply_lec_change(
    item: &mut RiskItem,
    field: &str,
    value: f64,
    reason: Option<&str>,
) -> Result<(), AppError> {
    match field {
        "lecL" => item.lec_l = Some(value),
        "lecE" => item.lec_e = Some(value),
        "lecC" => item.lec_c = Some(value),
        _ => return Err(invalid("请求参数无效")),
    }
    if truthy(item.lec_l) && truthy(item.lec_e) && truthy(item.lec_c) {
        let (lec_d, level) = calculate_risk_candidate_lec(
            item.lec_l.unwrap(),
            item.lec_e.unwrap(),
            item.lec_c.unwrap(),
        );
        item.lec_d = Some(lec_d);
        item.risk_level = level.as_str().to_string();
        item.ai_adjusted = 1;
        item.adjust_reason = Some(reason.unwrap_or("人工调整LEC参数").to_string());
    }
    Ok(())
}

pub fn apply_risk_level(
    item: &mut RiskItem,
    level: &str,
    reason: Option<&str>,
) -> Result<(), AppError> {
    if !crate::types::risk_level_ok(level) {
        return Err(invalid("请求参数无效"));
    }
    item.risk_level = level.to_string();
    item.ai_adjusted = 1;
    item.adjust_reason = Some(reason.unwrap_or("人工调整风险等级").to_string());
    Ok(())
}

/// 仅当已有条目的 `eval_method` 为 `matrix` 时改矩阵字段。
pub fn apply_risk_matrix(
    item: &mut RiskItem,
    likelihood: &str,
    severity: &str,
    matrix_level: &str,
    risk_level: Option<&str>,
    reason: Option<&str>,
) -> Result<(), AppError> {
    if item.eval_method != "matrix" {
        return Err(invalid("当前风险条目不是风险矩阵评价"));
    }
    let likelihood = crate::types::trimmed_text(likelihood, crate::types::MAX_TEXT)
        .map_err(|_| invalid("风险矩阵参数无效"))?;
    let severity = crate::types::trimmed_text(severity, crate::types::MAX_TEXT)
        .map_err(|_| invalid("风险矩阵参数无效"))?;
    let matrix_level = crate::types::trimmed_text(matrix_level, crate::types::MAX_TEXT)
        .map_err(|_| invalid("风险矩阵参数无效"))?;
    if let Some(level) = risk_level {
        if !crate::types::risk_level_ok(level) {
            return Err(invalid("请求参数无效"));
        }
        item.risk_level = level.to_string();
    }
    item.matrix_likelihood = Some(likelihood);
    item.matrix_severity = Some(severity);
    item.matrix_level = Some(matrix_level);
    item.ai_adjusted = 1;
    item.adjust_reason = Some(reason.unwrap_or("人工调整风险矩阵").to_string());
    Ok(())
}
