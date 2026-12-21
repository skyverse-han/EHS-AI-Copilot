//! schema 1–13。语句和调用顺序来自 `src/db/init.ts` 及其 migration 模块。

use std::collections::BTreeMap;
use std::path::Path;

use rusqlite::{params, Connection, OptionalExtension};
use rusqlite::types::Value;
use serde_json::{Map, Value as JsonValue};
use sha2::{Digest, Sha256};

use crate::{now_ms, CompanyProfile, DbError};

pub const CURRENT_SCHEMA_VERSION: i64 = 13;

struct Plan {
    current_version: i64,
    has_core: bool,
    needs_migration: bool,
    regulation_rebuild: bool,
    companies_rebuild: bool,
}

#[derive(Clone)]
pub(crate) struct ColumnInfo {
    pub name: String,
    pub declared_type: String,
    pub notnull: i64,
}

pub fn migrate(data_path: &Path, conn: &Connection) -> Result<(), DbError> {
    let plan = inspect(conn)?;
    if plan.needs_migration && has_persistent_tables(conn)? {
        create_migration_backup(data_path, conn)?;
    }
    let disable_fk = plan.regulation_rebuild || plan.companies_rebuild || plan.current_version < 9;
    if disable_fk {
        set_pragma(conn, "foreign_keys", "OFF")?;
    }
    let tx = conn.unchecked_transaction().map_err(sql_err)?;
    let migrated = migrate_in_transaction(conn, &plan);
    let outcome = match migrated {
        Ok(()) => tx.commit().map_err(sql_err),
        Err(error) => {
            let _ = tx.rollback();
            Err(error)
        }
    };
    if disable_fk {
        let _ = set_pragma(conn, "foreign_keys", "ON");
    }
    outcome.map_err(|error| DbError::message(format!("数据库迁移失败，已回滚: {error}")))
}

fn migrate_in_transaction(conn: &Connection, plan: &Plan) -> Result<(), DbError> {
    if !plan.needs_migration && plan.has_core {
        create_latest_core_tables(conn)?;
        migrate_6(conn)?;
        migrate_7(conn)?;
        migrate_8(conn)?;
        migrate_risk_followup(conn)?;
        migrate_12(conn)?;
        migrate_13(conn)?;
        seed_default_categories(conn)?;
        return Ok(());
    }

    conn.execute_batch("CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT)")
        .map_err(sql_err)?;
    if !plan.has_core {
        create_latest_core_tables(conn)?;
        for version in 3..=CURRENT_SCHEMA_VERSION {
            run_migration(conn, version)?;
        }
    } else {
        if plan.regulation_rebuild && plan.current_version >= 2 {
            migrate_2(conn)?;
        }
        for version in (plan.current_version + 1)..=CURRENT_SCHEMA_VERSION {
            run_migration(conn, version)?;
        }
        create_latest_core_tables(conn)?;
        migrate_6(conn)?;
        migrate_7(conn)?;
        migrate_8(conn)?;
    }
    seed_default_categories(conn)?;
    let violations = foreign_key_violations(conn)?;
    if violations > 0 {
        return Err(DbError::message(format!("外键完整性检查失败: {violations} 条引用异常")));
    }
    conn.execute(
        "INSERT OR REPLACE INTO settings (key, value) VALUES ('schema_version', ?1)",
        params![CURRENT_SCHEMA_VERSION.to_string()],
    )
    .map_err(sql_err)?;
    Ok(())
}

fn run_migration(conn: &Connection, version: i64) -> Result<(), DbError> {
    match version {
        1 => migrate_1(conn),
        2 => migrate_2(conn),
        3 => migrate_3(conn),
        4 => migrate_4(conn),
        5 => migrate_5(conn),
        6 => migrate_6(conn),
        7 => migrate_7(conn),
        8 => migrate_8(conn),
        9 => migrate_9(conn),
        10 => migrate_risk_candidates(conn),
        11 => migrate_risk_followup(conn),
        12 => migrate_12(conn),
        13 => migrate_13(conn),
        _ => Ok(()),
    }
}

fn inspect(conn: &Connection) -> Result<Plan, DbError> {
    let has_settings = table_exists(conn, "settings")?;
    let raw = if has_settings {
        conn.query_row(
            "SELECT value FROM settings WHERE key = 'schema_version'",
            [],
            |row| row.get::<_, Option<String>>(0),
        )
        .optional()
        .map_err(sql_err)?
        .flatten()
    } else {
        None
    };
    let current_version = match raw.as_deref() {
        None | Some("") => 0,
        Some(text) => match text.parse::<i64>() {
            Ok(value) if value >= 0 => value,
            _ => {
                return Err(DbError::message(format!("数据库 schema_version 无效: {text}")));
            }
        },
    };
    if current_version > CURRENT_SCHEMA_VERSION {
        return Err(DbError::message(format!(
            "数据库 schema_version={current_version} 高于当前支持版本 {CURRENT_SCHEMA_VERSION}，拒绝降级"
        )));
    }
    let has_core = table_exists(conn, "regulation_files")? || table_exists(conn, "articles")?;
    if !has_core && current_version != 0 {
        return Err(DbError::message(format!(
            "数据库 schema_version={current_version} 但缺少核心表，拒绝继续迁移"
        )));
    }
    let regulation_rebuild = has_core && needs_regulation_files_rebuild(conn)?;
    let companies_rebuild = needs_companies_text_rebuild(conn)?;
    let needs_migration = current_version < CURRENT_SCHEMA_VERSION || regulation_rebuild || companies_rebuild;
    Ok(Plan {
        current_version,
        has_core,
        needs_migration,
        regulation_rebuild,
        companies_rebuild,
    })
}

pub(crate) fn table_exists(conn: &Connection, name: &str) -> Result<bool, DbError> {
    let found = conn
        .query_row(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1",
            [name],
            |_| Ok(1),
        )
        .optional()
        .map_err(sql_err)?;
    Ok(found.is_some())
}

fn index_exists(conn: &Connection, name: &str) -> Result<bool, DbError> {
    let found = conn
        .query_row(
            "SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = ?1",
            [name],
            |_| Ok(1),
        )
        .optional()
        .map_err(sql_err)?;
    Ok(found.is_some())
}

fn table_sql(conn: &Connection, name: &str) -> Result<String, DbError> {
    let sql = conn
        .query_row(
            "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?1",
            [name],
            |row| row.get::<_, Option<String>>(0),
        )
        .optional()
        .map_err(sql_err)?
        .flatten()
        .unwrap_or_default();
    Ok(sql)
}

pub(crate) fn column_infos(conn: &Connection, table: &str) -> Result<Vec<ColumnInfo>, DbError> {
    let mut statement = conn
        .prepare(&format!("PRAGMA table_info(\"{table}\")"))
        .map_err(sql_err)?;
    let columns = statement
        .query_map([], |row| {
            Ok(ColumnInfo {
                name: row.get(1)?,
                declared_type: row.get::<_, String>(2)?,
                notnull: row.get(3)?,
            })
        })
        .map_err(sql_err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(sql_err)?;
    Ok(columns)
}

fn column_names(conn: &Connection, table: &str) -> Result<Vec<String>, DbError> {
    Ok(column_infos(conn, table)?.into_iter().map(|column| column.name).collect())
}

pub(crate) fn foreign_key_violations(conn: &Connection) -> Result<usize, DbError> {
    let mut statement = conn.prepare("PRAGMA foreign_key_check").map_err(sql_err)?;
    let count = statement
        .query_map([], |_| Ok(()))
        .map_err(sql_err)?
        .count();
    Ok(count)
}

fn has_persistent_tables(conn: &Connection) -> Result<bool, DbError> {
    let found = conn
        .query_row(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> 'settings' LIMIT 1",
            [],
            |_| Ok(1),
        )
        .optional()
        .map_err(sql_err)?;
    Ok(found.is_some())
}

fn create_migration_backup(data_path: &Path, conn: &Connection) -> Result<(), DbError> {
    let db_path = data_path.join("compliance-vault.db");
    if !db_path.exists() {
        return Ok(());
    }
    let backup_path = data_path.join("compliance-vault.db.backup");
    let temp_path = data_path.join(format!(
        "compliance-vault.db.backup.{}.{}.tmp",
        std::process::id(),
        now_ms()
    ));
    let sql_path = temp_path.to_string_lossy().replace('\'', "''");
    let vacuum = conn.execute_batch(&format!("VACUUM INTO '{sql_path}'"));
    let moved = vacuum.and_then(|_| {
        if backup_path.exists() {
            std::fs::remove_file(&backup_path).map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))?;
        }
        std::fs::rename(&temp_path, &backup_path)
            .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))
    });
    if temp_path.exists() {
        let _ = std::fs::remove_file(&temp_path);
    }
    moved.map_err(sql_err)
}

fn set_pragma(conn: &Connection, name: &str, value: &str) -> Result<(), DbError> {
    conn.pragma_update(None, name, value).map_err(sql_err)
}

fn sql_err(error: impl ToString) -> DbError {
    DbError::message(error.to_string())
}

fn ensure_column(conn: &Connection, table: &str, column: &str, declaration: &str) -> Result<(), DbError> {
    if !table_exists(conn, table)? {
        return Ok(());
    }
    let columns = column_names(conn, table)?;
    if columns.iter().any(|name| name == column) {
        return Ok(());
    }
    conn.execute_batch(&format!("ALTER TABLE \"{table}\" ADD COLUMN \"{column}\" {declaration}"))
        .map_err(sql_err)
}

fn needs_regulation_files_rebuild(conn: &Connection) -> Result<bool, DbError> {
    if !table_exists(conn, "regulation_files")? {
        return Ok(false);
    }
    let sql = table_sql(conn, "regulation_files")?;
    Ok(!sql.to_lowercase().contains("'xlsx'"))
}

fn migrate_1(conn: &Connection) -> Result<(), DbError> {
    if !table_exists(conn, "regulation_files")? {
        return Ok(());
    }
    let columns = column_names(conn, "regulation_files")?;
    if !columns.iter().any(|name| name == "category_id") {
        conn.execute_batch(
            "
            ALTER TABLE regulation_files ADD COLUMN category_id TEXT;
            ALTER TABLE regulation_files ADD COLUMN category_confidence REAL;
            ALTER TABLE regulation_files ADD COLUMN category_manually_set INTEGER DEFAULT 0;
            ",
        )
        .map_err(sql_err)?;
    }
    Ok(())
}

fn migrate_2(conn: &Connection) -> Result<(), DbError> {
    if !table_exists(conn, "regulation_files")? {
        return Ok(());
    }
    let sql = table_sql(conn, "regulation_files")?;
    if sql.to_lowercase().contains("'xlsx'") {
        return Ok(());
    }
    let legacy = format!("regulation_files_legacy_{}", now_ms());
    set_pragma(conn, "legacy_alter_table", "ON")?;
    let result = (|| {
        for index in [
            "idx_reg_files_upload_time",
            "idx_reg_files_name",
            "idx_reg_files_compliance",
            "idx_reg_files_category",
        ] {
            if index_exists(conn, index)? {
                conn.execute_batch(&format!("DROP INDEX \"{index}\"")).map_err(sql_err)?;
            }
        }
        conn.execute_batch(&format!("ALTER TABLE regulation_files RENAME TO \"{legacy}\""))
            .map_err(sql_err)?;
        conn.execute_batch(
            "
            CREATE TABLE regulation_files (
              id TEXT PRIMARY KEY,
              file_name TEXT NOT NULL,
              file_type TEXT NOT NULL CHECK(file_type IN ('pdf', 'docx', 'xlsx')),
              upload_time INTEGER NOT NULL,
              vault_file_path TEXT,
              regulation_name TEXT NOT NULL,
              publish_org TEXT,
              publish_date TEXT,
              effective_date TEXT,
              article_count INTEGER DEFAULT 0,
              category_id TEXT,
              category_confidence REAL,
              category_manually_set INTEGER DEFAULT 0,
              compliance_rate REAL DEFAULT 0,
              compliant_count INTEGER DEFAULT 0,
              non_compliant_count INTEGER DEFAULT 0,
              not_applicable_count INTEGER DEFAULT 0,
              unjudged_count INTEGER DEFAULT 0,
              auto_judged_count INTEGER DEFAULT 0,
              manual_judged_count INTEGER DEFAULT 0
            );
            ",
        )
        .map_err(sql_err)?;
        let names = column_names(conn, &legacy)?;
        let source = |name: &str, fallback: &str| {
            if names.iter().any(|column| column == name) {
                format!("\"{name}\"")
            } else {
                fallback.to_string()
            }
        };
        let insert = format!(
            "INSERT INTO regulation_files (
              id, file_name, file_type, upload_time, vault_file_path,
              regulation_name, publish_org, publish_date, effective_date,
              article_count, category_id, category_confidence, category_manually_set,
              compliance_rate, compliant_count, non_compliant_count,
              not_applicable_count, unjudged_count, auto_judged_count, manual_judged_count
            )
            SELECT {id}, {file_name}, {file_type}, {upload_time}, {vault_file_path},
              {regulation_name}, {publish_org}, {publish_date}, {effective_date},
              {article_count}, {category_id}, {category_confidence}, {category_manually_set},
              {compliance_rate}, {compliant_count}, {non_compliant_count},
              {not_applicable_count}, {unjudged_count}, {auto_judged_count}, {manual_judged_count}
            FROM \"{legacy}\"",
            id = source("id", "NULL"),
            file_name = source("file_name", "''"),
            file_type = source("file_type", "'pdf'"),
            upload_time = source("upload_time", "0"),
            vault_file_path = source("vault_file_path", "NULL"),
            regulation_name = source("regulation_name", "''"),
            publish_org = source("publish_org", "NULL"),
            publish_date = source("publish_date", "NULL"),
            effective_date = source("effective_date", "NULL"),
            article_count = source("article_count", "0"),
            category_id = source("category_id", "NULL"),
            category_confidence = source("category_confidence", "NULL"),
            category_manually_set = source("category_manually_set", "0"),
            compliance_rate = source("compliance_rate", "0"),
            compliant_count = source("compliant_count", "0"),
            non_compliant_count = source("non_compliant_count", "0"),
            not_applicable_count = source("not_applicable_count", "0"),
            unjudged_count = source("unjudged_count", "0"),
            auto_judged_count = source("auto_judged_count", "0"),
            manual_judged_count = source("manual_judged_count", "0"),
        );
        conn.execute_batch(&insert).map_err(sql_err)?;
        conn.execute_batch(&format!("DROP TABLE \"{legacy}\"")).map_err(sql_err)?;
        conn.execute_batch(
            "
            CREATE INDEX IF NOT EXISTS idx_reg_files_upload_time ON regulation_files(upload_time);
            CREATE INDEX IF NOT EXISTS idx_reg_files_name ON regulation_files(regulation_name);
            CREATE INDEX IF NOT EXISTS idx_reg_files_compliance ON regulation_files(compliance_rate);
            CREATE INDEX IF NOT EXISTS idx_reg_files_category ON regulation_files(category_id);
            ",
        )
        .map_err(sql_err)?;
        Ok(())
    })();
    let _ = set_pragma(conn, "legacy_alter_table", "OFF");
    result
}

fn migrate_3(conn: &Connection) -> Result<(), DbError> {
    conn.execute_batch(WORK_PERMIT_SQL).map_err(sql_err)?;
    let now = now_ms();
    let mut statement = conn
        .prepare(
            "INSERT OR IGNORE INTO work_types (id, name, category, description, risk_level, created_at, updated_at)
             VALUES (?1, ?2, 'standard', ?3, ?4, ?5, ?6)",
        )
        .map_err(sql_err)?;
    for work_type in STANDARD_WORK_TYPES {
        statement
            .execute(params![work_type.0, work_type.1, work_type.3, work_type.2, now, now])
            .map_err(sql_err)?;
    }
    Ok(())
}

fn migrate_4(conn: &Connection) -> Result<(), DbError> {
    conn.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS st_training_jobs (
          id TEXT PRIMARY KEY,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          input TEXT NOT NULL,
          source_risk_item_id INTEGER,
          stage INTEGER NOT NULL DEFAULT 1,
          status TEXT NOT NULL DEFAULT 'pending',
          error_message TEXT,
          stage1_output TEXT,
          stage2_output TEXT,
          stage3_output TEXT,
          stage4_output TEXT,
          stage5_outputs TEXT,
          user_edits TEXT,
          token_usage TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_st_jobs_created ON st_training_jobs(created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_st_jobs_source ON st_training_jobs(source_risk_item_id) WHERE source_risk_item_id IS NOT NULL;
        ",
    )
    .map_err(sql_err)
}

fn migrate_5(conn: &Connection) -> Result<(), DbError> {
    ensure_companies_table(conn)?;
    conn.execute_batch(DUAL_PREVENTION_SQL).map_err(sql_err)
}

fn migrate_6(conn: &Connection) -> Result<(), DbError> {
    ensure_companies_table(conn)?;
    migrate_assessment_status(conn)?;
    migrate_reasoning_logs(conn)?;
    record_legacy_company_anomalies(conn)
}

fn migrate_7(conn: &Connection) -> Result<(), DbError> {
    ensure_companies_table(conn)?;
    ensure_column(conn, "regulation_files", "source_url", "TEXT")?;
    ensure_column(conn, "articles", "source_anchor", "TEXT")?;
    ensure_column(conn, "reasoning_logs", "provenance_json", "TEXT")?;
    ensure_column(conn, "company_data_diagnostics", "resolved_company_id", "TEXT")?;
    conn.execute_batch(DOCUMENT_SQL).map_err(sql_err)
}

fn migrate_8(conn: &Connection) -> Result<(), DbError> {
    conn.execute_batch(REMEDIATION_SQL).map_err(sql_err)
}

fn migrate_9(conn: &Connection) -> Result<(), DbError> {
    if !table_exists(conn, "work_permits")? {
        migrate_3(conn)?;
    }
    migrate_work_permit_lifecycle(conn)
}

fn migrate_12(conn: &Connection) -> Result<(), DbError> {
    if !table_exists(conn, "st_training_jobs")? {
        migrate_4(conn)?;
    }
    ensure_column(conn, "st_training_jobs", "source_snapshot", "TEXT")?;
    ensure_column(conn, "st_training_jobs", "outline_revision", "INTEGER NOT NULL DEFAULT 0")?;
    ensure_column(conn, "st_training_jobs", "chapter_checkpoints", "TEXT")?;
    Ok(())
}

fn migrate_13(conn: &Connection) -> Result<(), DbError> {
    conn.execute_batch(REGULATION_VERSION_SQL).map_err(sql_err)
}

fn migrate_risk_candidates(conn: &Connection) -> Result<(), DbError> {
    conn.execute_batch(RISK_CANDIDATE_SQL).map_err(sql_err)
}

fn migrate_risk_followup(conn: &Connection) -> Result<(), DbError> {
    conn.execute_batch(RISK_FOLLOWUP_SQL).map_err(sql_err)
}

/// 等价于 init.ts 里识别 `work_permits` 表名的正则，但不使用前瞻。
fn work_permits_name_span(sql: &str) -> Option<(usize, usize)> {
    let lower = sql.to_ascii_lowercase();
    let create = lower.find("create table")?;
    let mut index = create + "create table".len();
    let after_create = lower[index..].trim_start();
    index = lower.len() - after_create.len();
    if after_create.starts_with("if not exists") {
        index += "if not exists".len();
        let after_exists = lower[index..].trim_start();
        index = lower.len() - after_exists.len();
    }
    let bytes = sql.as_bytes();
    if index >= bytes.len() {
        return None;
    }
    let name_start = index;
    let name_end = if matches!(bytes[name_start], b'"' | b'`' | b'[') {
        let close = match bytes[name_start] {
            b'"' => b'"',
            b'`' => b'`',
            _ => b']',
        };
        let mut end = name_start + 1;
        while end < bytes.len() && bytes[end] != close {
            end += 1;
        }
        if end >= bytes.len() {
            return None;
        }
        end + 1
    } else {
        let mut end = name_start;
        while end < bytes.len() && (bytes[end].is_ascii_alphanumeric() || bytes[end] == b'_') {
            end += 1;
        }
        end
    };
    let bare = sql[name_start..name_end].trim_matches(|character| matches!(character, '"' | '`' | '[' | ']'));
    if !bare.eq_ignore_ascii_case("work_permits") {
        return None;
    }
    if !sql[name_end..].trim_start().starts_with('(') {
        return None;
    }
    Some((name_start, name_end))
}

fn migrate_work_permit_lifecycle(conn: &Connection) -> Result<(), DbError> {
    let sql = table_sql(conn, "work_permits")?;
    if sql.is_empty() {
        return Err(DbError::message("缺少危险作业申请表"));
    }
    let status_check = regex::Regex::new(
        r#"(?i)CHECK\s*\(\s*(?:"status"|status)\s+IN\s*\(([^)]*)\)\s*\)"#,
    )
    .map_err(sql_err)?;
    if let Some(found) = status_check.captures(&sql) {
        let current = found.get(1).map(|item| item.as_str()).unwrap_or("");
        let required = ["'executing'", "'suspended'", "'closed'"];
        if !required.iter().all(|status| current.contains(status)) {
            let Some((name_start, name_end)) = work_permits_name_span(&sql) else {
                return Err(DbError::message("无法识别危险作业申请表结构"));
            };
            let mut indexes = conn
                .prepare(
                    "SELECT sql FROM sqlite_master WHERE type IN ('index', 'trigger') AND tbl_name = 'work_permits' AND sql IS NOT NULL",
                )
                .map_err(sql_err)?;
            let dependent = indexes
                .query_map([], |row| row.get::<_, String>(0))
                .map_err(sql_err)?
                .collect::<Result<Vec<_>, _>>()
                .map_err(sql_err)?;
            let mut statuses = vec![current.to_string()];
            for status in required {
                if !current.contains(status) {
                    statuses.push(status.to_string());
                }
            }
            let renamed = format!("{}work_permits_c2a{}", &sql[..name_start], &sql[name_end..]);
            let replacement = status_check
                .replace(&renamed, format!("CHECK(status IN ({}))", statuses.join(", ")))
                .into_owned();
            let columns = column_names(conn, "work_permits")?;
            let quoted = columns
                .iter()
                .map(|name| format!("\"{}\"", name.replace('"', "\"\"")))
                .collect::<Vec<_>>()
                .join(", ");
            conn.execute_batch(&replacement).map_err(sql_err)?;
            conn.execute_batch(&format!(
                "INSERT INTO work_permits_c2a ({quoted}) SELECT {quoted} FROM work_permits;
                 DROP TABLE work_permits;
                 ALTER TABLE work_permits_c2a RENAME TO work_permits;"
            ))
            .map_err(sql_err)?;
            for object_sql in dependent {
                conn.execute_batch(&object_sql).map_err(sql_err)?;
            }
        }
    }
    let columns = column_names(conn, "work_permits")?;
    if !columns.iter().any(|name| name == "revision") {
        conn.execute_batch("ALTER TABLE work_permits ADD COLUMN revision INTEGER NOT NULL DEFAULT 0")
            .map_err(sql_err)?;
    }
    conn.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS work_permit_events (
          id TEXT PRIMARY KEY,
          permit_id TEXT NOT NULL REFERENCES work_permits(id),
          actor TEXT NOT NULL,
          action TEXT NOT NULL,
          from_status TEXT NOT NULL,
          to_status TEXT NOT NULL,
          note TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          qualification_snapshot TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_work_permit_events_permit ON work_permit_events(permit_id);
        ",
    )
    .map_err(sql_err)
}

fn migrate_assessment_status(conn: &Connection) -> Result<(), DbError> {
    if !table_exists(conn, "articles")? {
        return Ok(());
    }
    let columns = column_names(conn, "articles")?;
    if !columns.iter().any(|name| name == "assessment_status") {
        conn.execute_batch("ALTER TABLE articles ADD COLUMN assessment_status TEXT")
            .map_err(sql_err)?;
    }
    conn.execute_batch(
        "
        UPDATE articles SET assessment_status = CASE
          WHEN judgment_method = 'not_applicable' THEN 'not_applicable'
          WHEN is_compliant = 1 THEN 'compliant'
          WHEN is_compliant = 0 THEN 'non_compliant'
          ELSE 'unassessed'
        END
        WHERE assessment_status IS NULL
           OR assessment_status NOT IN ('unassessed', 'compliant', 'non_compliant', 'not_applicable');
        UPDATE articles
        SET judgment_method = 'pending_review'
        WHERE judgment_method = 'not_applicable'
           OR judgment_method NOT IN ('manual', 'auto', 'pending_review');
        CREATE INDEX IF NOT EXISTS idx_articles_assessment_status ON articles(assessment_status);
        UPDATE articles SET is_compliant = CASE assessment_status
          WHEN 'compliant' THEN 1
          WHEN 'non_compliant' THEN 0
          ELSE NULL
        END;
        ",
    )
    .map_err(sql_err)
}

fn migrate_reasoning_logs(conn: &Connection) -> Result<(), DbError> {
    if !table_exists(conn, "reasoning_logs")? {
        return Ok(());
    }
    let columns = column_infos(conn, "reasoning_logs")?;
    let Some(target) = columns.iter().find(|column| column.name == "target_article_id") else {
        return Ok(());
    };
    if target.notnull != 1 {
        return Ok(());
    }
    let legacy = format!("reasoning_logs_legacy_{}", now_ms());
    for index in ["idx_reasoning_timestamp", "idx_reasoning_target", "idx_reasoning_model"] {
        if index_exists(conn, index)? {
            conn.execute_batch(&format!("DROP INDEX \"{index}\"")).map_err(sql_err)?;
        }
    }
    set_pragma(conn, "legacy_alter_table", "ON")?;
    let result = (|| {
        conn.execute_batch(&format!("ALTER TABLE reasoning_logs RENAME TO \"{legacy}\""))
            .map_err(sql_err)?;
        let rebuild = format!(
            "
            CREATE TABLE reasoning_logs (
              id TEXT PRIMARY KEY,
              timestamp INTEGER NOT NULL,
              target_article_id TEXT,
              target_article_content TEXT,
              model_used TEXT NOT NULL,
              matched_articles TEXT,
              conclusion TEXT,
              confidence REAL,
              logic_chain TEXT,
              requires_manual_review INTEGER DEFAULT 0,
              user_action TEXT,
              override_value INTEGER,
              override_reason TEXT,
              FOREIGN KEY (target_article_id) REFERENCES articles(id) ON DELETE SET NULL
            );
            INSERT INTO reasoning_logs (
              id, timestamp, target_article_id, target_article_content, model_used,
              matched_articles, conclusion, confidence, logic_chain,
              requires_manual_review, user_action, override_value, override_reason
            )
            SELECT id, timestamp, target_article_id, target_article_content, model_used,
              matched_articles, conclusion, confidence, logic_chain,
              requires_manual_review, user_action, override_value, override_reason
            FROM \"{legacy}\";
            DROP TABLE \"{legacy}\";
            CREATE INDEX IF NOT EXISTS idx_reasoning_timestamp ON reasoning_logs(timestamp);
            CREATE INDEX IF NOT EXISTS idx_reasoning_target ON reasoning_logs(target_article_id);
            CREATE INDEX IF NOT EXISTS idx_reasoning_model ON reasoning_logs(model_used);
            "
        );
        conn.execute_batch(&rebuild).map_err(sql_err)?;
        Ok(())
    })();
    let _ = set_pragma(conn, "legacy_alter_table", "OFF");
    result
}

fn needs_companies_text_rebuild(conn: &Connection) -> Result<bool, DbError> {
    if !table_exists(conn, "companies")? {
        return Ok(false);
    }
    let columns = column_infos(conn, "companies")?;
    let id = columns.iter().find(|column| column.name == "id");
    Ok(id.map(|column| column.declared_type.trim().to_uppercase() != "TEXT").unwrap_or(true))
}

fn ensure_companies_table(conn: &Connection) -> Result<(), DbError> {
    if needs_companies_text_rebuild(conn)? {
        rebuild_companies_table_as_text(conn)?;
    }
    conn.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS companies (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          industry TEXT,
          scale TEXT,
          contact_person TEXT,
          contact_email TEXT,
          metadata TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_companies_name ON companies(name);
        ",
    )
    .map_err(sql_err)
}

fn rebuild_companies_table_as_text(conn: &Connection) -> Result<(), DbError> {
    let foreign_keys: i64 = conn
        .pragma_query_value(None, "foreign_keys", |row| row.get(0))
        .map_err(sql_err)?;
    if foreign_keys != 0 {
        return Err(DbError::message("companies TEXT 重建需要在外键关闭后执行"));
    }
    let legacy = format!("companies_legacy_{}", now_ms());
    let rows = read_rows(conn, "SELECT * FROM companies")?;
    let columns = column_names(conn, "companies")?;
    set_pragma(conn, "legacy_alter_table", "ON")?;
    let result = (|| {
        conn.execute_batch("DROP INDEX IF EXISTS idx_companies_name").map_err(sql_err)?;
        conn.execute_batch(&format!("ALTER TABLE companies RENAME TO \"{legacy}\""))
            .map_err(sql_err)?;
        conn.execute_batch(
            "
            CREATE TABLE companies (
              id TEXT PRIMARY KEY,
              name TEXT NOT NULL,
              industry TEXT,
              scale TEXT,
              contact_person TEXT,
              contact_email TEXT,
              metadata TEXT,
              created_at INTEGER NOT NULL,
              updated_at INTEGER NOT NULL
            );
            CREATE INDEX idx_companies_name ON companies(name);
            ",
        )
        .map_err(sql_err)?;
        let known = [
            "id",
            "name",
            "industry",
            "scale",
            "contact_person",
            "contact_email",
            "metadata",
            "created_at",
            "updated_at",
        ];
        let mut insert = conn
            .prepare(
                "INSERT INTO companies (
                   id, name, industry, scale, contact_person, contact_email, metadata, created_at, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            )
            .map_err(sql_err)?;
        let now = now_ms();
        for row in &rows {
            let id = row.get("id").cloned().unwrap_or(Value::Null);
            if matches!(id, Value::Null) {
                return Err(DbError::message("companies 旧行缺少 id，拒绝丢弃"));
            }
            let id_text = value_string(&id);
            let mut extra = Map::new();
            for name in &columns {
                if !known.contains(&name.as_str()) {
                    extra.insert(name.clone(), value_to_json(row.get(name).cloned().unwrap_or(Value::Null)));
                }
            }
            let metadata_value = row.get("metadata").cloned().unwrap_or(Value::Null);
            if !matches!(metadata_value, Value::Null) && !extra.is_empty() {
                extra.insert("legacyMetadata".to_string(), value_to_json(metadata_value.clone()));
            }
            let metadata = if extra.is_empty() {
                match metadata_value {
                    Value::Null => None,
                    other => Some(value_string(&other)),
                }
            } else {
                Some(JsonValue::Object(extra).to_string())
            };
            let name = row.get("name").cloned().filter(|value| !matches!(value, Value::Null));
            let name = name
                .map(|value| value_string(&value))
                .unwrap_or_else(|| format!("历史企业 {id_text}"));
            let created = column_i64(row, &columns, "created_at").unwrap_or(now);
            let updated = column_i64(row, &columns, "updated_at").unwrap_or(now);
            insert
                .execute(params![
                    id_text,
                    name,
                    optional_text(row, &columns, "industry"),
                    optional_text(row, &columns, "scale"),
                    optional_text(row, &columns, "contact_person"),
                    optional_text(row, &columns, "contact_email"),
                    metadata,
                    created,
                    updated,
                ])
                .map_err(sql_err)?;
        }
        conn.execute_batch(&format!("DROP TABLE \"{legacy}\"")).map_err(sql_err)?;
        Ok(())
    })();
    let _ = set_pragma(conn, "legacy_alter_table", "OFF");
    result
}

fn record_legacy_company_anomalies(conn: &Connection) -> Result<(), DbError> {
    ensure_companies_table(conn)?;
    conn.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS company_data_diagnostics (
          id TEXT PRIMARY KEY,
          table_name TEXT NOT NULL,
          row_id TEXT NOT NULL,
          legacy_company_id TEXT NOT NULL,
          issue TEXT NOT NULL,
          resolved_company_id TEXT,
          detected_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_company_diagnostics_company
          ON company_data_diagnostics(legacy_company_id);
        ",
    )
    .map_err(sql_err)?;
    ensure_column(conn, "company_data_diagnostics", "resolved_company_id", "TEXT")?;
    let now = now_ms();
    for (table, row_column) in [
        ("dp_activities", "id"),
        ("dp_risk_items", "id"),
        ("dp_inspection_items", "id"),
    ] {
        if !table_exists(conn, table)? {
            continue;
        }
        let query = format!(
            "SELECT src.\"{row_column}\" AS row_id, CAST(src.company_id AS TEXT) AS company_id
             FROM \"{table}\" AS src WHERE src.company_id IS NOT NULL"
        );
        let mut statement = conn.prepare(&query).map_err(sql_err)?;
        let rows = statement
            .query_map([], |row| Ok((value_string(&row.get::<_, Value>(0)?), value_string(&row.get::<_, Value>(1)?))))
            .map_err(sql_err)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(sql_err)?;
        for (row_id, company_id) in rows {
            let existing = conn
                .query_row("SELECT id FROM companies WHERE id = ?1", [&company_id], |_| Ok(()))
                .optional()
                .map_err(sql_err)?;
            if existing.is_none() {
                conn.execute(
                    "INSERT OR IGNORE INTO companies (id, name, metadata, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![
                        company_id,
                        format!("待确认的历史企业 ({company_id})"),
                        r#"{"legacyPlaceholder":true}"#,
                        now,
                        now,
                    ],
                )
                .map_err(sql_err)?;
            }
            if existing.is_none() || company_id.chars().all(|character| character.is_ascii_digit()) {
                let key = format!("{table}:{row_id}:{company_id}");
                let mut hasher = Sha256::new();
                hasher.update(key.as_bytes());
                let id = format!("{:x}", hasher.finalize());
                conn.execute(
                    "INSERT OR IGNORE INTO company_data_diagnostics
                     (id, table_name, row_id, legacy_company_id, issue, resolved_company_id, detected_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, NULL, ?6)",
                    params![
                        id,
                        table,
                        row_id,
                        company_id,
                        "legacy company_id awaits active profile ownership resolution",
                        now,
                    ],
                )
                .map_err(sql_err)?;
            }
        }
    }
    Ok(())
}

fn resolve_legacy_company_ownership(conn: &Connection, active_company_id: &str) -> Result<(), DbError> {
    let mut owners = Vec::new();
    for table in ["dp_activities", "dp_risk_items", "dp_inspection_items"] {
        if !table_exists(conn, table)? {
            continue;
        }
        let mut statement = conn
            .prepare(&format!(
                "SELECT DISTINCT CAST(company_id AS TEXT) AS company_id FROM \"{table}\" WHERE company_id IS NOT NULL"
            ))
            .map_err(sql_err)?;
        let ids = statement
            .query_map([], |row| row.get::<_, Value>(0).map(|value| value_string(&value)))
            .map_err(sql_err)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(sql_err)?;
        for company_id in ids {
            if !owners.iter().any(|existing: &String| existing == &company_id) {
                owners.push(company_id);
            }
        }
    }
    if owners.is_empty() {
        return Ok(());
    }
    if owners.len() == 1 && owners[0] == active_company_id {
        if table_exists(conn, "company_data_diagnostics")? {
            conn.execute(
                "UPDATE company_data_diagnostics SET resolved_company_id = ?1,
                   issue = 'company_id matched the active TEXT company profile'
                 WHERE legacy_company_id = ?1 AND resolved_company_id IS NULL",
                [active_company_id],
            )
            .map_err(sql_err)?;
        }
        return Ok(());
    }
    if owners.len() != 1 {
        return Err(DbError::message(format!(
            "旧风险数据包含多个企业归属 ({}), 无法安全绑定到当前企业 {active_company_id}",
            owners.join(", ")
        )));
    }
    let legacy_id = &owners[0];
    if !legacy_id.chars().all(|character| character.is_ascii_digit()) {
        return Err(DbError::message(format!(
            "旧风险数据企业 ID {legacy_id} 与当前企业 {active_company_id} 不匹配，无法推断归属"
        )));
    }
    for table in ["dp_activities", "dp_risk_items", "dp_inspection_items"] {
        if !table_exists(conn, table)? {
            continue;
        }
        conn.execute(
            &format!("UPDATE \"{table}\" SET company_id = ?1 WHERE CAST(company_id AS TEXT) = ?2"),
            params![active_company_id, legacy_id],
        )
        .map_err(sql_err)?;
    }
    if table_exists(conn, "company_data_diagnostics")? {
        conn.execute(
            "UPDATE company_data_diagnostics SET resolved_company_id = ?1,
               issue = 'single legacy numeric owner mapped using the isolated company database and active profile'
             WHERE legacy_company_id = ?2 AND resolved_company_id IS NULL",
            params![active_company_id, legacy_id],
        )
        .map_err(sql_err)?;
    }
    Ok(())
}

pub fn seed_company_profile(conn: &Connection, company: &CompanyProfile) -> Result<(), DbError> {
    if company.id.trim().is_empty() {
        return Err(DbError::message("企业资料缺少有效 id"));
    }
    if company.name.trim().is_empty() {
        return Err(DbError::message("企业资料缺少有效 name"));
    }
    let tx = conn.unchecked_transaction().map_err(sql_err)?;
    let result = (|| {
        ensure_companies_table(conn)?;
        let now = now_ms();
        let created = match company.created_at {
            Some(value) if value != 0 => value,
            _ => now,
        };
        let updated = match company.updated_at {
            Some(value) if value != 0 => value,
            _ => now,
        };
        conn.execute(
            "INSERT INTO companies (
               id, name, industry, scale, contact_person, contact_email, metadata, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
             ON CONFLICT(id) DO UPDATE SET
               name = excluded.name,
               industry = excluded.industry,
               scale = excluded.scale,
               contact_person = excluded.contact_person,
               contact_email = excluded.contact_email,
               metadata = excluded.metadata,
               updated_at = excluded.updated_at",
            params![
                company.id,
                company.name,
                blank_to_null(company.industry.as_deref()),
                blank_to_null(company.scale.as_deref()),
                blank_to_null(company.contact_person.as_deref()),
                blank_to_null(company.contact_email.as_deref()),
                company.metadata.as_ref().map(|value| value.to_string()),
                created,
                updated,
            ],
        )
        .map_err(sql_err)?;
        resolve_legacy_company_ownership(conn, &company.id)?;
        let violations = foreign_key_violations(conn)?;
        if violations > 0 {
            return Err(DbError::message(format!("企业资料绑定后外键检查失败: {violations} 条引用异常")));
        }
        Ok(())
    })();
    match result {
        Ok(()) => tx.commit().map_err(sql_err),
        Err(error) => {
            let _ = tx.rollback();
            Err(error)
        }
    }
}

fn blank_to_null(value: Option<&str>) -> Option<&str> {
    value.filter(|text| !text.is_empty())
}

fn create_latest_core_tables(conn: &Connection) -> Result<(), DbError> {
    conn.execute_batch(LATEST_CORE_SQL).map_err(sql_err)?;
    ensure_companies_table(conn)
}

fn seed_default_categories(conn: &Connection) -> Result<(), DbError> {
    let count: i64 = conn
        .query_row("SELECT COUNT(*) FROM categories", [], |row| row.get(0))
        .map_err(sql_err)?;
    if count > 0 {
        return Ok(());
    }
    let mut statement = conn
        .prepare(
            "INSERT INTO categories (id, name, parent_id, level, keywords, description, sort_order)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        )
        .map_err(sql_err)?;
    for category in DEFAULT_CATEGORIES {
        statement
            .execute(params![
                category.0,
                category.1,
                category.2,
                category.3,
                category.4,
                category.5,
                category.6,
            ])
            .map_err(sql_err)?;
    }
    Ok(())
}

fn read_rows(conn: &Connection, sql: &str) -> Result<Vec<BTreeMap<String, Value>>, DbError> {
    let mut statement = conn.prepare(sql).map_err(sql_err)?;
    let names = statement
        .column_names()
        .into_iter()
        .map(str::to_string)
        .collect::<Vec<_>>();
    let mut rows = Vec::new();
    let mut query = statement.query([]).map_err(sql_err)?;
    while let Some(row) = query.next().map_err(sql_err)? {
        let mut record = BTreeMap::new();
        for (index, name) in names.iter().enumerate() {
            record.insert(name.clone(), row.get::<_, Value>(index).map_err(sql_err)?);
        }
        rows.push(record);
    }
    Ok(rows)
}

fn value_string(value: &Value) -> String {
    match value {
        Value::Null => String::new(),
        Value::Integer(value) => value.to_string(),
        Value::Real(value) => value.to_string(),
        Value::Text(value) => value.clone(),
        Value::Blob(value) => String::from_utf8_lossy(value).into_owned(),
    }
}

fn value_to_json(value: Value) -> JsonValue {
    match value {
        Value::Null => JsonValue::Null,
        Value::Integer(value) => JsonValue::from(value),
        Value::Real(value) => serde_json::Number::from_f64(value)
            .map(JsonValue::Number)
            .unwrap_or(JsonValue::Null),
        Value::Text(value) => JsonValue::String(value),
        Value::Blob(value) => JsonValue::String(String::from_utf8_lossy(&value).into_owned()),
    }
}

fn column_i64(row: &BTreeMap<String, Value>, columns: &[String], name: &str) -> Option<i64> {
    if !columns.iter().any(|column| column == name) {
        return None;
    }
    match row.get(name) {
        Some(Value::Integer(value)) => Some(*value),
        Some(Value::Text(value)) => value.parse().ok(),
        _ => None,
    }
}

fn optional_text(row: &BTreeMap<String, Value>, columns: &[String], name: &str) -> Option<String> {
    if !columns.iter().any(|column| column == name) {
        return None;
    }
    match row.get(name) {
        Some(Value::Null) | None => None,
        Some(value) => Some(value_string(value)),
    }
}

const STANDARD_WORK_TYPES: &[(&str, &str, i64, &str)] = &[
    ("wt-hot-work", "动火作业", 4, "在禁火区进行焊接、切割等可能产生火焰、火花或高温的作业"),
    ("wt-confined-space", "受限空间作业", 5, "进入塔、罐、槽、管道、地下室等受限空间进行的作业"),
    ("wt-blind-plate", "盲板抽堵作业", 3, "在设备管道上抽堵盲板的作业"),
    ("wt-height-work", "高处作业", 4, "在坠落高度基准面2米及以上有可能坠落的高处进行的作业"),
    ("wt-lifting", "吊装作业", 4, "利用各种吊装机具将设备、工件、器具等吊起的作业"),
    ("wt-temp-power", "临时用电作业", 3, "在正式运行的电源上接拆临时电源的作业"),
    ("wt-excavation", "动土作业", 3, "在厂区地面进行挖掘、打桩等作业"),
    ("wt-road-closure", "断路作业", 2, "在厂区交通道路上进行施工影响正常交通的作业"),
];

const DEFAULT_CATEGORIES: &[(&str, &str, Option<&str>, i64, &str, &str, i64)] = &[
    (
        "cat-safety",
        "安全类",
        None,
        1,
        r#"["安全生产","安全管理","事故","隐患","安全检查","应急预案","安全培训","安全责任","危险化学品","重大危险源"]"#,
        "安全生产相关法规",
        1,
    ),
    (
        "cat-env",
        "环保类",
        None,
        1,
        r#"["环境保护","污染防治","排放","废弃物","生态环境","排污","环境影响","碳排放","水污染","大气污染"]"#,
        "环境保护相关法规",
        2,
    ),
    (
        "cat-health",
        "职业健康类",
        None,
        1,
        r#"["职业健康","职业病","劳动保护","职业卫生","有害因素","粉尘","噪声","高温","有毒有害","劳动防护"]"#,
        "职业健康相关法规",
        3,
    ),
    (
        "cat-safety-equipment",
        "特种设备类",
        Some("cat-safety"),
        2,
        r#"["特种设备","锅炉","压力容器","电梯","起重","压力管道","客运索道","大型游乐设施","场内机动车"]"#,
        "特种设备安全法规",
        1,
    ),
    (
        "cat-safety-fire",
        "消防类",
        Some("cat-safety"),
        2,
        r#"["消防","火灾","灭火","防火","消防设施","消防通道","消防栓","自动报警","消防器材"]"#,
        "消防安全法规",
        2,
    ),
];

const LATEST_CORE_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS categories (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  parent_id TEXT,
  level INTEGER NOT NULL DEFAULT 1,
  keywords TEXT,
  description TEXT,
  sort_order INTEGER DEFAULT 0,
  FOREIGN KEY (parent_id) REFERENCES categories(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_categories_parent ON categories(parent_id);
CREATE INDEX IF NOT EXISTS idx_categories_level ON categories(level);

CREATE TABLE IF NOT EXISTS regulation_files (
  id TEXT PRIMARY KEY,
  file_name TEXT NOT NULL,
  file_type TEXT NOT NULL CHECK(file_type IN ('pdf', 'docx', 'xlsx')),
  upload_time INTEGER NOT NULL,
  vault_file_path TEXT,
  regulation_name TEXT NOT NULL,
  publish_org TEXT,
  publish_date TEXT,
  effective_date TEXT,
  source_url TEXT,
  article_count INTEGER DEFAULT 0,
  category_id TEXT,
  category_confidence REAL,
  category_manually_set INTEGER DEFAULT 0,
  compliance_rate REAL DEFAULT 0,
  compliant_count INTEGER DEFAULT 0,
  non_compliant_count INTEGER DEFAULT 0,
  not_applicable_count INTEGER DEFAULT 0,
  unjudged_count INTEGER DEFAULT 0,
  auto_judged_count INTEGER DEFAULT 0,
  manual_judged_count INTEGER DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_reg_files_upload_time ON regulation_files(upload_time);
CREATE INDEX IF NOT EXISTS idx_reg_files_name ON regulation_files(regulation_name);
CREATE INDEX IF NOT EXISTS idx_reg_files_compliance ON regulation_files(compliance_rate);
CREATE INDEX IF NOT EXISTS idx_reg_files_category ON regulation_files(category_id);

CREATE TABLE IF NOT EXISTS articles (
  id TEXT PRIMARY KEY,
  regulation_file_id TEXT NOT NULL,
  article_number TEXT NOT NULL,
  title TEXT,
  content TEXT NOT NULL,
  content_hash TEXT,
  is_compliant INTEGER,
  source_anchor TEXT,
  assessment_status TEXT NOT NULL DEFAULT 'unassessed'
    CHECK(assessment_status IN ('unassessed', 'compliant', 'non_compliant', 'not_applicable')),
  judgment_method TEXT CHECK(judgment_method IN ('manual', 'auto', 'pending_review')),
  judgment_time INTEGER,
  judgment_confidence REAL,
  notes TEXT,
  non_compliance_description TEXT,
  non_compliance_remediation_plan TEXT,
  non_compliance_responsible_person TEXT,
  non_compliance_deadline TEXT,
  reasoning_source_article_id TEXT,
  reasoning_source_regulation_name TEXT,
  reasoning_source_article_number TEXT,
  reasoning_similarity REAL,
  reasoning_logic_chain TEXT,
  reasoning_confidence REAL,
  reasoning_model_used TEXT,
  reasoning_timestamp INTEGER,
  FOREIGN KEY (regulation_file_id) REFERENCES regulation_files(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_articles_reg_id ON articles(regulation_file_id);
CREATE INDEX IF NOT EXISTS idx_articles_compliant ON articles(is_compliant);
CREATE INDEX IF NOT EXISTS idx_articles_assessment_status ON articles(assessment_status);
CREATE INDEX IF NOT EXISTS idx_articles_method ON articles(judgment_method);
CREATE INDEX IF NOT EXISTS idx_articles_hash ON articles(content_hash);
CREATE INDEX IF NOT EXISTS idx_articles_file_assessment ON articles(regulation_file_id, assessment_status, judgment_method);

CREATE TABLE IF NOT EXISTS reasoning_logs (
  id TEXT PRIMARY KEY,
  timestamp INTEGER NOT NULL,
  target_article_id TEXT,
  target_article_content TEXT,
  model_used TEXT NOT NULL,
  matched_articles TEXT,
  conclusion TEXT,
  confidence REAL,
  logic_chain TEXT,
  requires_manual_review INTEGER DEFAULT 0,
  user_action TEXT,
  override_value INTEGER,
  override_reason TEXT,
  provenance_json TEXT,
  FOREIGN KEY (target_article_id) REFERENCES articles(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_reasoning_timestamp ON reasoning_logs(timestamp);
CREATE INDEX IF NOT EXISTS idx_reasoning_target ON reasoning_logs(target_article_id);
CREATE INDEX IF NOT EXISTS idx_reasoning_model ON reasoning_logs(model_used);

CREATE TABLE IF NOT EXISTS reports (
  id TEXT PRIMARY KEY,
  regulation_file_id TEXT,
  generated_time INTEGER NOT NULL,
  type TEXT NOT NULL CHECK(type IN ('single', 'enterprise')),
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  FOREIGN KEY (regulation_file_id) REFERENCES regulation_files(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_reports_reg_id ON reports(regulation_file_id);
CREATE INDEX IF NOT EXISTS idx_reports_time ON reports(generated_time);
CREATE INDEX IF NOT EXISTS idx_reports_type ON reports(type);
"#;

const WORK_PERMIT_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS work_types (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT NOT NULL CHECK(category IN ('standard', 'custom')),
  description TEXT,
  risk_level INTEGER DEFAULT 1 CHECK(risk_level BETWEEN 1 AND 5),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS work_permits (
  id TEXT PRIMARY KEY,
  permit_number TEXT NOT NULL UNIQUE,
  work_type_id TEXT NOT NULL,
  work_type_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft', 'submitted', 'ai_analyzing', 'ai_completed', 'approved', 'rejected', 'cancelled')),
  work_location TEXT NOT NULL,
  work_start_time INTEGER NOT NULL,
  work_end_time INTEGER NOT NULL,
  work_content TEXT NOT NULL,
  work_area_description TEXT,
  applicant_name TEXT NOT NULL,
  applicant_department TEXT,
  applicant_phone TEXT,
  application_time INTEGER NOT NULL,
  ai_analysis_id TEXT,
  ai_analysis_time INTEGER,
  ai_analysis_result TEXT,
  ai_report_id TEXT,
  reviewer_name TEXT,
  review_time INTEGER,
  review_comments TEXT,
  review_status TEXT CHECK(review_status IN ('approved', 'rejected')),
  company_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (work_type_id) REFERENCES work_types(id)
);
CREATE TABLE IF NOT EXISTS work_permit_personnel (
  id TEXT PRIMARY KEY,
  work_permit_id TEXT NOT NULL,
  name TEXT NOT NULL,
  employee_id TEXT,
  phone TEXT,
  role TEXT CHECK(role IN ('负责人', '监护人', '作业人员')),
  created_at INTEGER NOT NULL,
  FOREIGN KEY (work_permit_id) REFERENCES work_permits(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS personnel_certificates (
  id TEXT PRIMARY KEY,
  personnel_id TEXT NOT NULL,
  certificate_type TEXT NOT NULL,
  certificate_number TEXT,
  issue_date INTEGER,
  expiry_date INTEGER,
  issuing_authority TEXT,
  is_valid INTEGER DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (personnel_id) REFERENCES work_permit_personnel(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS ai_analysis_reports (
  id TEXT PRIMARY KEY,
  work_permit_id TEXT NOT NULL,
  report_type TEXT NOT NULL CHECK(report_type IN ('gsa', 'risk_assessment', 'compliance_check')),
  weather_analysis TEXT,
  cross_work_analysis TEXT,
  personnel_analysis TEXT,
  equipment_analysis TEXT,
  overall_risk_score REAL,
  risk_level TEXT CHECK(risk_level IN ('low', 'medium', 'high', 'critical')),
  report_content TEXT,
  recommendations TEXT,
  ai_model_used TEXT,
  analysis_duration INTEGER,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (work_permit_id) REFERENCES work_permits(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS factory_zones (
  id TEXT PRIMARY KEY,
  zone_name TEXT NOT NULL,
  zone_type TEXT,
  parent_zone_id TEXT,
  boundary_data TEXT,
  risk_level INTEGER DEFAULT 1,
  description TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (parent_zone_id) REFERENCES factory_zones(id)
);
CREATE TABLE IF NOT EXISTS equipment_assets (
  id TEXT PRIMARY KEY,
  equipment_name TEXT NOT NULL,
  equipment_code TEXT UNIQUE,
  equipment_type TEXT,
  location_zone_id TEXT,
  status TEXT DEFAULT 'normal' CHECK(status IN ('normal', 'maintenance', 'out_of_service')),
  last_maintenance_date INTEGER,
  next_maintenance_date INTEGER,
  description TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (location_zone_id) REFERENCES factory_zones(id)
);
CREATE INDEX IF NOT EXISTS idx_work_permits_status ON work_permits(status);
CREATE INDEX IF NOT EXISTS idx_work_permits_type ON work_permits(work_type_id);
CREATE INDEX IF NOT EXISTS idx_work_permits_time ON work_permits(work_start_time, work_end_time);
CREATE INDEX IF NOT EXISTS idx_work_permits_company ON work_permits(company_id);
CREATE INDEX IF NOT EXISTS idx_work_permit_personnel_permit ON work_permit_personnel(work_permit_id);
CREATE INDEX IF NOT EXISTS idx_personnel_certificates_personnel ON personnel_certificates(personnel_id);
CREATE INDEX IF NOT EXISTS idx_ai_reports_permit ON ai_analysis_reports(work_permit_id);
CREATE INDEX IF NOT EXISTS idx_factory_zones_parent ON factory_zones(parent_zone_id);
CREATE INDEX IF NOT EXISTS idx_equipment_zone ON equipment_assets(location_zone_id);
"#;

const DUAL_PREVENTION_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS dp_activities (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  company_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  activity_type TEXT NOT NULL CHECK(activity_type IN ('regular', 'unusual', 'emergency')),
  sort_order INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'confirmed' CHECK(status IN ('draft', 'confirmed')),
  source TEXT NOT NULL DEFAULT 'ai' CHECK(source IN ('ai', 'manual')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_dp_activities_company ON dp_activities(company_id);
CREATE INDEX IF NOT EXISTS idx_dp_activities_type ON dp_activities(activity_type);
CREATE TABLE IF NOT EXISTS dp_risk_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  activity_id INTEGER NOT NULL,
  company_id INTEGER NOT NULL,
  hazard_source TEXT NOT NULL,
  hazard_category TEXT NOT NULL CHECK(hazard_category IN ('energy', 'material', 'behavior', 'environment')),
  accident_type TEXT NOT NULL,
  eval_method TEXT NOT NULL DEFAULT 'lec' CHECK(eval_method IN ('lec', 'matrix')),
  lec_l REAL,
  lec_e REAL,
  lec_c REAL,
  lec_d REAL,
  matrix_likelihood TEXT,
  matrix_severity TEXT,
  matrix_level TEXT,
  risk_level TEXT NOT NULL CHECK(risk_level IN ('red', 'orange', 'yellow', 'blue')),
  legal_basis TEXT,
  ai_adjusted INTEGER NOT NULL DEFAULT 0,
  adjust_reason TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (activity_id) REFERENCES dp_activities(id) ON DELETE CASCADE,
  FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_dp_risk_items_activity ON dp_risk_items(activity_id);
CREATE INDEX IF NOT EXISTS idx_dp_risk_items_company ON dp_risk_items(company_id);
CREATE INDEX IF NOT EXISTS idx_dp_risk_items_level ON dp_risk_items(risk_level);
CREATE TABLE IF NOT EXISTS dp_control_measures (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  risk_item_id INTEGER NOT NULL,
  hierarchy TEXT NOT NULL CHECK(hierarchy IN ('eliminate', 'substitute', 'engineering', 'administrative', 'ppe')),
  control_level TEXT NOT NULL CHECK(control_level IN ('company', 'workshop', 'team', 'post')),
  content TEXT NOT NULL,
  responsible_role TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (risk_item_id) REFERENCES dp_risk_items(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_dp_control_measures_risk ON dp_control_measures(risk_item_id);
CREATE INDEX IF NOT EXISTS idx_dp_control_measures_level ON dp_control_measures(control_level);
CREATE TABLE IF NOT EXISTS dp_inspection_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  risk_item_id INTEGER NOT NULL,
  company_id INTEGER NOT NULL,
  frequency TEXT NOT NULL CHECK(frequency IN ('daily', 'weekly', 'monthly', 'quarterly', 'yearly')),
  control_level TEXT NOT NULL CHECK(control_level IN ('post', 'team', 'workshop', 'company')),
  content TEXT NOT NULL,
  standard TEXT NOT NULL,
  method TEXT,
  responsible_role TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (risk_item_id) REFERENCES dp_risk_items(id) ON DELETE CASCADE,
  FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_dp_inspection_items_risk ON dp_inspection_items(risk_item_id);
CREATE INDEX IF NOT EXISTS idx_dp_inspection_items_freq ON dp_inspection_items(frequency);
CREATE INDEX IF NOT EXISTS idx_dp_inspection_items_level ON dp_inspection_items(control_level);
"#;

const DOCUMENT_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS document_import_jobs (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  file_name TEXT NOT NULL,
  file_type TEXT NOT NULL CHECK(file_type IN ('pdf', 'docx')),
  source_hash TEXT NOT NULL,
  storage_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK(status IN ('pending', 'parsing', 'needs_review', 'committing', 'completed', 'failed', 'cancelled', 'interrupted')),
  progress REAL NOT NULL DEFAULT 0 CHECK(progress >= 0 AND progress <= 1),
  stage TEXT,
  attempt INTEGER NOT NULL DEFAULT 1 CHECK(attempt > 0),
  error TEXT,
  regulation_file_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(company_id, source_hash),
  UNIQUE(company_id, storage_name),
  FOREIGN KEY (regulation_file_id) REFERENCES regulation_files(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_document_jobs_company_status
  ON document_import_jobs(company_id, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_document_jobs_source_hash
  ON document_import_jobs(company_id, source_hash);
CREATE INDEX IF NOT EXISTS idx_document_jobs_regulation
  ON document_import_jobs(company_id, regulation_file_id);
CREATE TABLE IF NOT EXISTS document_import_drafts (
  job_id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  draft_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (job_id) REFERENCES document_import_jobs(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_document_drafts_company
  ON document_import_drafts(company_id, updated_at DESC);
CREATE TABLE IF NOT EXISTS document_import_checkpoints (
  job_id TEXT NOT NULL,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  stage TEXT NOT NULL,
  value_json TEXT NOT NULL,
  completed INTEGER NOT NULL DEFAULT 0 CHECK(completed IN (0, 1)),
  attempt INTEGER NOT NULL CHECK(attempt > 0),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(job_id, stage),
  FOREIGN KEY (job_id) REFERENCES document_import_jobs(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_document_checkpoints_company
  ON document_import_checkpoints(company_id, job_id);
CREATE TABLE IF NOT EXISTS article_evidence (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  article_id TEXT NOT NULL,
  file_name TEXT NOT NULL,
  storage_name TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  byte_size INTEGER NOT NULL CHECK(byte_size >= 0),
  mime_type TEXT,
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  UNIQUE(company_id, storage_name),
  FOREIGN KEY (article_id) REFERENCES articles(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_article_evidence_article
  ON article_evidence(company_id, article_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_article_evidence_hash
  ON article_evidence(company_id, sha256);
"#;

const REMEDIATION_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS risk_company_profiles(company_id TEXT PRIMARY KEY REFERENCES companies(id), profile_json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS inspection_executions(id TEXT PRIMARY KEY,company_id TEXT NOT NULL REFERENCES companies(id),payload TEXT NOT NULL,created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS remediation_orders(id TEXT PRIMARY KEY,company_id TEXT NOT NULL REFERENCES companies(id),source_kind TEXT NOT NULL,source_id TEXT NOT NULL,status TEXT NOT NULL,revision INTEGER NOT NULL,payload TEXT NOT NULL,updated_at INTEGER NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS remediation_active_source ON remediation_orders(company_id,source_kind,source_id) WHERE status!='closed';
CREATE TABLE IF NOT EXISTS remediation_requests(company_id TEXT NOT NULL,request_id TEXT NOT NULL,order_id TEXT NOT NULL REFERENCES remediation_orders(id),input_json TEXT NOT NULL,PRIMARY KEY(company_id,request_id));
CREATE TABLE IF NOT EXISTS remediation_events(id TEXT PRIMARY KEY,order_id TEXT NOT NULL REFERENCES remediation_orders(id),payload TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS remediation_evidence(id TEXT PRIMARY KEY,order_id TEXT NOT NULL REFERENCES remediation_orders(id),payload TEXT NOT NULL,removed_at INTEGER);
CREATE INDEX IF NOT EXISTS remediation_company_updated ON remediation_orders(company_id,updated_at DESC);
CREATE INDEX IF NOT EXISTS inspection_company_created ON inspection_executions(company_id,created_at DESC);
"#;

const RISK_CANDIDATE_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS risk_candidate_adoptions (
  candidate_id TEXT PRIMARY KEY NOT NULL,
  company_id TEXT NOT NULL,
  activity_id INTEGER NOT NULL,
  activity_hash TEXT NOT NULL,
  risk_id INTEGER NOT NULL,
  suggestion_json TEXT NOT NULL,
  citations_json TEXT NOT NULL,
  prompt_version TEXT NOT NULL,
  model TEXT NOT NULL,
  lec_l REAL NOT NULL,
  lec_e REAL NOT NULL,
  lec_c REAL NOT NULL,
  lec_d REAL NOT NULL,
  risk_level TEXT NOT NULL,
  adopted_at INTEGER NOT NULL
);
"#;

const RISK_FOLLOWUP_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS risk_followup_adoptions (
  candidate_id TEXT PRIMARY KEY NOT NULL,
  company_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('control', 'inspection')),
  risk_id INTEGER NOT NULL,
  item_id INTEGER NOT NULL,
  control_measure_id INTEGER,
  suggestion_json TEXT NOT NULL,
  source_json TEXT NOT NULL,
  source_hash TEXT NOT NULL,
  citations_json TEXT NOT NULL,
  prompt_version TEXT NOT NULL,
  model TEXT NOT NULL,
  adopted_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_risk_followup_adoptions_item
  ON risk_followup_adoptions(company_id, kind, item_id);
"#;

const REGULATION_VERSION_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS regulation_version_members (
  file_id TEXT PRIMARY KEY NOT NULL REFERENCES regulation_files(id) ON DELETE RESTRICT,
  series_id TEXT NOT NULL,
  sequence INTEGER NOT NULL CHECK(sequence >= 1),
  label TEXT NOT NULL,
  legal_status TEXT NOT NULL DEFAULT 'unknown'
    CHECK(legal_status IN ('unknown', 'not_yet_effective', 'in_force', 'superseded', 'repealed')),
  expires_on TEXT,
  document_number TEXT,
  jurisdiction TEXT,
  UNIQUE(series_id, sequence)
);
CREATE TABLE IF NOT EXISTS regulation_version_comparisons (
  id TEXT PRIMARY KEY NOT NULL,
  older_file_id TEXT NOT NULL UNIQUE REFERENCES regulation_version_members(file_id) ON DELETE RESTRICT,
  newer_file_id TEXT NOT NULL UNIQUE REFERENCES regulation_version_members(file_id) ON DELETE RESTRICT,
  unchanged_count INTEGER NOT NULL CHECK(unchanged_count >= 0),
  created_at INTEGER NOT NULL,
  CHECK(older_file_id <> newer_file_id)
);
CREATE TABLE IF NOT EXISTS regulation_version_changes (
  id TEXT PRIMARY KEY NOT NULL,
  comparison_id TEXT NOT NULL REFERENCES regulation_version_comparisons(id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK(position >= 0),
  number TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('added', 'removed', 'changed', 'ambiguous')),
  review_status TEXT NOT NULL DEFAULT 'pending' CHECK(review_status IN ('pending', 'reviewed')),
  review_note TEXT NOT NULL DEFAULT '',
  reviewed_at INTEGER,
  before_json TEXT NOT NULL,
  after_json TEXT NOT NULL,
  impacts_json TEXT NOT NULL,
  impact_count INTEGER NOT NULL CHECK(impact_count >= 0),
  UNIQUE(comparison_id, position)
);
"#;

