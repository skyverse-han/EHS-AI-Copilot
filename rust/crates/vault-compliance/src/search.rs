use rusqlite::{Connection, OptionalExtension};

use crate::articles::{article_from_columns, columns_from_row};
use crate::db::{with_write_tx, SqlVal};
use crate::error::{ComplianceError, Result};
use crate::types::{ArticleColumns, RegulationArticle};

#[derive(Debug, Clone, Default, PartialEq)]
pub struct SearchArticlesOptions {
    pub page: Option<i64>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
    pub regulation_file_id: Option<String>,
    pub regulation_file_ids: Option<Vec<String>>,
    pub assessed_only: Option<bool>,
    pub gravity_snippet: Option<i64>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct SearchArticleResult {
    pub article: RegulationArticle,
    pub regulation_name: String,
    pub regulation_file_id: String,
    pub article_number: String,
    pub title: Option<String>,
    pub content: String,
    pub score: Option<f64>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct SearchArticlesPage {
    pub items: Vec<SearchArticleResult>,
    pub total: i64,
    pub page: i64,
    pub limit: i64,
    pub offset: i64,
    pub has_more: bool,
}

const GRAVITY_SNIPPET_LENGTH: usize = 120;
const ASSESSED_FILTER: &str = " AND (CASE
  WHEN a.assessment_status IN ('unassessed', 'compliant', 'non_compliant', 'not_applicable')
    THEN a.assessment_status IN ('compliant', 'non_compliant')
  WHEN a.judgment_method = 'not_applicable' THEN 0
  ELSE COALESCE(a.is_compliant IN (0, 1), 0)
END)";

/// 与 `searchArticlesOptionsSchema` 一样：strict，`gravitySnippet` 只能是数字 120。
pub fn parse_search_articles_options(value: &serde_json::Value) -> Result<SearchArticlesOptions> {
    let object = value
        .as_object()
        .ok_or_else(|| ComplianceError::new("INVALID_PARAMS"))?;
    let mut options = SearchArticlesOptions::default();
    for (key, item) in object {
        match key.as_str() {
            "page" => options.page = Some(json_int(item, 1, i64::MAX)?),
            "limit" => options.limit = Some(json_int(item, 1, 200)?),
            "offset" => options.offset = Some(json_int(item, 0, i64::MAX)?),
            "regulationFileId" => {
                let text = item
                    .as_str()
                    .filter(|text| !text.is_empty())
                    .ok_or_else(|| ComplianceError::new("INVALID_PARAMS"))?;
                options.regulation_file_id = Some(text.to_string());
            }
            "assessedOnly" => {
                options.assessed_only = Some(
                    item.as_bool()
                        .ok_or_else(|| ComplianceError::new("INVALID_PARAMS"))?,
                );
            }
            "gravitySnippet" => {
                let number = json_int(item, 120, 120)?;
                if number != 120 {
                    return Err(ComplianceError::new("INVALID_PARAMS"));
                }
                options.gravity_snippet = Some(120);
            }
            _ => return Err(ComplianceError::new("INVALID_PARAMS")),
        }
    }
    Ok(options)
}

fn json_int(value: &serde_json::Value, min: i64, max: i64) -> Result<i64> {
    let number = value
        .as_i64()
        .ok_or_else(|| ComplianceError::new("INVALID_PARAMS"))?;
    if !(min..=max).contains(&number) {
        return Err(ComplianceError::new("INVALID_PARAMS"));
    }
    Ok(number)
}

fn has_table(conn: &Connection, name: &str) -> Result<bool> {
    let found: Option<i64> = conn
        .query_row(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?",
            [name],
            |row| row.get(0),
        )
        .optional()?;
    Ok(found.is_some())
}

fn trigger_count(conn: &Connection) -> Result<i64> {
    conn.query_row(
        "SELECT count(*) AS n FROM sqlite_master WHERE type='trigger' AND name IN (
            'c1_articles_search_insert','c1_articles_search_delete',
            'c1_articles_search_update','c1_regulation_search_update')",
        [],
        |row| row.get(0),
    )
    .map_err(Into::into)
}

fn fts_has_regulation_name(conn: &Connection) -> Result<bool> {
    let mut stmt = conn.prepare("PRAGMA table_info(articles_fts)")?;
    let names = stmt.query_map([], |row| row.get::<_, String>(1))?;
    for name in names {
        if name? == "regulation_name" {
            return Ok(true);
        }
    }
    Ok(false)
}

/// 每次都核对 sqlite_master。外层事务回滚不会回滚进程内缓存，所以不能只信缓存。
fn ensure_fts_table(conn: &Connection) -> Result<bool> {
    let ready = (|| -> Result<bool> {
        if has_table(conn, "articles_fts")?
            && trigger_count(conn)? == 4
            && fts_has_regulation_name(conn)?
        {
            return Ok(true);
        }
        if has_table(conn, "articles_fts")? && !fts_has_regulation_name(conn)? {
            conn.execute_batch("DROP TABLE articles_fts")?;
        }
        conn.execute_batch(
            "CREATE VIRTUAL TABLE IF NOT EXISTS articles_fts USING fts5(
                article_id UNINDEXED,
                regulation_name,
                article_number,
                title,
                content
            )",
        )?;
        with_write_tx(conn, |conn| {
            conn.execute_batch(
                "
                CREATE TRIGGER IF NOT EXISTS c1_articles_search_insert AFTER INSERT ON articles BEGIN
                  INSERT INTO articles_fts(article_id,regulation_name,article_number,title,content)
                  SELECT new.id,r.regulation_name,new.article_number,COALESCE(new.title,''),new.content FROM regulation_files r WHERE r.id=new.regulation_file_id;
                END;
                CREATE TRIGGER IF NOT EXISTS c1_articles_search_delete AFTER DELETE ON articles BEGIN
                  DELETE FROM articles_fts WHERE article_id=old.id;
                END;
                CREATE TRIGGER IF NOT EXISTS c1_articles_search_update AFTER UPDATE OF id,regulation_file_id,article_number,title,content ON articles BEGIN
                  DELETE FROM articles_fts WHERE article_id=old.id;
                  INSERT INTO articles_fts(article_id,regulation_name,article_number,title,content)
                  SELECT new.id,r.regulation_name,new.article_number,COALESCE(new.title,''),new.content FROM regulation_files r WHERE r.id=new.regulation_file_id;
                END;
                CREATE TRIGGER IF NOT EXISTS c1_regulation_search_update AFTER UPDATE OF regulation_name ON regulation_files BEGIN
                  UPDATE articles_fts SET regulation_name=new.regulation_name WHERE article_id IN (SELECT id FROM articles WHERE regulation_file_id=new.id);
                END;
                DELETE FROM articles_fts;
                INSERT INTO articles_fts(article_id,regulation_name,article_number,title,content)
                SELECT a.id,r.regulation_name,a.article_number,COALESCE(a.title,''),a.content FROM articles a JOIN regulation_files r ON r.id=a.regulation_file_id;
                ",
            )?;
            Ok(())
        })?;
        Ok(true)
    })();
    match ready {
        Ok(value) => Ok(value),
        Err(_) => Ok(false),
    }
}

fn sync_fts_rows(conn: &Connection, regulation_file_id: Option<&str>) -> Result<()> {
    if !ensure_fts_table(conn)? {
        return Ok(());
    }
    if regulation_file_id.is_none() {
        conn.execute_batch("DELETE FROM articles_fts")?;
    }
    let (sql, params): (&str, Vec<SqlVal>) = if let Some(file_id) = regulation_file_id {
        (
            "SELECT a.id, r.regulation_name, a.article_number, a.title, a.content
             FROM articles a JOIN regulation_files r ON a.regulation_file_id = r.id
             WHERE a.regulation_file_id = ?",
            vec![SqlVal::Text(file_id.to_string())],
        )
    } else {
        (
            "SELECT a.id, r.regulation_name, a.article_number, a.title, a.content
             FROM articles a JOIN regulation_files r ON a.regulation_file_id = r.id",
            Vec::new(),
        )
    };
    let mut stmt = conn.prepare(sql)?;
    let rows: Vec<(String, String, String, String, String)> = stmt
        .query_map(rusqlite::params_from_iter(params.iter()), |row| {
            Ok((
                row.get(0)?,
                row.get::<_, Option<String>>(1)?.unwrap_or_default(),
                row.get::<_, Option<String>>(2)?.unwrap_or_default(),
                row.get::<_, Option<String>>(3)?.unwrap_or_default(),
                row.get::<_, Option<String>>(4)?.unwrap_or_default(),
            ))
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    with_write_tx(conn, |conn| {
        for (id, regulation_name, article_number, title, content) in &rows {
            conn.execute("DELETE FROM articles_fts WHERE article_id = ?", [id])?;
            conn.execute(
                "INSERT INTO articles_fts (article_id, regulation_name, article_number, title, content)
                 VALUES (?, ?, ?, ?, ?)",
                [id, regulation_name, article_number, title, content],
            )?;
        }
        Ok(())
    })
}

pub fn refresh_article_search_index(conn: &Connection, article_id: &str) -> Result<()> {
    if !ensure_fts_table(conn)? {
        return Ok(());
    }
    let row: Option<(String, String, String, String, String)> = conn
        .query_row(
            "SELECT a.id, r.regulation_name, a.article_number, a.title, a.content
             FROM articles a JOIN regulation_files r ON a.regulation_file_id = r.id
             WHERE a.id = ?",
            [article_id],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get::<_, Option<String>>(1)?.unwrap_or_default(),
                    row.get::<_, Option<String>>(2)?.unwrap_or_default(),
                    row.get::<_, Option<String>>(3)?.unwrap_or_default(),
                    row.get::<_, Option<String>>(4)?.unwrap_or_default(),
                ))
            },
        )
        .optional()?;
    conn.execute(
        "DELETE FROM articles_fts WHERE article_id = ?",
        [article_id],
    )?;
    if let Some((id, regulation_name, article_number, title, content)) = row {
        conn.execute(
            "INSERT INTO articles_fts (article_id, regulation_name, article_number, title, content)
             VALUES (?, ?, ?, ?, ?)",
            [id, regulation_name, article_number, title, content],
        )?;
    }
    Ok(())
}

pub fn refresh_search_index_for_regulation(conn: &Connection, regulation_file_id: &str) -> Result<()> {
    sync_fts_rows(conn, Some(regulation_file_id))
}

pub fn remove_articles_from_search_index(conn: &Connection, regulation_file_id: &str) -> Result<()> {
    if !ensure_fts_table(conn)? {
        return Ok(());
    }
    let mut stmt = conn.prepare("SELECT id FROM articles WHERE regulation_file_id = ?")?;
    let ids: Vec<String> = stmt
        .query_map([regulation_file_id], |row| row.get(0))?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    with_write_tx(conn, |conn| {
        for id in &ids {
            conn.execute("DELETE FROM articles_fts WHERE article_id = ?", [id])?;
        }
        Ok(())
    })
}

pub fn rebuild_article_search_index(conn: &Connection) -> Result<()> {
    if !ensure_fts_table(conn)? {
        return Ok(());
    }
    conn.execute_batch("DELETE FROM articles_fts")?;
    sync_fts_rows(conn, None)
}

fn escape_like(value: &str) -> String {
    let mut out = String::new();
    for ch in value.chars() {
        if ch == '\\' || ch == '%' || ch == '_' {
            out.push('\\');
        }
        out.push(ch);
    }
    out
}

fn tokenize_fts(value: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut current = String::new();
    for ch in value.chars() {
        if ch.is_ascii_alphanumeric() || ch == '_' {
            current.push(ch);
        } else if !current.is_empty() {
            push_token(&mut tokens, &current);
            current.clear();
        }
    }
    if !current.is_empty() {
        push_token(&mut tokens, &current);
    }
    tokens
}

fn push_token(tokens: &mut Vec<String>, token: &str) {
    let cleaned = token.replace('"', "");
    if !cleaned.is_empty() {
        tokens.push(cleaned);
    }
}

fn has_cjk_or_punctuation(value: &str) -> bool {
    value
        .chars()
        .any(|ch| !(ch.is_ascii_alphanumeric() || ch == '_' || ch.is_whitespace()))
}

struct Scope {
    sql: String,
    params: Vec<SqlVal>,
}

fn search_scope(options: &SearchArticlesOptions) -> Scope {
    let mut sql = String::new();
    let mut params = Vec::new();
    if let Some(file_id) = options
        .regulation_file_id
        .as_deref()
        .filter(|value| !value.is_empty())
    {
        sql.push_str(" AND a.regulation_file_id = ?");
        params.push(SqlVal::Text(file_id.to_string()));
    }
    if let Some(ids) = &options.regulation_file_ids {
        sql.push_str(" AND a.regulation_file_id IN (SELECT value FROM json_each(?))");
        params.push(SqlVal::Text(serde_json::Value::Array(
            ids.iter().cloned().map(serde_json::Value::String).collect(),
        )
        .to_string()));
    }
    if options.assessed_only.unwrap_or(false) {
        sql.push_str(ASSESSED_FILTER);
    }
    Scope { sql, params }
}

fn query_rows(conn: &Connection, sql: &str, params: &[SqlVal]) -> Result<Vec<ArticleColumns>> {
    let mut stmt = conn.prepare(sql)?;
    let rows = stmt.query_map(rusqlite::params_from_iter(params.iter()), columns_from_row)?;
    rows.collect::<std::result::Result<Vec<_>, _>>()
        .map_err(Into::into)
}

fn select_rows_by_like(
    conn: &Connection,
    query: &str,
    limit: i64,
    offset: i64,
    options: &SearchArticlesOptions,
) -> Result<Vec<ArticleColumns>> {
    let pattern = format!("%{}%", escape_like(query));
    let scope = search_scope(options);
    let mut params = vec![
        SqlVal::Text(pattern.clone()),
        SqlVal::Text(pattern.clone()),
        SqlVal::Text(pattern.clone()),
        SqlVal::Text(pattern),
    ];
    params.extend(scope.params);
    params.push(SqlVal::Int(limit));
    params.push(SqlVal::Int(offset));
    query_rows(
        conn,
        &format!(
            "SELECT a.*, r.regulation_name
             FROM articles a
             JOIN regulation_files r ON a.regulation_file_id = r.id
             WHERE (r.regulation_name LIKE ? ESCAPE '\\'
                OR a.article_number LIKE ? ESCAPE '\\'
                OR COALESCE(a.title, '') LIKE ? ESCAPE '\\'
                OR a.content LIKE ? ESCAPE '\\')
                {scope}
             ORDER BY a.rowid
             LIMIT ? OFFSET ?",
            scope = scope.sql
        ),
        &params,
    )
}

fn count_rows_by_like(conn: &Connection, query: &str, options: &SearchArticlesOptions) -> Result<i64> {
    let pattern = format!("%{}%", escape_like(query));
    let scope = search_scope(options);
    let mut params = vec![
        SqlVal::Text(pattern.clone()),
        SqlVal::Text(pattern.clone()),
        SqlVal::Text(pattern.clone()),
        SqlVal::Text(pattern),
    ];
    params.extend(scope.params);
    let sql = format!(
        "SELECT COUNT(*) AS count
         FROM articles a
         JOIN regulation_files r ON a.regulation_file_id = r.id
         WHERE (r.regulation_name LIKE ? ESCAPE '\\'
            OR a.article_number LIKE ? ESCAPE '\\'
            OR COALESCE(a.title, '') LIKE ? ESCAPE '\\'
            OR a.content LIKE ? ESCAPE '\\')
            {scope}",
        scope = scope.sql
    );
    let mut stmt = conn.prepare(&sql)?;
    stmt.query_row(rusqlite::params_from_iter(params.iter()), |row| row.get(0))
        .map_err(Into::into)
}

fn fts_match(query: &str) -> Option<String> {
    let tokens = tokenize_fts(query);
    if tokens.is_empty() {
        None
    } else {
        Some(
            tokens
                .into_iter()
                .map(|token| format!("\"{token}\"*"))
                .collect::<Vec<_>>()
                .join(" AND "),
        )
    }
}

fn select_rows_by_fts(
    conn: &Connection,
    query: &str,
    limit: i64,
    offset: i64,
    options: &SearchArticlesOptions,
) -> Result<Vec<ArticleColumns>> {
    let Some(match_query) = fts_match(query) else {
        return Ok(Vec::new());
    };
    let scope = search_scope(options);
    let mut params = vec![SqlVal::Text(match_query)];
    params.extend(scope.params);
    params.push(SqlVal::Int(limit));
    params.push(SqlVal::Int(offset));
    let sql = format!(
        "SELECT a.*, r.regulation_name, bm25(articles_fts) AS score
         FROM articles_fts
         JOIN articles a ON a.id = articles_fts.article_id
         JOIN regulation_files r ON a.regulation_file_id = r.id
         WHERE articles_fts MATCH ?
           {scope}
         ORDER BY score, a.rowid
         LIMIT ? OFFSET ?",
        scope = scope.sql
    );
    match query_rows(conn, &sql, &params) {
        Ok(rows) => Ok(rows),
        Err(_) => Ok(Vec::new()),
    }
}

fn count_rows_by_fts(conn: &Connection, query: &str, options: &SearchArticlesOptions) -> Result<i64> {
    let Some(match_query) = fts_match(query) else {
        return Ok(0);
    };
    let scope = search_scope(options);
    let mut params = vec![SqlVal::Text(match_query)];
    params.extend(scope.params);
    let sql = format!(
        "SELECT COUNT(*) AS count
         FROM articles_fts
         JOIN articles a ON a.id = articles_fts.article_id
         WHERE articles_fts MATCH ? {scope}",
        scope = scope.sql
    );
    match conn.prepare(&sql).and_then(|mut stmt| {
        stmt.query_row(rusqlite::params_from_iter(params.iter()), |row| row.get(0))
    }) {
        Ok(count) => Ok(count),
        Err(_) => Ok(0),
    }
}

fn make_result(rows: Vec<ArticleColumns>) -> Vec<SearchArticleResult> {
    rows.into_iter()
        .map(|row| {
            let article = article_from_columns(&row);
            SearchArticleResult {
                regulation_name: row.regulation_name.clone().unwrap_or_default(),
                regulation_file_id: row.regulation_file_id.clone(),
                article_number: row.article_number.clone(),
                title: row.title.clone(),
                content: row.content.clone(),
                score: row.score,
                article,
            }
        })
        .collect()
}

fn clip_like_highlight_snippet(content: &str) -> String {
    let mut chars = content.chars();
    let head: String = chars.by_ref().take(GRAVITY_SNIPPET_LENGTH).collect();
    if chars.next().is_some() {
        format!("{head}...")
    } else {
        content.to_string()
    }
}

fn without_gravity_bulk_text(row: &ArticleColumns, content: String) -> ArticleColumns {
    let mut projected = row.clone();
    projected.content = content;
    projected.notes = None;
    projected.non_compliance_description = None;
    projected.non_compliance_remediation_plan = None;
    projected.non_compliance_responsible_person = None;
    projected.non_compliance_deadline = None;
    projected.reasoning_logic_chain = None;
    projected
}

pub fn search_articles(
    conn: &Connection,
    query: &str,
    options: &SearchArticlesOptions,
) -> Result<SearchArticlesPage> {
    let requested_limit = options.limit.unwrap_or(50);
    let limit = requested_limit.clamp(1, 200);
    let page = options.page.filter(|value| *value != 0).unwrap_or(1).max(1);
    let offset = match options.offset {
        None => (page - 1) * limit,
        Some(value) => value.max(0),
    };
    let effective_page = if options.offset.is_none() {
        page
    } else {
        offset / limit + 1
    };
    let normalized = query.trim();
    let fts_available = ensure_fts_table(conn)?;
    let use_like = normalized.is_empty() || has_cjk_or_punctuation(normalized) || !fts_available;

    if options.gravity_snippet == Some(120) {
        let mut rows = if use_like {
            select_rows_by_like(conn, normalized, limit, offset, options)?
        } else {
            select_rows_by_fts(conn, normalized, limit, offset, options)?
        };
        if !use_like
            && rows.is_empty()
            && (offset == 0 || count_rows_by_fts(conn, normalized, options)? == 0)
        {
            rows = select_rows_by_like(conn, normalized, limit, offset, options)?;
        }
        let page_full = rows.len() as i64 >= limit;
        let matched: Vec<ArticleColumns> = rows
            .into_iter()
            .filter(|row| row.content.contains(query))
            .map(|row| {
                let snippet = clip_like_highlight_snippet(&row.content);
                without_gravity_bulk_text(&row, snippet)
            })
            .collect();
        let items = make_result(matched);
        return Ok(SearchArticlesPage {
            total: items.len() as i64,
            page: effective_page,
            limit,
            offset,
            has_more: page_full,
            items,
        });
    }

    let (rows, total) = if use_like {
        (
            select_rows_by_like(conn, normalized, limit, offset, options)?,
            count_rows_by_like(conn, normalized, options)?,
        )
    } else {
        let rows = select_rows_by_fts(conn, normalized, limit, offset, options)?;
        let total = count_rows_by_fts(conn, normalized, options)?;
        if total == 0 {
            (
                select_rows_by_like(conn, normalized, limit, offset, options)?,
                count_rows_by_like(conn, normalized, options)?,
            )
        } else {
            (rows, total)
        }
    };
    let items = make_result(rows);
    let has_more = offset + (items.len() as i64) < total;
    Ok(SearchArticlesPage {
        items,
        total,
        page: effective_page,
        limit,
        offset,
        has_more,
    })
}
