use crate::error::{ErrorCode, TrainingError};
use crate::jobs::TrainingCatalog;
use crate::jsutil::{js_trim, utf16_len};
use crate::types::{
    ArticleMatch, RegulationScopeEntry, RegulationScopeInput, RegulationScopePreview,
    RegulationScopeSnapshot, RemediationSourceRecord, RiskSourceRecord, TrainingJob,
    TrainingJobRow,
};
use rusqlite::{params, Connection, OptionalExtension};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

const SUPPORTED_SCHEMA_VERSION: i64 = 13;

pub struct TrainingDb {
    conn: Connection,
    company_dir: String,
}

impl TrainingDb {
    /// 打开企业库文件。只补齐已有的 `st_training_jobs` 表和迁移 12 的三列，不写入 `schema_version`。
    pub fn open(path: impl AsRef<Path>) -> Result<Self, TrainingError> {
        let path = path.as_ref();
        if path.as_os_str().is_empty() || path == Path::new(":memory:") {
            return Err(TrainingError::new(ErrorCode::DbNotReady, "数据库未就绪"));
        }
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent)
                    .map_err(|_| TrainingError::new(ErrorCode::DbNotReady, "数据库未就绪"))?;
            }
        }
        let conn = Connection::open(path)
            .map_err(|_| TrainingError::new(ErrorCode::DbNotReady, "数据库未就绪"))?;
        conn.pragma_update(None, "journal_mode", "WAL")
            .map_err(db_error)?;
        conn.pragma_update(None, "foreign_keys", "ON")
            .map_err(db_error)?;
        refuse_unsupported_schema(&conn)?;
        ensure_training_table(&conn)?;
        let company_dir = path
            .parent()
            .filter(|dir| !dir.as_os_str().is_empty())
            .unwrap_or_else(|| Path::new("."))
            .to_string_lossy()
            .into_owned();
        Ok(Self { conn, company_dir })
    }

    pub fn path_dir(&self) -> &str {
        &self.company_dir
    }

    pub fn schema_version(&self) -> Result<Option<String>, TrainingError> {
        if !table_exists(&self.conn, "settings")? {
            return Ok(None);
        }
        self.conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'schema_version'",
                [],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)
    }

    pub fn insert_job(&self, job: &TrainingJob) -> Result<(), TrainingError> {
        let row = job.to_row();
        self.conn.execute(
            "INSERT INTO st_training_jobs (
                id, created_at, updated_at, input, source_risk_item_id, source_snapshot,
                stage, status, error_message, stage1_output, stage2_output, stage3_output,
                stage4_output, stage5_outputs, user_edits, token_usage, outline_revision, chapter_checkpoints
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)",
            params![
                row.id, row.created_at, row.updated_at, row.input, row.source_risk_item_id, row.source_snapshot,
                row.stage, row.status, row.error_message, row.stage1_output, row.stage2_output, row.stage3_output,
                row.stage4_output, row.stage5_outputs, row.user_edits, row.token_usage, row.outline_revision, row.chapter_checkpoints,
            ],
        ).map_err(db_error)?;
        Ok(())
    }

    pub fn update_job(&self, job: &TrainingJob) -> Result<(), TrainingError> {
        let row = job.to_row();
        let changed = self.conn.execute(
            "UPDATE st_training_jobs SET
                updated_at = ?2, input = ?4, source_risk_item_id = ?5, source_snapshot = ?6,
                stage = ?7, status = ?8, error_message = ?9, stage1_output = ?10, stage2_output = ?11,
                stage3_output = ?12, stage4_output = ?13, stage5_outputs = ?14, user_edits = ?15,
                token_usage = ?16, outline_revision = ?17, chapter_checkpoints = ?18
             WHERE id = ?1",
            params![
                row.id, row.updated_at, row.created_at, row.input, row.source_risk_item_id, row.source_snapshot,
                row.stage, row.status, row.error_message, row.stage1_output, row.stage2_output, row.stage3_output,
                row.stage4_output, row.stage5_outputs, row.user_edits, row.token_usage, row.outline_revision, row.chapter_checkpoints,
            ],
        ).map_err(db_error)?;
        if changed == 0 {
            return Err(TrainingError::new(
                ErrorCode::FileNotFound,
                "培训任务不存在",
            ));
        }
        Ok(())
    }

    pub fn job(&self, id: &str) -> Result<Option<TrainingJob>, TrainingError> {
        self.conn.query_row(
            "SELECT id, created_at, updated_at, input, source_risk_item_id, source_snapshot,
                    stage, status, error_message, stage1_output, stage2_output, stage3_output,
                    stage4_output, stage5_outputs, user_edits, token_usage, outline_revision, chapter_checkpoints
             FROM st_training_jobs WHERE id = ?1",
            params![id],
            map_job,
        ).optional().map_err(db_error)?.transpose()
    }

    pub fn jobs(&self) -> Result<Vec<TrainingJob>, TrainingError> {
        let mut statement = self.conn.prepare(
            "SELECT id, created_at, updated_at, input, source_risk_item_id, source_snapshot,
                    stage, status, error_message, stage1_output, stage2_output, stage3_output,
                    stage4_output, stage5_outputs, user_edits, token_usage, outline_revision, chapter_checkpoints
             FROM st_training_jobs ORDER BY created_at DESC",
        ).map_err(db_error)?;
        let rows = statement.query_map([], map_job).map_err(db_error)?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?
            .into_iter()
            .collect::<Result<Vec<_>, _>>()
    }

    pub fn delete_job(&self, id: &str) -> Result<(), TrainingError> {
        self.conn
            .execute("DELETE FROM st_training_jobs WHERE id = ?1", params![id])
            .map_err(db_error)?;
        Ok(())
    }

    pub fn recover_running(&self, now: u64) -> Result<(), TrainingError> {
        self.conn
            .execute("UPDATE st_training_jobs SET status = 'paused', updated_at = ?1 WHERE status = 'running'", params![now as i64])
            .map_err(db_error)?;
        Ok(())
    }

    pub fn preview_regulation_scope(
        &self,
        as_of: &str,
    ) -> Result<RegulationScopePreview, TrainingError> {
        if !is_scope_date(as_of) {
            return Err(TrainingError::invalid("基准日应为有效的 YYYY-MM-DD"));
        }
        let current_day = today();
        let rows = scope_rows(&self.conn)?;
        let mut entries = rows
            .iter()
            .map(|row| classify(row, as_of, &current_day))
            .collect::<Vec<_>>();
        let mut possible = HashMap::<String, usize>::new();
        for entry in &entries {
            if let Some(series) = entry.series_id.as_ref().filter(|id| !id.is_empty()) {
                if entry.disposition != "excluded" {
                    *possible.entry(series.clone()).or_insert(0) += 1;
                }
            }
        }
        for entry in &mut entries {
            if entry.disposition == "recommended" {
                if let Some(series) = entry.series_id.as_ref() {
                    if possible.get(series).copied().unwrap_or(0) > 1 {
                        entry.disposition = "needs_confirmation".into();
                        entry.explanation =
                            "同一系列存在适用区间重叠或日期不明的版本，需要确认".into();
                    }
                }
            }
        }
        let revision = scope_revision(as_of, &self.company_dir, &current_day, &rows);
        Ok(RegulationScopePreview {
            as_of: as_of.to_string(),
            revision,
            entries,
        })
    }
}

impl TrainingCatalog for TrainingDb {
    fn read_risk(
        &self,
        company_id: &str,
        id: i64,
    ) -> Result<Option<RiskSourceRecord>, TrainingError> {
        if !table_exists(&self.conn, "dp_risk_items")?
            || !table_exists(&self.conn, "dp_activities")?
        {
            return Err(TrainingError::new(ErrorCode::DbNotReady, "数据库未就绪"));
        }
        self.conn
            .query_row(
                "SELECT r.hazard_source AS title, a.name AS activity, r.accident_type AS accident
             FROM dp_risk_items r
             JOIN dp_activities a ON a.id = r.activity_id AND a.company_id = r.company_id
             WHERE r.id = ?1 AND r.company_id = ?2 AND a.status = 'confirmed'",
                params![id, company_id],
                |row| {
                    Ok(RiskSourceRecord {
                        title: row.get(0)?,
                        activity: row.get(1)?,
                        accident: row.get(2)?,
                    })
                },
            )
            .optional()
            .map_err(db_error)
    }

    fn read_remediation(
        &self,
        company_id: &str,
        id: &str,
    ) -> Result<Option<RemediationSourceRecord>, TrainingError> {
        if !table_exists(&self.conn, "remediation_orders")? {
            return Err(TrainingError::new(ErrorCode::DbNotReady, "数据库未就绪"));
        }
        let payload: Option<String> = self
            .conn
            .query_row(
                "SELECT payload FROM remediation_orders WHERE id = ?1 AND company_id = ?2",
                params![id, company_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)?;
        let Some(payload) = payload else {
            return Ok(None);
        };
        let value: serde_json::Value = serde_json::from_str(&payload)
            .map_err(|_| TrainingError::invalid("培训来源必须是当前企业已保存的整改工单"))?;
        Ok(Some(RemediationSourceRecord {
            title: value
                .get("title")
                .and_then(|item| item.as_str())
                .unwrap_or("")
                .to_string(),
            description: value
                .get("description")
                .and_then(|item| item.as_str())
                .unwrap_or("")
                .to_string(),
        }))
    }

    fn search_articles(
        &self,
        keyword: &str,
        limit: usize,
        regulation_file_ids: Option<&[String]>,
    ) -> Result<Vec<ArticleMatch>, TrainingError> {
        if !table_exists(&self.conn, "articles")? || !table_exists(&self.conn, "regulation_files")?
        {
            return Err(TrainingError::new(ErrorCode::DbNotReady, "数据库未就绪"));
        }
        let pattern = format!("%{}%", escape_like(keyword));
        let limit = limit.clamp(1, 200) as i64;
        let mut sql = String::from(
            "SELECT a.id, a.regulation_file_id, r.regulation_name, a.article_number, a.content
             FROM articles a
             JOIN regulation_files r ON a.regulation_file_id = r.id
             WHERE (r.regulation_name LIKE ?1 ESCAPE '\\'
                OR a.article_number LIKE ?1 ESCAPE '\\'
                OR COALESCE(a.title, '') LIKE ?1 ESCAPE '\\'
                OR a.content LIKE ?1 ESCAPE '\\')",
        );
        let mut values: Vec<Box<dyn rusqlite::types::ToSql>> = vec![Box::new(pattern)];
        if let Some(ids) = regulation_file_ids {
            sql.push_str(" AND a.regulation_file_id IN (SELECT value FROM json_each(?2))");
            values.push(Box::new(
                serde_json::to_string(ids).unwrap_or_else(|_| "[]".into()),
            ));
        }
        sql.push_str(" ORDER BY a.rowid LIMIT ?");
        let limit_index = values.len() + 1;
        values.push(Box::new(limit));
        let _ = limit_index;
        let mut statement = self.conn.prepare(&sql).map_err(db_error)?;
        let params = rusqlite::params_from_iter(values.iter());
        let rows = statement
            .query_map(params, |row| {
                Ok(ArticleMatch {
                    article_id: row.get(0)?,
                    regulation_file_id: row.get(1)?,
                    regulation_name: row.get(2)?,
                    article_number: row.get(3)?,
                    content: row.get(4)?,
                })
            })
            .map_err(db_error)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(db_error)
    }

    fn resolve_regulation_scope(
        &self,
        input: &RegulationScopeInput,
    ) -> Result<RegulationScopeSnapshot, TrainingError> {
        validate_scope_input(input)?;
        let preview = self.preview_regulation_scope(&input.as_of)?;
        if input.revision != preview.revision {
            return Err(TrainingError::invalid(
                "法规目录或日期已变化，请重新确认范围",
            ));
        }
        if input.file_ids.len()
            != input
                .file_ids
                .iter()
                .collect::<std::collections::HashSet<_>>()
                .len()
        {
            return Err(TrainingError::invalid("法规范围包含重复文件"));
        }
        let by_id: HashMap<_, _> = preview
            .entries
            .iter()
            .map(|entry| (entry.file_id.as_str(), entry))
            .collect();
        let mut files = Vec::new();
        for id in &input.file_ids {
            let file = by_id
                .get(id.as_str())
                .ok_or_else(|| TrainingError::invalid("所选法规已不存在"))?;
            files.push((*file).clone());
        }
        let series: Vec<&str> = files
            .iter()
            .filter_map(|file| file.series_id.as_deref().filter(|id| !id.is_empty()))
            .collect();
        let unique_series = series
            .iter()
            .collect::<std::collections::HashSet<_>>()
            .len();
        let needs_reason = files.iter().any(|file| file.disposition != "recommended")
            || unique_series != series.len();
        let reason = input
            .reason
            .as_deref()
            .map(js_trim)
            .filter(|text| !text.is_empty())
            .map(str::to_string);
        if needs_reason && reason.is_none() {
            return Err(TrainingError::new(
                ErrorCode::ConfirmationRequired,
                "选择非推荐法规或同系列多个版本时，请填写选用依据",
            ));
        }
        Ok(RegulationScopeSnapshot {
            as_of: input.as_of.clone(),
            files,
            reason,
        })
    }
}

fn map_job(row: &rusqlite::Row<'_>) -> Result<Result<TrainingJob, TrainingError>, rusqlite::Error> {
    let stored = TrainingJobRow {
        id: row.get(0)?,
        created_at: row.get(1)?,
        updated_at: row.get(2)?,
        input: row.get(3)?,
        source_risk_item_id: row.get(4)?,
        source_snapshot: row.get(5)?,
        stage: row.get(6)?,
        status: row.get(7)?,
        error_message: row.get(8)?,
        stage1_output: row.get(9)?,
        stage2_output: row.get(10)?,
        stage3_output: row.get(11)?,
        stage4_output: row.get(12)?,
        stage5_outputs: row.get(13)?,
        user_edits: row.get(14)?,
        token_usage: row.get(15)?,
        outline_revision: row.get(16)?,
        chapter_checkpoints: row.get(17)?,
    };
    Ok(TrainingJob::from_row(&stored))
}

fn refuse_unsupported_schema(conn: &Connection) -> Result<(), TrainingError> {
    if !table_exists(conn, "settings")? {
        return Ok(());
    }
    let raw: Option<String> = conn
        .query_row(
            "SELECT value FROM settings WHERE key = 'schema_version'",
            [],
            |row| row.get(0),
        )
        .optional()
        .map_err(db_error)?;
    let Some(raw) = raw.filter(|value| !value.is_empty()) else {
        return Ok(());
    };
    let version = raw.parse::<i64>().ok().filter(|value| *value >= 0);
    let Some(version) = version else {
        return Err(TrainingError::invalid(format!(
            "数据库 schema_version 无效: {raw}"
        )));
    };
    if version > SUPPORTED_SCHEMA_VERSION {
        return Err(TrainingError::invalid(format!(
            "数据库 schema_version={version} 高于当前支持版本 {SUPPORTED_SCHEMA_VERSION}，拒绝降级"
        )));
    }
    let has_core = table_exists(conn, "regulation_files")? || table_exists(conn, "articles")?;
    if version != 0 && !has_core {
        return Err(TrainingError::invalid(format!(
            "数据库 schema_version={version} 但缺少核心表，拒绝继续迁移"
        )));
    }
    Ok(())
}

fn ensure_training_table(conn: &Connection) -> Result<(), TrainingError> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS st_training_jobs (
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
        CREATE INDEX IF NOT EXISTS idx_st_jobs_source ON st_training_jobs(source_risk_item_id) WHERE source_risk_item_id IS NOT NULL;",
    ).map_err(db_error)?;
    ensure_column(conn, "source_snapshot", "TEXT")?;
    ensure_column(conn, "outline_revision", "INTEGER NOT NULL DEFAULT 0")?;
    ensure_column(conn, "chapter_checkpoints", "TEXT")?;
    Ok(())
}

fn ensure_column(conn: &Connection, name: &str, definition: &str) -> Result<(), TrainingError> {
    let present: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM pragma_table_info('st_training_jobs') WHERE name = ?1",
            params![name],
            |row| row.get(0),
        )
        .map_err(db_error)?;
    if present == 0 {
        conn.execute(
            &format!("ALTER TABLE st_training_jobs ADD COLUMN {name} {definition}"),
            [],
        )
        .map_err(db_error)?;
    }
    Ok(())
}

fn table_exists(conn: &Connection, name: &str) -> Result<bool, TrainingError> {
    conn.query_row(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1",
        params![name],
        |_| Ok(()),
    )
    .optional()
    .map_err(db_error)
    .map(|row| row.is_some())
}

fn db_error(error: rusqlite::Error) -> TrainingError {
    let message = error.to_string();
    if message.contains("no such table") {
        TrainingError::new(ErrorCode::DbNotReady, "数据库未就绪")
    } else {
        TrainingError::new(ErrorCode::DbNotReady, "数据库未就绪")
    }
}

fn escape_like(value: &str) -> String {
    value
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_")
}

#[derive(Clone)]
struct ScopeRow {
    file_id: String,
    title: String,
    publish_date: Option<String>,
    effective_date: Option<String>,
    series_id: Option<String>,
    label: Option<String>,
    legal_status: Option<String>,
    expires_on: Option<String>,
    jurisdiction: Option<String>,
    document_number: Option<String>,
}

fn scope_rows(conn: &Connection) -> Result<Vec<ScopeRow>, TrainingError> {
    if !table_exists(conn, "regulation_files")? {
        return Ok(Vec::new());
    }
    let with_members = table_exists(conn, "regulation_version_members")?;
    let sql = if with_members {
        "SELECT file.id, file.regulation_name, file.publish_date, file.effective_date,
                member.series_id, member.label, member.legal_status, member.expires_on,
                member.jurisdiction, member.document_number
         FROM regulation_files file
         LEFT JOIN regulation_version_members member ON member.file_id = file.id
         ORDER BY file.id"
    } else {
        "SELECT id, regulation_name, publish_date, effective_date,
                NULL, NULL, NULL, NULL, NULL, NULL
         FROM regulation_files ORDER BY id"
    };
    let mut statement = conn.prepare(sql).map_err(db_error)?;
    let rows = statement
        .query_map([], |row| {
            Ok(ScopeRow {
                file_id: row.get(0)?,
                title: row.get(1)?,
                publish_date: row.get(2)?,
                effective_date: row.get(3)?,
                series_id: row.get(4)?,
                label: row.get(5)?,
                legal_status: row.get(6)?,
                expires_on: row.get(7)?,
                jurisdiction: row.get(8)?,
                document_number: row.get(9)?,
            })
        })
        .map_err(db_error)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(db_error)
}

fn scope_revision(as_of: &str, company: &str, current_day: &str, rows: &[ScopeRow]) -> String {
    let mut payload = serde_json::Map::new();
    payload.insert("asOf".into(), serde_json::Value::String(as_of.into()));
    payload.insert("company".into(), serde_json::Value::String(company.into()));
    payload.insert(
        "currentDay".into(),
        serde_json::Value::String(current_day.into()),
    );
    let json_rows = rows.iter().map(scope_row_json).collect::<Vec<_>>();
    payload.insert("rows".into(), serde_json::Value::Array(json_rows));
    let encoded = serde_json::Value::Object(payload).to_string();
    format!("{:x}", Sha256::digest(encoded.as_bytes()))
}

fn scope_row_json(row: &ScopeRow) -> serde_json::Value {
    let mut object = serde_json::Map::new();
    object.insert(
        "fileId".into(),
        serde_json::Value::String(row.file_id.clone()),
    );
    object.insert("title".into(), serde_json::Value::String(row.title.clone()));
    insert_some(&mut object, "publishDate", &row.publish_date);
    insert_some(&mut object, "effectiveDate", &row.effective_date);
    insert_some(&mut object, "seriesId", &row.series_id);
    insert_some(&mut object, "label", &row.label);
    insert_some(&mut object, "legalStatus", &row.legal_status);
    insert_some(&mut object, "expiresOn", &row.expires_on);
    insert_some(&mut object, "jurisdiction", &row.jurisdiction);
    insert_some(&mut object, "documentNumber", &row.document_number);
    serde_json::Value::Object(object)
}

fn insert_some(
    object: &mut serde_json::Map<String, serde_json::Value>,
    key: &str,
    value: &Option<String>,
) {
    if let Some(value) = value {
        object.insert(key.into(), serde_json::Value::String(value.clone()));
    }
}

fn classify(row: &ScopeRow, as_of: &str, current_day: &str) -> RegulationScopeEntry {
    let effective = normalize_date(row.effective_date.as_deref());
    let expires = normalize_date(row.expires_on.as_deref());
    let published = normalize_date(row.publish_date.as_deref());
    let mut entry = RegulationScopeEntry {
        file_id: row.file_id.clone(),
        title: row.title.clone(),
        label: row.label.clone(),
        series_id: row.series_id.clone(),
        effective_date: effective.clone(),
        expires_on: expires.clone(),
        publish_date: published.clone(),
        document_number: row.document_number.clone(),
        jurisdiction: row.jurisdiction.clone(),
        legal_status: row.legal_status.clone(),
        disposition: String::new(),
        explanation: String::new(),
    };
    let finish = |entry: &mut RegulationScopeEntry, disposition: &str, explanation: &str| {
        entry.disposition = disposition.into();
        entry.explanation = explanation.into();
    };
    let invalid_date = [
        effective.as_deref(),
        expires.as_deref(),
        published.as_deref(),
    ]
    .into_iter()
    .flatten()
    .any(|value| !is_scope_date(value));
    let contradictory = effective
        .as_ref()
        .zip(expires.as_ref())
        .is_some_and(|(start, end)| start >= end)
        || published
            .as_ref()
            .zip(effective.as_ref())
            .is_some_and(|(published, start)| published > start)
        || published
            .as_ref()
            .zip(expires.as_ref())
            .is_some_and(|(published, end)| published >= end);
    if invalid_date || contradictory {
        finish(
            &mut entry,
            "needs_confirmation",
            "日期记录无效或相互矛盾，请核实适用时间",
        );
        return entry;
    }
    let status = row.legal_status.as_deref();
    let status_conflict = matches!(status, Some("in_force"))
        && (effective
            .as_ref()
            .is_some_and(|start| start.as_str() > current_day)
            || expires
                .as_ref()
                .is_some_and(|end| end.as_str() <= current_day))
        || matches!(status, Some("superseded") | Some("repealed"))
            && expires
                .as_ref()
                .is_some_and(|end| end.as_str() > current_day)
        || matches!(status, Some("not_yet_effective"))
            && effective
                .as_ref()
                .is_some_and(|start| start.as_str() <= current_day);
    if status_conflict {
        finish(
            &mut entry,
            "needs_confirmation",
            "当前法律效力与登记日期不一致，请核实适用时间",
        );
        return entry;
    }
    if published.as_ref().is_some_and(|date| as_of < date.as_str()) {
        finish(&mut entry, "excluded", "基准日早于发布日期");
        return entry;
    }
    if effective.as_ref().is_some_and(|date| as_of < date.as_str()) {
        finish(&mut entry, "excluded", "基准日尚未生效");
        return entry;
    }
    if expires.as_ref().is_some_and(|date| as_of >= date.as_str()) {
        finish(&mut entry, "excluded", "基准日已到达失效日期");
        return entry;
    }
    if effective.is_none() {
        finish(
            &mut entry,
            "needs_confirmation",
            "未登记生效日期，无法确认适用起点",
        );
        return entry;
    }
    if row.series_id.is_some() && matches!(status, None | Some("unknown")) {
        finish(
            &mut entry,
            "needs_confirmation",
            "关联版本未注明法律效力，需要确认",
        );
        return entry;
    }
    if matches!(status, Some("superseded") | Some("repealed")) && expires.is_none() {
        if as_of >= current_day {
            finish(&mut entry, "excluded", "当前已被替代或废止，未登记失效日期");
        } else {
            finish(
                &mut entry,
                "needs_confirmation",
                "未登记失效日期，历史适用区间需要确认",
            );
        }
        return entry;
    }
    finish(
        &mut entry,
        "recommended",
        "登记日期支持基准日适用；地区适用性仍以实际业务为准",
    );
    entry
}

fn normalize_date(value: Option<&str>) -> Option<String> {
    let text = value.map(js_trim).filter(|text| !text.is_empty())?;
    let canonical = if let Some(parts) = split_date(text, '-') {
        format_date(parts)
    } else if let Some(parts) = split_date(text, '/') {
        format_date(parts)
    } else if let Some(inner) = text
        .strip_suffix('日')
        .and_then(|value| value.strip_prefix(""))
    {
        let _ = inner;
        None
    } else {
        None
    };
    // 中文日期单独处理，避免上面的占位分支。
    if let Some(chinese) = chinese_date(text) {
        return Some(if is_scope_date(&chinese) {
            chinese
        } else {
            text.to_string()
        });
    }
    match canonical {
        Some(date) if is_scope_date(&date) => Some(date),
        Some(_) => Some(text.to_string()),
        None => Some(text.to_string()),
    }
}

fn chinese_date(text: &str) -> Option<String> {
    let (year, rest) = text.split_once('年')?;
    let (month, day) = rest.split_once('月')?;
    let day = day.strip_suffix('日')?;
    format_date((year, month, day))
}

fn split_date(text: &str, separator: char) -> Option<(&str, &str, &str)> {
    let mut parts = text.split(separator);
    Some((parts.next()?, parts.next()?, parts.next()?)).filter(|_| parts.next().is_none())
}

fn format_date(parts: (&str, &str, &str)) -> Option<String> {
    let year: u32 = parts.0.parse().ok()?;
    let month: u32 = parts.1.parse().ok()?;
    let day: u32 = parts.2.parse().ok()?;
    if parts.0.len() != 4 {
        return None;
    }
    Some(format!("{year:04}-{month:02}-{day:02}"))
}

fn is_scope_date(value: &str) -> bool {
    if value.len() != 10
        || !value.as_bytes().iter().enumerate().all(|(index, byte)| {
            if index == 4 || index == 7 {
                *byte == b'-'
            } else {
                byte.is_ascii_digit()
            }
        })
    {
        return false;
    }
    let year: i32 = value[0..4].parse().unwrap_or(0);
    let month: u32 = value[5..7].parse().unwrap_or(0);
    let day: u32 = value[8..10].parse().unwrap_or(0);
    year > 0 && (1..=12).contains(&month) && day >= 1 && day <= days_in_month(year, month)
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

fn today() -> String {
    let seconds = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0);
    let days = seconds / 86_400;
    civil_from_days(days as i64)
}

fn civil_from_days(days: i64) -> String {
    // Howard Hinnant 的公历算法，按 UTC 日历日，和本机 UTC 上的 Date 一致。
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let year = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if month <= 2 { year + 1 } else { year };
    format!("{year:04}-{month:02}-{day:02}")
}

fn validate_scope_input(input: &RegulationScopeInput) -> Result<(), TrainingError> {
    if !is_scope_date(&input.as_of)
        || input.revision.trim().is_empty()
        || input.file_ids.iter().any(|id| id.trim().is_empty())
    {
        return Err(TrainingError::invalid("法规范围参数无效"));
    }
    if let Some(reason) = &input.reason {
        if utf16_len(js_trim(reason)) > 1000 {
            return Err(TrainingError::invalid("法规范围参数无效"));
        }
    }
    Ok(())
}
