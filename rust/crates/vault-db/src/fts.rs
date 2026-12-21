//! 与 `src/db/search.ts` 的 `ensureFtsTable` 相同的 FTS5 表和四条同步触发器。

use rusqlite::Connection;

use crate::migrate::table_exists;
use crate::DbError;

pub fn ensure_fts(conn: &Connection) -> Result<bool, DbError> {
    if table_exists(conn, "articles_fts")? {
        let columns = crate::migrate::column_infos(conn, "articles_fts")?;
        if !columns.iter().any(|column| column.name == "regulation_name") {
            conn.execute_batch("DROP TABLE articles_fts")
                .map_err(|error| DbError::message(error.to_string()))?;
        }
    }
    conn.execute_batch(
        "
        CREATE VIRTUAL TABLE IF NOT EXISTS articles_fts USING fts5(
          article_id UNINDEXED,
          regulation_name,
          article_number,
          title,
          content
        );
        ",
    )
    .map_err(|error| DbError::message(error.to_string()))?;

    let tx = conn
        .unchecked_transaction()
        .map_err(|error| DbError::message(error.to_string()))?;
    conn.execute_batch(
        "
        CREATE TRIGGER IF NOT EXISTS c1_articles_search_insert AFTER INSERT ON articles BEGIN
          INSERT INTO articles_fts(article_id,regulation_name,article_number,title,content)
          SELECT new.id,r.regulation_name,new.article_number,COALESCE(new.title,''),new.content
          FROM regulation_files r WHERE r.id=new.regulation_file_id;
        END;
        CREATE TRIGGER IF NOT EXISTS c1_articles_search_delete AFTER DELETE ON articles BEGIN
          DELETE FROM articles_fts WHERE article_id=old.id;
        END;
        CREATE TRIGGER IF NOT EXISTS c1_articles_search_update
        AFTER UPDATE OF id,regulation_file_id,article_number,title,content ON articles BEGIN
          DELETE FROM articles_fts WHERE article_id=old.id;
          INSERT INTO articles_fts(article_id,regulation_name,article_number,title,content)
          SELECT new.id,r.regulation_name,new.article_number,COALESCE(new.title,''),new.content
          FROM regulation_files r WHERE r.id=new.regulation_file_id;
        END;
        CREATE TRIGGER IF NOT EXISTS c1_regulation_search_update
        AFTER UPDATE OF regulation_name ON regulation_files BEGIN
          UPDATE articles_fts SET regulation_name=new.regulation_name
          WHERE article_id IN (SELECT id FROM articles WHERE regulation_file_id=new.id);
        END;
        DELETE FROM articles_fts;
        INSERT INTO articles_fts(article_id,regulation_name,article_number,title,content)
        SELECT a.id,r.regulation_name,a.article_number,COALESCE(a.title,''),a.content
        FROM articles a JOIN regulation_files r ON r.id=a.regulation_file_id;
        ",
    )
    .map_err(|error| DbError::message(error.to_string()))?;
    tx.commit().map_err(|error| DbError::message(error.to_string()))?;
    Ok(true)
}
