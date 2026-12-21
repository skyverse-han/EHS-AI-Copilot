use rusqlite::Connection;

use crate::compliance::{calculate_compliance_stats, ComplianceArticleLike, LegacyCompliant};
use crate::error::Result;
#[derive(Debug, Clone)]
pub struct RegulationFile {
    pub id: String,
    pub file_name: String,
    pub file_type: String,
    pub upload_time: i64,
    pub vault_file_path: Option<String>,
    pub regulation_name: String,
    pub publish_org: Option<String>,
    pub publish_date: Option<String>,
    pub effective_date: Option<String>,
    pub source_url: Option<String>,
    pub article_count: i64,
    pub category_id: Option<String>,
    pub category_confidence: Option<f64>,
    pub category_manually_set: bool,
    pub compliance_rate: f64,
    pub compliant_count: i64,
    pub non_compliant_count: i64,
    pub not_applicable_count: i64,
    pub unjudged_count: i64,
    pub auto_judged_count: i64,
    pub manual_judged_count: i64,
}

pub fn insert_regulation_file(conn: &Connection, file: &RegulationFile) -> Result<()> {
    conn.execute(
        "INSERT INTO regulation_files (
            id, file_name, file_type, upload_time, vault_file_path,
            regulation_name, publish_org, publish_date, effective_date, source_url,
            article_count, category_id, category_confidence, category_manually_set,
            compliance_rate, compliant_count, non_compliant_count,
            not_applicable_count, unjudged_count, auto_judged_count, manual_judged_count
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        rusqlite::params![
            file.id,
            file.file_name,
            file.file_type,
            file.upload_time,
            file.vault_file_path,
            file.regulation_name,
            file.publish_org,
            file.publish_date,
            file.effective_date,
            crate::types::falsy_text(file.source_url.as_deref()),
            file.article_count,
            file.category_id,
            file.category_confidence,
            if file.category_manually_set { 1 } else { 0 },
            file.compliance_rate,
            file.compliant_count,
            file.non_compliant_count,
            file.not_applicable_count,
            file.unjudged_count,
            file.auto_judged_count,
            file.manual_judged_count,
        ],
    )?;
    Ok(())
}

pub fn update_regulation_stats(conn: &Connection, regulation_file_id: &str) -> Result<()> {
    let mut stmt = conn.prepare(
        "SELECT assessment_status, is_compliant, judgment_method
         FROM articles WHERE regulation_file_id = ? ORDER BY rowid",
    )?;
    let rows = stmt.query_map([regulation_file_id], |row| {
        Ok(ComplianceArticleLike {
            assessment_status: row.get(0)?,
            is_compliant: row.get::<_, Option<i64>>(1)?.map(LegacyCompliant::Int),
            judgment_method: row.get(2)?,
        })
    })?;
    let articles = rows.collect::<std::result::Result<Vec<_>, _>>()?;
    let stats = calculate_compliance_stats(&articles);
    conn.execute(
        "UPDATE regulation_files SET
            article_count = ?, compliant_count = ?, non_compliant_count = ?,
            not_applicable_count = ?, unjudged_count = ?, auto_judged_count = ?,
            manual_judged_count = ?, compliance_rate = ?
         WHERE id = ?",
        rusqlite::params![
            stats.total,
            stats.compliant,
            stats.non_compliant,
            stats.not_applicable,
            stats.unjudged,
            stats.auto_judged,
            stats.manual_judged,
            stats.compliance_rate,
            regulation_file_id,
        ],
    )?;
    Ok(())
}
