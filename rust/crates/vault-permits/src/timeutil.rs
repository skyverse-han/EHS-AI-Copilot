use chrono::{DateTime, Datelike, Local, NaiveDate, NaiveDateTime, TimeZone, Utc};

use crate::error::PermitError;

/// JavaScript `Date` 能表示的最大毫秒，含当天边界。
pub const JS_DATE_MAX_MILLIS: i64 = 8_640_000_000_000_000;
const JS_MAX_SAFE_INTEGER: i64 = 9_007_199_254_740_991;

/// 与 `isPermitTime` 相同：非负安全整数，并且能构成有效的 JavaScript 日期。
pub fn is_permit_time(value: i64) -> bool {
    value >= 0
        && value <= JS_MAX_SAFE_INTEGER
        && value <= JS_DATE_MAX_MILLIS
        && js_date_valid(value)
}

fn js_date_valid(value: i64) -> bool {
    // JavaScript Date 的边界是 ±8.64e15，含端点。chrono 的年份范围比这窄，不能拿来当这道门。
    (-JS_DATE_MAX_MILLIS..=JS_DATE_MAX_MILLIS).contains(&value)
}

pub fn require_permit_time(value: i64) -> Result<i64, PermitError> {
    if is_permit_time(value) {
        Ok(value)
    } else {
        Err(PermitError::new("计划起止时间无效"))
    }
}

pub fn require_update_time(value: i64) -> Result<i64, PermitError> {
    if is_permit_time(value) {
        Ok(value)
    } else {
        Err(PermitError::new("作业申请字段类型无效"))
    }
}

/// JSON 数字里的计划时间。字符串、小数、NaN、负数和越界毫秒都拒绝。
pub fn parse_permit_time_json(value: &serde_json::Value, update: bool) -> Result<i64, PermitError> {
    let invalid = if update {
        PermitError::invalid_params("作业申请字段类型无效")
    } else {
        PermitError::invalid_params("计划起止时间无效")
    };
    let Some(number) = value.as_f64() else {
        return Err(invalid);
    };
    if !number.is_finite()
        || number.fract() != 0.0
        || number < 0.0
        || number > JS_DATE_MAX_MILLIS as f64
    {
        return Err(invalid);
    }
    let millis = number as i64;
    if !is_permit_time(millis) {
        return Err(invalid);
    }
    Ok(millis)
}

pub fn local_date_text(timestamp: i64) -> String {
    let Some(utc) = Utc.timestamp_millis_opt(timestamp).single() else {
        return String::new();
    };
    let local = utc.with_timezone(&Local);
    format!(
        "{:04}-{:02}-{:02}",
        local.year(),
        local.month(),
        local.day()
    )
}

/// `YYYY-MM-DD` 按本地午夜保存。不存在的日历日，或格式化后对不上的日期，都拒绝。
pub fn parse_local_date(text: &str) -> Option<i64> {
    let mut parts = text.split('-');
    let year: i32 = parts.next()?.parse().ok()?;
    let month: u32 = parts.next()?.parse().ok()?;
    let day: u32 = parts.next()?.parse().ok()?;
    if parts.next().is_some() || year < 1900 || text.len() != 10 {
        return None;
    }
    let date = NaiveDate::from_ymd_opt(year, month, day)?;
    let naive = date.and_hms_opt(0, 0, 0)?;
    let millis = local_naive_to_millis(naive)?;
    if local_date_text(millis) != text {
        return None;
    }
    Some(millis)
}

pub fn local_day_start(timestamp: i64) -> Option<i64> {
    let date = local_naive(timestamp)?.date();
    local_naive_to_millis(date.and_hms_opt(0, 0, 0)?)
}

pub fn local_day_end(timestamp: i64) -> Option<i64> {
    let date = local_naive(timestamp)?.date();
    local_naive_to_millis(date.and_hms_milli_opt(23, 59, 59, 999)?)
}

fn local_naive(timestamp: i64) -> Option<NaiveDateTime> {
    let utc = Utc.timestamp_millis_opt(timestamp).single()?;
    Some(utc.with_timezone(&Local).naive_local())
}

fn local_naive_to_millis(naive: NaiveDateTime) -> Option<i64> {
    naive
        .and_local_timezone(Local)
        .earliest()
        .map(|dt| dt.timestamp_millis())
}

pub fn excel_serial_to_utc_date(serial: f64) -> Option<String> {
    if !serial.is_finite() || serial < 0.0 {
        return None;
    }
    let epoch = NaiveDate::from_ymd_opt(1899, 12, 30)?;
    let date = epoch.checked_add_signed(chrono::Duration::days(serial.floor() as i64))?;
    Some(format!(
        "{:04}-{:02}-{:02}",
        date.year(),
        date.month(),
        date.day()
    ))
}

pub fn local_parts(timestamp: i64) -> Option<(i32, u32)> {
    let utc = Utc.timestamp_millis_opt(timestamp).single()?;
    let local = utc.with_timezone(&Local);
    Some((local.year(), local.month()))
}

pub fn iso_utc(timestamp: i64) -> String {
    Utc.timestamp_millis_opt(timestamp)
        .single()
        .map(|dt: DateTime<Utc>| dt.to_rfc3339_opts(chrono::SecondsFormat::Millis, true))
        .unwrap_or_default()
}

/// JavaScript `Date.parse` 能接受的日期文本。纯数字字符串不是时间戳。
pub fn parse_js_date_string(value: &str) -> i64 {
    let text = value.trim();
    if text.is_empty() {
        return 0;
    }
    if let Ok(dt) = DateTime::parse_from_rfc3339(text) {
        return dt.timestamp_millis();
    }
    if let Ok(date) = NaiveDate::parse_from_str(text, "%Y-%m-%d") {
        if let Some(naive) = date.and_hms_opt(0, 0, 0) {
            return Utc.from_utc_datetime(&naive).timestamp_millis();
        }
    }
    0
}

pub fn js_round(value: f64) -> f64 {
    value.round()
}

pub fn js_round1(value: f64) -> f64 {
    js_round(value * 10.0) / 10.0
}
