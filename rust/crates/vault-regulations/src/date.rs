use chrono::{Datelike, Local};

use crate::text::js_trim;

/// Validate a calendar day without shifting it through UTC.
pub fn is_regulation_scope_date(value: &str) -> bool {
    let Some((year, month, day)) = split_iso(value) else {
        return false;
    };
    year > 0 && is_valid_ymd(year, month, day)
}

/// Metadata expiry uses the same calendar, and rejects year 0000.
pub(crate) fn is_expires_on(value: &str) -> bool {
    !value.starts_with("0000-") && is_regulation_scope_date(value)
}

pub fn local_calendar_day() -> String {
    let now = Local::now();
    format!("{:04}-{:02}-{:02}", now.year(), now.month(), now.day())
}

/// Imported spreadsheets and document review accept free-form metadata dates.
/// Normalize only complete, unambiguous calendar representations.
pub(crate) fn normalize_date(value: Option<&str>) -> Option<String> {
    let text = js_trim(value?);
    if text.is_empty() {
        return None;
    }
    if let Some((year, month, day)) = split_loose_date(text) {
        let canonical = format!("{year}-{month:02}-{day:02}");
        if is_regulation_scope_date(&canonical) {
            return Some(canonical);
        }
    }
    Some(text.to_string())
}

fn split_iso(value: &str) -> Option<(i32, u32, u32)> {
    if value.len() != 10 || !value.is_char_boundary(10) {
        return None;
    }
    let bytes = value.as_bytes();
    if bytes[4] != b'-' || bytes[7] != b'-' {
        return None;
    }
    if !bytes[..4]
        .iter()
        .chain(&bytes[5..7])
        .chain(&bytes[8..10])
        .all(u8::is_ascii_digit)
    {
        return None;
    }
    Some((
        value[0..4].parse().ok()?,
        value[5..7].parse().ok()?,
        value[8..10].parse().ok()?,
    ))
}

fn split_loose_date(text: &str) -> Option<(&str, u32, u32)> {
    if text.ends_with('日') {
        return split_cjk(text);
    }
    split_sep(text, '-').or_else(|| split_sep(text, '/'))
}

fn split_cjk(text: &str) -> Option<(&str, u32, u32)> {
    let inner = text.strip_suffix('日')?;
    let (year, rest) = inner.split_once('年')?;
    let (month, day) = rest.split_once('月')?;
    if !is_year(year) || !is_md(month) || !is_md(day) {
        return None;
    }
    Some((year, month.parse().ok()?, day.parse().ok()?))
}

fn split_sep(text: &str, sep: char) -> Option<(&str, u32, u32)> {
    let mut parts = text.split(sep);
    let year = parts.next()?;
    let month = parts.next()?;
    let day = parts.next()?;
    if parts.next().is_some() || !is_year(year) || !is_md(month) || !is_md(day) {
        return None;
    }
    Some((year, month.parse().ok()?, day.parse().ok()?))
}

fn is_year(value: &str) -> bool {
    value.len() == 4 && value.bytes().all(|byte| byte.is_ascii_digit())
}

fn is_md(value: &str) -> bool {
    (1..=2).contains(&value.len()) && value.bytes().all(|byte| byte.is_ascii_digit())
}

fn is_valid_ymd(year: i32, month: u32, day: u32) -> bool {
    (1..=days_in_month(year, month)).contains(&day)
}

fn days_in_month(year: i32, month: u32) -> u32 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if is_leap(year) => 29,
        2 => 28,
        _ => 0,
    }
}

fn is_leap(year: i32) -> bool {
    year % 4 == 0 && (year % 100 != 0 || year % 400 == 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_impossible_days_and_normalizes_import_shapes() {
        assert!(!is_regulation_scope_date("2023-02-29"));
        assert!(is_regulation_scope_date("2024-02-29"));
        assert!(!is_regulation_scope_date("0000-01-01"));
        assert!(!is_regulation_scope_date("2024-04-31"));
        assert!(!is_expires_on("0000-01-01"));
        assert_eq!(
            normalize_date(Some("2020年1月2日")).as_deref(),
            Some("2020-01-02")
        );
        assert_eq!(
            normalize_date(Some("2000/1/1")).as_deref(),
            Some("2000-01-01")
        );
        assert_eq!(normalize_date(Some("  ")), None);
        assert_eq!(normalize_date(Some("")), None);
        assert_eq!(
            normalize_date(Some("2023年2月29日")).as_deref(),
            Some("2023年2月29日")
        );
        assert_eq!(local_calendar_day().len(), 10);
    }
}
