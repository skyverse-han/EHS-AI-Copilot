use std::collections::HashMap;
use std::path::Path;

use rusqlite::{params, Connection};

use crate::compliance::{calculate_compliance_stats, get_assessment_status, legacy_value};
use crate::excel::export::import_headers;
use crate::excel::xlsx::Workbook;
use crate::path_security::{validate_secure_file_path, PathValidationOptions};
use crate::types::{LegacyCompliant, NonComplianceDetail, RegulationArticle};
use crate::util::{new_uuid, now_ms};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImportError {
    pub row: u32,
    pub field: String,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImportRegulationResult {
    pub regulation_name: String,
    pub article_count: usize,
    pub skipped: bool,
    pub reason: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct ImportResult {
    pub total_rows: usize,
    pub success_count: usize,
    pub skip_count: usize,
    pub fail_count: usize,
    pub errors: Vec<ImportError>,
    pub regulations: Vec<ImportRegulationResult>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedRow {
    pub row_num: u32,
    pub regulation_name: String,
    pub publish_org: String,
    pub publish_date: String,
    pub effective_date: String,
    pub article_number: String,
    pub content: String,
    pub status_text: String,
    pub method_text: String,
    pub notes: String,
    pub nc_description: String,
    pub nc_remediation: String,
}

fn status_reverse(text: &str) -> Option<LegacyCompliant> {
    match text {
        "合规" => Some(LegacyCompliant::Yes),
        "不合规" => Some(LegacyCompliant::No),
        "不涉及" => Some(LegacyCompliant::NotApplicable),
        "待确认" | "未评价" | "" => Some(LegacyCompliant::Unset),
        _ => None,
    }
}

fn method_reverse(text: &str) -> Option<&'static str> {
    match text {
        "人工判定" => Some("manual"),
        "自动判定" => Some("auto"),
        "待审核" => Some("pending_review"),
        _ => None,
    }
}

pub fn parse_workbook_rows(bytes: &[u8]) -> Result<Vec<ParsedRow>, String> {
    let book = Workbook::from_bytes(bytes)?;
    let Some(sheet) = book.first_sheet() else { return Ok(Vec::new()) };
    if sheet.row_count() < 2 {
        return Ok(Vec::new());
    }
    let mut header_row = 0u32;
    let max_scan = sheet.row_count().min(10);
    for row in 1..=max_scan {
        if sheet.text(row, 1) == "法规名称" {
            header_row = row;
            break;
        }
    }
    if header_row == 0 {
        return Ok(Vec::new());
    }
    let mut columns: HashMap<String, u32> = HashMap::new();
    for col in 1..=32 {
        let header = sheet.text(header_row, col);
        if import_headers().contains(&header.as_str()) {
            columns.insert(header, col);
        }
    }
    let col = |name: &str, fallback: u32| -> u32 { columns.get(name).copied().unwrap_or(fallback) };
    let mut rows = Vec::new();
    for row in (header_row + 1)..=sheet.row_count() {
        let regulation_name = sheet.text(row, col("法规名称", 1));
        let article_number = sheet.text(row, col("条款编号", 5));
        let content = sheet.text(row, col("条款内容", 6));
        if regulation_name.is_empty() && article_number.is_empty() && content.is_empty() {
            continue;
        }
        rows.push(ParsedRow {
            row_num: row,
            regulation_name,
            publish_org: sheet.text(row, col("发布机构", 2)),
            publish_date: sheet.text(row, col("发布时间", 3)),
            effective_date: sheet.text(row, col("生效时间", 4)),
            article_number,
            content,
            status_text: sheet.text(row, col("合规状态", 7)),
            method_text: sheet.text(row, col("判定方式", 8)),
            notes: sheet.text(row, col("备注", 9)),
            nc_description: sheet.text(row, col("不合规描述", 10)),
            nc_remediation: sheet.text(row, col("整改方案", 11)),
        });
    }
    Ok(rows)
}

fn validate_rows(rows: &[ParsedRow]) -> (Vec<ParsedRow>, Vec<ImportError>) {
    let mut valid = Vec::new();
    let mut errors = Vec::new();
    for row in rows {
        let mut bad = false;
        for (field, value) in [("法规名称", &row.regulation_name), ("条款编号", &row.article_number), ("条款内容", &row.content)] {
            if value.is_empty() {
                errors.push(ImportError { row: row.row_num, field: field.into(), message: "不能为空".into() });
                bad = true;
            }
        }
        if !row.status_text.is_empty() && status_reverse(&row.status_text).is_none() {
            errors.push(ImportError {
                row: row.row_num,
                field: "合规状态".into(),
                message: format!("无效值\"{}\"，可选：合规/不合规/不涉及/待确认", row.status_text),
            });
            bad = true;
        }
        if !row.method_text.is_empty() && method_reverse(&row.method_text).is_none() {
            errors.push(ImportError {
                row: row.row_num,
                field: "判定方式".into(),
                message: format!("无效值\"{}\"，可选：人工判定/自动判定/待审核", row.method_text),
            });
            bad = true;
        }
        if !bad {
            valid.push(row.clone());
        }
    }
    (valid, errors)
}

pub fn import_excel_bytes(conn: &Connection, bytes: &[u8]) -> ImportResult {
    let mut result = ImportResult::default();
    let rows = match parse_workbook_rows(bytes) {
        Ok(rows) => rows,
        Err(error) => {
            result.errors.push(ImportError { row: 0, field: "文件".into(), message: format!("解析失败: {error}") });
            result.fail_count += 1;
            return result;
        }
    };
    if rows.is_empty() {
        result.errors.push(ImportError { row: 0, field: "文件".into(), message: "未找到有效数据行（需包含\"法规名称\"表头）".into() });
        result.fail_count += 1;
        return result;
    }
    result.total_rows += rows.len();
    let (valid, errors) = validate_rows(&rows);
    result.fail_count += errors.len();
    result.errors.extend(errors);
    let mut groups: Vec<(String, Vec<ParsedRow>)> = Vec::new();
    for row in valid {
        if let Some((_, list)) = groups.iter_mut().find(|(name, _)| name == &row.regulation_name) {
            list.push(row);
        } else {
            groups.push((row.regulation_name.clone(), vec![row]));
        }
    }
    for (name, group) in groups {
        let exists: bool = conn
            .query_row("SELECT id FROM regulation_files WHERE regulation_name = ?1", [&name], |_| Ok(()))
            .is_ok();
        if exists {
            result.regulations.push(ImportRegulationResult {
                regulation_name: name,
                article_count: group.len(),
                skipped: true,
                reason: Some("法规名称已存在".into()),
            });
            result.skip_count += group.len();
            continue;
        }
        if insert_group(conn, &name, &group).is_err() {
            result.fail_count += group.len();
            result.errors.push(ImportError { row: 0, field: "文件".into(), message: format!("写入法规失败: {name}") });
            continue;
        }
        result.success_count += group.len();
        result.regulations.push(ImportRegulationResult {
            regulation_name: name,
            article_count: group.len(),
            skipped: false,
            reason: None,
        });
    }
    result
}

fn insert_group(conn: &Connection, name: &str, rows: &[ParsedRow]) -> Result<(), rusqlite::Error> {
    let file_id = new_uuid();
    let now = now_ms();
    let tx = conn.unchecked_transaction()?;
    tx.execute(
        "INSERT INTO regulation_files (id, file_name, file_type, upload_time, vault_file_path, regulation_name, publish_org, publish_date, effective_date, article_count)
         VALUES (?1, ?2, 'xlsx', ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        params![
            file_id,
            format!("{name}.xlsx"),
            now,
            format!("regulations/{name}.xlsx.md"),
            name,
            rows[0].publish_org,
            rows[0].publish_date,
            rows[0].effective_date,
            rows.len() as i64
        ],
    )?;
    for (idx, row) in rows.iter().enumerate() {
        let compliant = status_reverse(&row.status_text).unwrap_or(LegacyCompliant::Unset);
        let method = if let Some(method) = method_reverse(&row.method_text) {
            method
        } else if !matches!(compliant, LegacyCompliant::Unset) {
            "manual"
        } else {
            "pending_review"
        };
        let article = RegulationArticle {
            id: format!("{file_id}-art-{idx}"),
            regulation_file_id: file_id.clone(),
            article_number: row.article_number.clone(),
            title: row.article_number.clone(),
            content: row.content.clone(),
            assessment_status: None,
            is_compliant: compliant,
            judgment_method: Some(method.into()),
            judgment_time: None,
            judgment_confidence: None,
            notes: None,
            non_compliance: None,
            source_anchor: None,
            reasoning: None,
        };
        let mut stored = article;
        if compliant == LegacyCompliant::NotApplicable {
            stored.assessment_status = Some("not_applicable".into());
        }
        let status = get_assessment_status(&stored);
        let legacy = legacy_value(status);
        let judgment_time = if status == crate::types::AssessmentStatus::Unassessed { None } else { Some(now) };
        tx.execute(
            "INSERT INTO articles (id, regulation_file_id, article_number, title, content, content_hash, is_compliant, assessment_status, judgment_method, judgment_time, notes, non_compliance_description, non_compliance_remediation_plan, non_compliance_responsible_person, non_compliance_deadline)
             VALUES (?1, ?2, ?3, ?4, ?5, '', ?6, ?7, ?8, ?9, ?10, ?11, ?12, '', '')",
            params![
                stored.id,
                file_id,
                stored.article_number,
                stored.title,
                stored.content,
                legacy,
                status.as_str(),
                method,
                judgment_time,
                if row.notes.is_empty() { None } else { Some(row.notes.as_str()) },
                if row.nc_description.is_empty() { None } else { Some(row.nc_description.as_str()) },
                if row.nc_remediation.is_empty() { None } else { Some(row.nc_remediation.as_str()) }
            ],
        )?;
        let _ = NonComplianceDetail::default();
    }
    let articles = rows.len() as i64;
    let _ = articles;
    tx.commit()?;
    let _ = calculate_compliance_stats(&[]);
    Ok(())
}

pub fn import_excel_template(conn: &Connection, paths: &[impl AsRef<Path>]) -> ImportResult {
    let mut combined = ImportResult::default();
    for path in paths {
        let text = path.as_ref().to_string_lossy();
        let mut options = PathValidationOptions::new();
        options.check_exists = true;
        if let Err(error) = validate_secure_file_path(&text, &options) {
            combined.fail_count += 1;
            combined.errors.push(ImportError { row: 0, field: "文件".into(), message: format!("解析失败: {}", error.message) });
            continue;
        }
        let bytes = match std::fs::read(path.as_ref()) {
            Ok(bytes) => bytes,
            Err(error) => {
                combined.fail_count += 1;
                combined.errors.push(ImportError { row: 0, field: "文件".into(), message: format!("解析失败: {error}") });
                continue;
            }
        };
        let part = import_excel_bytes(conn, &bytes);
        combined.total_rows += part.total_rows;
        combined.success_count += part.success_count;
        combined.skip_count += part.skip_count;
        combined.fail_count += part.fail_count;
        combined.errors.extend(part.errors);
        combined.regulations.extend(part.regulations);
    }
    combined
}
