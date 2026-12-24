use rusqlite::{params, Connection};

use crate::error::PermitError;
use crate::work_types::STANDARD_WORK_TYPES;

/// 迁移 3 的许可表。状态检查还不包含 executing / suspended / closed，也没有 revision。
const MIGRATION_3: &str = r#"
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

pub fn ensure_schema(conn: &Connection, now: i64) -> Result<(), PermitError> {
    conn.pragma_update(None, "foreign_keys", "OFF")
        .map_err(sql_err)?;
    conn.execute_batch(MIGRATION_3).map_err(sql_err)?;
    seed_standard_types(conn, now)?;
    migrate_work_permit_lifecycle(conn)?;
    conn.pragma_update(None, "foreign_keys", "ON")
        .map_err(sql_err)?;
    Ok(())
}

fn seed_standard_types(conn: &Connection, now: i64) -> Result<(), PermitError> {
    for spec in &STANDARD_WORK_TYPES {
        conn.execute(
            "INSERT OR IGNORE INTO work_types (id, name, category, description, risk_level, created_at, updated_at) VALUES (?1, ?2, 'standard', ?3, ?4, ?5, ?6)",
            params![spec.id, spec.name, spec.description, spec.risk_level, now, now],
        ).map_err(sql_err)?;
    }
    Ok(())
}

/// 与 `migrateWorkPermitLifecycle` 相同：旧状态检查补上执行中的三个状态，再补 revision 和事件表。
pub fn migrate_work_permit_lifecycle(conn: &Connection) -> Result<(), PermitError> {
    let table_sql: Option<String> = conn
        .query_row(
            "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'work_permits'",
            [],
            |row| row.get(0),
        )
        .map_err(sql_err)?;
    let Some(table_sql) = table_sql else {
        return Err(PermitError::new("缺少危险作业申请表"));
    };
    if let Some((_, _, list)) = status_check(&table_sql) {
        let needed = ["'executing'", "'suspended'", "'closed'"];
        if !needed.iter().all(|status| list.contains(status)) {
            if !table_name_ok(&table_sql) {
                return Err(PermitError::new("无法识别危险作业申请表结构"));
            }
            let mut dependent = Vec::new();
            {
                let mut stmt = conn.prepare(
                    "SELECT sql FROM sqlite_master WHERE type IN ('index', 'trigger') AND tbl_name = 'work_permits' AND sql IS NOT NULL",
                ).map_err(sql_err)?;
                let rows = stmt
                    .query_map([], |row| row.get::<_, String>(0))
                    .map_err(sql_err)?;
                for row in rows {
                    dependent.push(row.map_err(sql_err)?);
                }
            }
            let renamed = rename_create_table(&table_sql)
                .ok_or_else(|| PermitError::new("无法识别危险作业申请表结构"))?;
            let (start, end, list) = status_check(&renamed)
                .ok_or_else(|| PermitError::new("无法识别危险作业申请表结构"))?;
            let mut extras = Vec::new();
            for status in needed {
                if !list.contains(status) {
                    extras.push(status);
                }
            }
            let mut parts = vec![list.trim().to_string()];
            parts.extend(extras.into_iter().map(str::to_string));
            let check = format!("CHECK(status IN ({}))", parts.join(", "));
            let replacement = format!("{}{}{}", &renamed[..start], check, &renamed[end..]);
            let columns = quoted_columns(conn)?;
            conn.execute_batch(&replacement).map_err(sql_err)?;
            conn.execute_batch(&format!(
                "INSERT INTO work_permits_c2a ({columns}) SELECT {columns} FROM work_permits; DROP TABLE work_permits; ALTER TABLE work_permits_c2a RENAME TO work_permits;"
            )).map_err(sql_err)?;
            for object in dependent {
                conn.execute_batch(&object).map_err(sql_err)?;
            }
        }
    }
    let has_revision = quoted_columns(conn)?
        .split(',')
        .any(|column| column.trim() == "\"revision\"");
    if !has_revision {
        conn.execute_batch(
            "ALTER TABLE work_permits ADD COLUMN revision INTEGER NOT NULL DEFAULT 0",
        )
        .map_err(sql_err)?;
    }
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS work_permit_events (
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
        CREATE INDEX IF NOT EXISTS idx_work_permit_events_permit ON work_permit_events(permit_id);",
    )
    .map_err(sql_err)?;
    Ok(())
}

fn quoted_columns(conn: &Connection) -> Result<String, PermitError> {
    let mut stmt = conn
        .prepare("PRAGMA table_info(work_permits)")
        .map_err(sql_err)?;
    let names = stmt
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(sql_err)?;
    let mut columns = Vec::new();
    for name in names {
        let name = name.map_err(sql_err)?;
        columns.push(format!("\"{}\"", name.replace('"', "\"\"")));
    }
    Ok(columns.join(", "))
}

fn table_name_ok(sql: &str) -> bool {
    let lower = sql.to_ascii_lowercase();
    let Some(start) = lower.find("create table") else {
        return false;
    };
    let rest = lower[start + "create table".len()..].trim_start();
    let rest = rest
        .strip_prefix("if not exists")
        .map(str::trim_start)
        .unwrap_or(rest);
    rest.starts_with("work_permits")
        || rest.starts_with("\"work_permits\"")
        || rest.starts_with("`work_permits`")
        || rest.starts_with("[work_permits]")
}

fn rename_create_table(sql: &str) -> Option<String> {
    let lower = sql.to_ascii_lowercase();
    let start = lower.find("create table")?;
    let after = start + "create table".len();
    let rest_lower = lower[after..].trim_start();
    let prefix_len = sql.len() - sql[after..].trim_start().len();
    let mut cursor = prefix_len;
    if rest_lower.starts_with("if not exists") {
        cursor = prefix_len + "if not exists".len();
        cursor += sql[cursor..].len() - sql[cursor..].trim_start().len();
    }
    let name_lower = lower[cursor..].trim_start();
    let name_at = sql.len() - sql[cursor..].trim_start().len();
    let name_len = if name_lower.starts_with("\"work_permits\"") {
        "\"work_permits\"".len()
    } else if name_lower.starts_with("`work_permits`") {
        "`work_permits`".len()
    } else if name_lower.starts_with("[work_permits]") {
        "[work_permits]".len()
    } else if name_lower.starts_with("work_permits") {
        "work_permits".len()
    } else {
        return None;
    };
    let mut replaced = String::new();
    replaced.push_str(&sql[..start]);
    replaced.push_str("CREATE TABLE work_permits_c2a");
    replaced.push_str(&sql[name_at + name_len..]);
    Some(replaced)
}

/// 返回 CHECK 子句的起止位置，以及括号里的状态列表。
fn status_check(sql: &str) -> Option<(usize, usize, String)> {
    let lower = sql.to_ascii_lowercase();
    let bytes = sql.as_bytes();
    let mut search = 0;
    while let Some(rel) = lower[search..].find("check") {
        let start = search + rel;
        let mut j = start + 5;
        j = skip_ws(bytes, j);
        if bytes.get(j) != Some(&b'(') {
            search = start + 5;
            continue;
        }
        j += 1;
        j = skip_ws(bytes, j);
        let rest = &lower[j..];
        let name_len = if rest.starts_with("\"status\"") {
            8
        } else if rest.starts_with("status") {
            6
        } else {
            search = start + 5;
            continue;
        };
        j += name_len;
        j = skip_ws(bytes, j);
        if !lower[j..].starts_with("in") {
            search = start + 5;
            continue;
        }
        j += 2;
        j = skip_ws(bytes, j);
        if bytes.get(j) != Some(&b'(') {
            search = start + 5;
            continue;
        }
        let list_start = j + 1;
        let list_rel = sql[list_start..].find(')')?;
        let list_end = list_start + list_rel;
        let mut k = list_end + 1;
        k = skip_ws(bytes, k);
        if bytes.get(k) != Some(&b')') {
            search = start + 5;
            continue;
        }
        return Some((start, k + 1, sql[list_start..list_end].to_string()));
    }
    None
}

fn skip_ws(bytes: &[u8], mut index: usize) -> usize {
    while index < bytes.len() && bytes[index].is_ascii_whitespace() {
        index += 1;
    }
    index
}

fn sql_err(error: rusqlite::Error) -> PermitError {
    PermitError::new(error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lifecycle_migration_upgrades_a_version_3_permit_table() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(MIGRATION_3).unwrap();
        conn.execute(
            "INSERT INTO work_types (id, name, category, description, risk_level, created_at, updated_at) VALUES ('wt-hot-work', '动火作业', 'standard', '说明', 4, 1, 1)",
            [],
        ).unwrap();
        conn.execute(
            "INSERT INTO work_permits (
                id, permit_number, work_type_id, work_type_name, status, work_location, work_start_time, work_end_time,
                work_content, applicant_name, application_time, company_id, created_at, updated_at
            ) VALUES ('p1', 'WZP-1', 'wt-hot-work', '动火作业', 'draft', '车间', 1, 2, '内容', '甲', 1, 'c', 1, 1)",
            [],
        ).unwrap();
        migrate_work_permit_lifecycle(&conn).unwrap();
        let sql: String = conn
            .query_row(
                "SELECT sql FROM sqlite_master WHERE name = 'work_permits'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(sql.contains("'executing'"), "{sql}");
        assert!(sql.contains("'suspended'"));
        assert!(sql.contains("'closed'"));
        let revision: i64 = conn
            .query_row(
                "SELECT revision FROM work_permits WHERE id = 'p1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(revision, 0);
        let version: Result<String, _> = conn.query_row(
            "SELECT value FROM settings WHERE key = 'schema_version'",
            [],
            |row| row.get(0),
        );
        assert!(version.is_err());
    }
}
