use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::json;
use uuid::Uuid;

use crate::compliance::{
    calculate_compliance_stats, get_assessment_status, AssessmentStatus, ComplianceArticleLike,
    IsCompliant, LegacyCompliant,
};
use crate::db::{init_database, sha256_hex, CompanyProfile, VaultDb};
use crate::embedding::EmbeddingModel;
use crate::evidence::{add_article_evidence, NewArticleEvidence};
use crate::keyword_ranking::rank_by_keyword;
use crate::reasoning::ReasoningEngine;
use crate::reasoning_generate::{generate_reasoning_suggestion, GenerateReasoningInput};
use crate::reasoning_logs::{
    adopt_reasoning_suggestion, get_reasoning_log_by_id, insert_reasoning_log, save_reasoning_log,
    skip_reasoning_suggestion, update_reasoning_log_action,
};
use crate::regulation_files::{
    delete_regulation_file, insert_regulation_file, RegulationFile,
};
use crate::search::{
    parse_search_articles_options, rebuild_article_search_index, refresh_article_search_index,
    search_articles, SearchArticleResult, SearchArticlesOptions,
};
use crate::types::{JudgmentMethod, MatchedArticle, ReasoningLog, RegulationArticle};
use crate::{insert_article, ComplianceError};

struct TempDir(PathBuf);

impl TempDir {
    fn new(label: &str) -> Self {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "vault-compliance-{label}-{}-{nanos}",
            std::process::id()
        ));
        fs::create_dir_all(&path).unwrap();
        Self(path)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn open(label: &str) -> (TempDir, VaultDb) {
    let dir = TempDir::new(label);
    let db = init_database(&dir.0).unwrap();
    (dir, db)
}

fn file_row(id: &str) -> RegulationFile {
    RegulationFile {
        id: id.to_string(),
        file_name: format!("{id}.pdf"),
        file_type: "pdf".to_string(),
        upload_time: 1,
        vault_file_path: Some("test.md".to_string()),
        regulation_name: "安全法规".to_string(),
        publish_org: None,
        publish_date: None,
        effective_date: None,
        source_url: None,
        article_count: 0,
        category_id: None,
        category_confidence: None,
        category_manually_set: false,
        compliance_rate: 0.0,
        compliant_count: 0,
        non_compliant_count: 0,
        not_applicable_count: 0,
        unjudged_count: 0,
        auto_judged_count: 0,
        manual_judged_count: 0,
    }
}

fn article(
    id: &str,
    file_id: &str,
    number: &str,
    title: &str,
    content: &str,
    compliant: IsCompliant,
    method: JudgmentMethod,
) -> RegulationArticle {
    RegulationArticle {
        id: id.to_string(),
        regulation_file_id: file_id.to_string(),
        article_number: number.to_string(),
        title: Some(title.to_string()),
        content: content.to_string(),
        content_hash: id.to_string(),
        source_anchor: None,
        is_compliant: compliant,
        judgment_method: method,
        judgment_time: None,
        judgment_confidence: None,
        notes: None,
        non_compliance_detail: None,
        reasoning_result: None,
        regulation_name: None,
    }
}

fn text_of(item: &SearchArticleResult) -> String {
    format!("{item:?}")
}

#[test]
fn compliance_stats_use_four_states_and_legacy_fallback() {
    let stats = calculate_compliance_stats(&[
        ComplianceArticleLike {
            assessment_status: Some("compliant".to_string()),
            judgment_method: Some("manual".to_string()),
            ..ComplianceArticleLike::default()
        },
        ComplianceArticleLike {
            assessment_status: Some("non_compliant".to_string()),
            judgment_method: Some("auto".to_string()),
            ..ComplianceArticleLike::default()
        },
        ComplianceArticleLike {
            assessment_status: Some("not_applicable".to_string()),
            judgment_method: Some("pending_review".to_string()),
            ..ComplianceArticleLike::default()
        },
        ComplianceArticleLike {
            assessment_status: Some("unassessed".to_string()),
            judgment_method: Some("pending_review".to_string()),
            ..ComplianceArticleLike::default()
        },
        ComplianceArticleLike {
            assessment_status: Some("unassessed".to_string()),
            judgment_method: Some("manual".to_string()),
            ..ComplianceArticleLike::default()
        },
        ComplianceArticleLike {
            assessment_status: Some("unassessed".to_string()),
            judgment_method: Some("auto".to_string()),
            ..ComplianceArticleLike::default()
        },
    ]);
    assert_eq!(stats.total, 6);
    assert_eq!(stats.applicable, 5);
    assert_eq!(stats.compliant, 1);
    assert_eq!(stats.non_compliant, 1);
    assert_eq!(stats.not_applicable, 1);
    assert_eq!(stats.unjudged, 3);
    assert_eq!(stats.auto_judged, 1);
    assert_eq!(stats.manual_judged, 1);
    assert_eq!(stats.compliance_rate, 20.0);

    assert_eq!(
        get_assessment_status(&ComplianceArticleLike {
            is_compliant: Some(LegacyCompliant::Int(1)),
            ..ComplianceArticleLike::default()
        }),
        AssessmentStatus::Compliant
    );
    assert_eq!(
        get_assessment_status(&ComplianceArticleLike {
            is_compliant: Some(LegacyCompliant::Int(0)),
            ..ComplianceArticleLike::default()
        }),
        AssessmentStatus::NonCompliant
    );
    assert_eq!(
        get_assessment_status(&ComplianceArticleLike {
            judgment_method: Some("not_applicable".to_string()),
            ..ComplianceArticleLike::default()
        }),
        AssessmentStatus::NotApplicable
    );
    assert_eq!(
        get_assessment_status(&ComplianceArticleLike {
            is_compliant: Some(LegacyCompliant::Null),
            ..ComplianceArticleLike::default()
        }),
        AssessmentStatus::Unassessed
    );
}

#[test]
fn article_stats_index_matches_manual_counts() {
    let (_dir, db) = open("stats");
    let (name, sql): (String, String) = db
        .connection()
        .query_row(
            "SELECT name, sql FROM sqlite_master WHERE type = 'index' AND name = 'idx_articles_file_assessment'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(name, "idx_articles_file_assessment");
    let compact = sql.split_whitespace().collect::<Vec<_>>().join(" ");
    assert!(compact.contains("articles(regulation_file_id, assessment_status, judgment_method)"));

    insert_regulation_file(&db.connection(), &file_row("file-stats")).unwrap();
    let samples = [
        ("compliant-auto", IsCompliant::True, JudgmentMethod::Auto),
        ("compliant-manual", IsCompliant::True, JudgmentMethod::Manual),
        ("compliant-pending", IsCompliant::True, JudgmentMethod::PendingReview),
        ("non-compliant-auto", IsCompliant::False, JudgmentMethod::Auto),
        ("non-compliant-manual", IsCompliant::False, JudgmentMethod::Manual),
        ("unassessed", IsCompliant::Unassessed, JudgmentMethod::PendingReview),
        ("not-applicable-auto", IsCompliant::NotApplicable, JudgmentMethod::Auto),
        ("not-applicable-manual", IsCompliant::NotApplicable, JudgmentMethod::Manual),
    ];
    for (id, compliant, method) in samples {
        insert_article(
            &db.connection(),
            &article(id, "file-stats", id, "条款", &format!("条款正文 {id}"), compliant, method),
        )
        .unwrap();
    }
    let row: (i64, i64, i64, i64, i64, i64, i64, f64) = db.connection().query_row(
        "SELECT
            COALESCE(stats.total, 0),
            COALESCE(stats.compliant, 0),
            COALESCE(stats.non_compliant, 0),
            COALESCE(stats.unjudged, 0),
            COALESCE(stats.not_applicable, 0),
            COALESCE(stats.auto_judged, 0),
            COALESCE(stats.manual_judged, 0),
            CASE WHEN COALESCE(stats.applicable, 0) > 0
              THEN CAST(stats.compliant AS REAL) / stats.applicable * 100
              ELSE 0 END
         FROM regulation_files rf
         LEFT JOIN (
           SELECT regulation_file_id,
             COUNT(*) as total,
             SUM(CASE WHEN assessment_status = 'compliant' THEN 1 ELSE 0 END) as compliant,
             SUM(CASE WHEN assessment_status = 'non_compliant' THEN 1 ELSE 0 END) as non_compliant,
             SUM(CASE WHEN assessment_status = 'unassessed' THEN 1 ELSE 0 END) as unjudged,
             SUM(CASE WHEN assessment_status = 'not_applicable' THEN 1 ELSE 0 END) as not_applicable,
             SUM(CASE WHEN assessment_status != 'unassessed' AND judgment_method = 'auto' THEN 1 ELSE 0 END) as auto_judged,
             SUM(CASE WHEN assessment_status != 'unassessed' AND judgment_method = 'manual' THEN 1 ELSE 0 END) as manual_judged,
             SUM(CASE WHEN assessment_status != 'not_applicable' THEN 1 ELSE 0 END) as applicable
           FROM articles GROUP BY regulation_file_id
         ) stats ON rf.id = stats.regulation_file_id
         WHERE rf.id = 'file-stats'",
        [],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?, row.get(6)?, row.get(7)?)),
    ).unwrap();
    assert_eq!(row.0, 8);
    assert_eq!(row.1, 3);
    assert_eq!(row.2, 2);
    assert_eq!(row.3, 1);
    assert_eq!(row.4, 2);
    assert_eq!(row.5, 3);
    assert_eq!(row.6, 3);
    assert_eq!(row.7, 50.0);
}

#[test]
fn search_options_schema_accepts_only_gravity_120() {
    let parsed = parse_search_articles_options(&json!({"limit": 200, "gravitySnippet": 120})).unwrap();
    assert_eq!(parsed.limit, Some(200));
    assert_eq!(parsed.gravity_snippet, Some(120));
    assert!(parse_search_articles_options(&json!({})).unwrap().gravity_snippet.is_none());
    assert!(parse_search_articles_options(&json!({"gravitySnippet": 121})).is_err());
    assert!(parse_search_articles_options(&json!({"gravitySnippet": "120"})).is_err());
    assert!(parse_search_articles_options(&json!({"gravitySnippet": 120, "extra": true})).is_err());
}

#[test]
fn gravity_search_clips_content_and_keeps_case_sensitive_includes() {
    let (_dir, db) = open("gravity");
    db.connection().execute(
        "INSERT INTO regulation_files(id,file_name,file_type,upload_time,vault_file_path,regulation_name) VALUES ('f','f','pdf',1,'test.md','安全法规')",
        [],
    ).unwrap();
    let keyword = "引力专用词";
    let long_content = format!("{}{keyword}{}", "甲".repeat(120), "乙".repeat(40));
    let english = "emergency response checklist";
    db.connection().execute(
        "INSERT INTO articles(
            id, regulation_file_id, article_number, title, content,
            notes, non_compliance_description, non_compliance_remediation_plan,
            reasoning_source_article_id, reasoning_logic_chain,
            assessment_status, is_compliant, judgment_method, judgment_time, judgment_confidence
         ) VALUES ('long','f','第一条','无关标题',?,
            '备注不应下发','不合规说明不应下发','整改措施不应下发',
            'src-1','推理长文本不应下发',
            'compliant',1,'manual',42,0.5)",
        [&long_content],
    ).unwrap();
    db.connection().execute(
        "INSERT INTO articles(id, regulation_file_id, article_number, title, content) VALUES ('title-only','f','第二条',?,'这条正文没有目标词')",
        [keyword],
    ).unwrap();
    db.connection().execute(
        "INSERT INTO articles(id, regulation_file_id, article_number, title, content) VALUES ('english-case','f','第三条','英文条款',?)",
        [english],
    ).unwrap();

    let full = search_articles(&db.connection(), keyword, &SearchArticlesOptions::default()).unwrap();
    let long_item = full.items.iter().find(|item| item.article.id == "long").unwrap();
    assert_eq!(long_item.content, long_content);
    assert_eq!(long_item.article.content, long_content);
    assert_eq!(long_item.article.notes.as_deref(), Some("备注不应下发"));
    assert_eq!(
        long_item.article.non_compliance_detail.as_ref().map(|item| item.description.as_str()),
        Some("不合规说明不应下发")
    );
    assert_eq!(
        long_item.article.reasoning_result.as_ref().and_then(|item| item.logic_chain.as_deref()),
        Some("推理长文本不应下发")
    );
    assert!(full.items.iter().any(|item| item.article.id == "title-only"));
    assert!(full.items.iter().all(|item| item.article.id != "english-case"));

    let gravity = search_articles(
        &db.connection(),
        keyword,
        &SearchArticlesOptions { gravity_snippet: Some(120), ..SearchArticlesOptions::default() },
    ).unwrap();
    assert_eq!(gravity.items.iter().map(|item| item.article.id.as_str()).collect::<Vec<_>>(), vec!["long"]);
    let snippet = format!("{}...", "甲".repeat(120));
    assert_eq!(snippet.chars().count(), 123);
    let item = &gravity.items[0];
    assert_eq!(item.content, snippet);
    assert_eq!(item.article.content, snippet);
    assert!(!item.content.contains(keyword));
    assert_eq!(item.article.regulation_file_id, "f");
    assert_eq!(item.article.article_number, "第一条");
    assert_eq!(item.regulation_file_id, "f");
    assert_eq!(item.article_number, "第一条");
    assert_eq!(item.article.is_compliant, IsCompliant::True);
    assert_eq!(item.article.judgment_method, JudgmentMethod::Manual);
    assert_eq!(item.article.judgment_time, Some(42));
    assert_eq!(item.article.judgment_confidence, Some(0.5));
    assert!(item.article.notes.is_none());
    assert!(item.article.non_compliance_detail.is_none());
    assert_eq!(
        item.article.reasoning_result.as_ref().map(|value| value.source_article_id.as_str()),
        Some("src-1")
    );
    assert!(item.article.reasoning_result.as_ref().unwrap().logic_chain.is_none());
    let dumped = text_of(item);
    for hidden in ["备注不应下发", "不合规说明不应下发", "整改措施不应下发", "推理长文本不应下发"] {
        assert!(!dumped.contains(hidden), "{hidden}");
    }
    assert_eq!(gravity.total, 1);
    assert!(!gravity.has_more);

    let like_id: String = db.connection().query_row(
        "SELECT id FROM articles WHERE content LIKE ? ESCAPE '\\'",
        ["%Emergency%"],
        |row| row.get(0),
    ).unwrap();
    assert_eq!(like_id, "english-case");
    assert!(search_articles(&db.connection(), "Emergency", &SearchArticlesOptions::default())
        .unwrap()
        .items
        .iter()
        .any(|row| row.article.id == "english-case"));
    assert_eq!(
        search_articles(&db.connection(), "Emergency", &SearchArticlesOptions::default())
            .unwrap()
            .items
            .iter()
            .find(|row| row.article.id == "english-case")
            .unwrap()
            .content,
        english
    );
    let mismatched = search_articles(
        &db.connection(),
        "Emergency",
        &SearchArticlesOptions { gravity_snippet: Some(120), ..Default::default() },
    ).unwrap();
    assert!(mismatched.items.iter().all(|row| row.article.id != "english-case"));
    assert_eq!(mismatched.total, 0);
    let exact = search_articles(
        &db.connection(),
        "emergency",
        &SearchArticlesOptions { gravity_snippet: Some(120), ..Default::default() },
    ).unwrap();
    assert!(exact.items.iter().any(|row| row.article.id == "english-case"));
    assert_eq!(
        exact.items.iter().find(|row| row.article.id == "english-case").unwrap().content,
        english
    );
}

#[test]
fn gravity_page_counts_only_body_hits_after_the_same_candidate_page() {
    let (_dir, db) = open("gravity-page");
    db.connection().execute(
        "INSERT INTO regulation_files(id,file_name,file_type,upload_time,vault_file_path,regulation_name) VALUES ('f','f','pdf',1,'test.md','安全法规')",
        [],
    ).unwrap();
    let keyword = "分页锚点";
    for (id, number, title, content) in [
        ("title-a", "1", keyword, "无此锚A"),
        ("title-b", "2", keyword, "无此锚B"),
        ("title-c", "3", keyword, "无此锚C"),
        ("body", "4", "其他", &format!("正文里有{keyword}")),
    ] {
        db.connection().execute(
            "INSERT INTO articles(id, regulation_file_id, article_number, title, content) VALUES (?,?,?,?,?)",
            rusqlite::params![id, "f", number, title, content],
        ).unwrap();
    }
    let narrow = search_articles(
        &db.connection(),
        keyword,
        &SearchArticlesOptions { gravity_snippet: Some(120), limit: Some(2), ..Default::default() },
    ).unwrap();
    assert!(narrow.items.is_empty());
    assert_eq!(narrow.total, 0);
    assert!(narrow.has_more);
    let wide = search_articles(
        &db.connection(),
        keyword,
        &SearchArticlesOptions { gravity_snippet: Some(120), limit: Some(10), ..Default::default() },
    ).unwrap();
    assert_eq!(wide.items.iter().map(|item| item.article.id.as_str()).collect::<Vec<_>>(), vec!["body"]);
    assert_eq!(wide.items[0].content, format!("正文里有{keyword}"));
    assert_eq!(wide.total, 1);
    assert!(!wide.has_more);
    assert_eq!(
        search_articles(&db.connection(), keyword, &SearchArticlesOptions { limit: Some(10), ..Default::default() })
            .unwrap()
            .total,
        4
    );
}

#[test]
fn english_keyword_uses_fts_prefix_not_like_substring() {
    let (_dir, db) = open("fts-prefix");
    db.connection().execute(
        "INSERT INTO regulation_files(id,file_name,file_type,upload_time,vault_file_path,regulation_name) VALUES ('f','f','pdf',1,'test.md','安全法规')",
        [],
    ).unwrap();
    db.connection().execute("INSERT INTO articles(id, regulation_file_id, article_number, title, content) VALUES ('prefix','f','1','标题','emergency drill')", []).unwrap();
    db.connection().execute("INSERT INTO articles(id, regulation_file_id, article_number, title, content) VALUES ('embedded','f','2','标题','xxemergency drill')", []).unwrap();
    db.connection().execute("INSERT INTO articles(id, regulation_file_id, article_number, title, content) VALUES ('title-only','f','3','emergency title','正文没有这个英文词')", []).unwrap();
    let normal = search_articles(&db.connection(), "emergency", &SearchArticlesOptions { limit: Some(200), ..Default::default() }).unwrap();
    let ids: Vec<_> = normal.items.iter().map(|item| item.article.id.as_str()).collect();
    assert!(ids.contains(&"prefix"));
    assert!(!ids.contains(&"embedded"));
    let gravity = search_articles(
        &db.connection(),
        "emergency",
        &SearchArticlesOptions { gravity_snippet: Some(120), limit: Some(200), ..Default::default() },
    ).unwrap();
    let expected: Vec<_> = normal
        .items
        .iter()
        .filter(|item| item.article.content.contains("emergency"))
        .map(|item| item.article.id.as_str())
        .collect();
    let actual: Vec<_> = gravity.items.iter().map(|item| item.article.id.as_str()).collect();
    assert_eq!(actual, expected);
    assert_eq!(expected, vec!["prefix"]);
    assert_eq!(gravity.items[0].content, "emergency drill");
}

#[test]
fn fts_repairs_direct_writes_and_rolls_trigger_creation_back_with_the_outer_transaction() {
    let (dir, mut db) = open("c1");
    db.connection().execute(
        "INSERT INTO regulation_files(id,file_name,file_type,upload_time,vault_file_path,regulation_name) VALUES ('f','f','pdf',1,'test.md','安全法规')",
        [],
    ).unwrap();
    insert_rows(&db, 3);
    // vault-db 打开库时已经装好触发器。这里拆掉触发器并清空索引，复现旧库里那张空的 articles_fts。
    db.connection().execute_batch(
        "DROP TRIGGER IF EXISTS c1_articles_search_insert;
         DROP TRIGGER IF EXISTS c1_articles_search_delete;
         DROP TRIGGER IF EXISTS c1_articles_search_update;
         DROP TRIGGER IF EXISTS c1_regulation_search_update;
         CREATE VIRTUAL TABLE IF NOT EXISTS articles_fts USING fts5(article_id UNINDEXED,regulation_name,article_number,title,content);
         DELETE FROM articles_fts;",
    ).unwrap();
    assert_eq!(search_articles(&db.connection(), "emergency", &SearchArticlesOptions::default()).unwrap().total, 3);
    let changes = db.connection().total_changes();
    assert_eq!(
        search_articles(&db.connection(), "消防", &SearchArticlesOptions { limit: Some(2), page: Some(2), ..Default::default() })
            .unwrap()
            .items
            .len(),
        1
    );
    search_articles(&db.connection(), "emergency", &SearchArticlesOptions::default()).unwrap();
    assert_eq!(db.connection().total_changes(), changes);
    db.connection().execute_batch("UPDATE articles SET content='newword' WHERE id='0'; DELETE FROM articles WHERE id='1'; UPDATE regulation_files SET regulation_name='renamed' WHERE id='f';").unwrap();
    assert_eq!(search_articles(&db.connection(), "newword", &SearchArticlesOptions::default()).unwrap().total, 1);
    assert_eq!(search_articles(&db.connection(), "renamed", &SearchArticlesOptions::default()).unwrap().total, 2);
    refresh_article_search_index(&db.connection(), "0").unwrap();
    refresh_article_search_index(&db.connection(), "0").unwrap();
    assert_eq!(search_articles(&db.connection(), "newword", &SearchArticlesOptions::default()).unwrap().total, 1);
    drop(db);
    db = init_database(&dir.0).unwrap();
    assert_eq!(search_articles(&db.connection(), "newword", &SearchArticlesOptions::default()).unwrap().total, 1);
    db.connection().execute("INSERT INTO articles(id,regulation_file_id,article_number,content) VALUES ('direct','f','4','directinsert')", []).unwrap();
    assert_eq!(search_articles(&db.connection(), "directinsert", &SearchArticlesOptions::default()).unwrap().total, 1);
    db.connection().execute("DELETE FROM regulation_files WHERE id='f'", []).unwrap();
    let left: i64 = db.connection().query_row("SELECT count(*) FROM articles_fts", [], |row| row.get(0)).unwrap();
    assert_eq!(left, 0);
    drop(db);
    let (_other, fresh) = open("c1-switch");
    assert_eq!(search_articles(&fresh.connection(), "newword", &SearchArticlesOptions::default()).unwrap().total, 0);
    rebuild_article_search_index(&fresh.connection()).unwrap();
    assert_eq!(search_articles(&fresh.connection(), "% OR 1=1", &SearchArticlesOptions::default()).unwrap().total, 0);

    let (_dir2, db2) = open("c1-rollback");
    db2.connection().execute(
        "INSERT INTO regulation_files(id,file_name,file_type,upload_time,vault_file_path,regulation_name) VALUES ('f','f','pdf',1,'test.md','安全法规')",
        [],
    ).unwrap();
    insert_rows(&db2, 2);
    db2.connection().execute_batch(
        "DROP TRIGGER IF EXISTS c1_articles_search_insert;
         DROP TRIGGER IF EXISTS c1_articles_search_delete;
         DROP TRIGGER IF EXISTS c1_articles_search_update;
         DROP TRIGGER IF EXISTS c1_regulation_search_update;
         DROP TABLE IF EXISTS articles_fts;
         CREATE VIRTUAL TABLE articles_fts USING fts5(article_id UNINDEXED,regulation_name,article_number,title,content)",
    ).unwrap();
    let tx = db2.connection().unchecked_transaction().unwrap();
    let failed = (|| -> crate::Result<()> {
        refresh_article_search_index(&tx, "0")?;
        Err(ComplianceError::new("batch failed"))
    })();
    assert!(failed.unwrap_err().to_string().contains("batch failed"));
    drop(tx);
    db2.connection().execute("UPDATE articles SET content='recoverytoken' WHERE id='0'", []).unwrap();
    db2.connection().execute("INSERT INTO articles_fts VALUES ('1','安全法规','1','','recoverytoken')", []).unwrap();
    let ids: Vec<_> = search_articles(&db2.connection(), "recoverytoken", &SearchArticlesOptions::default())
        .unwrap()
        .items
        .into_iter()
        .map(|item| item.article.id)
        .collect();
    assert!(ids.iter().any(|id| id == "0"), "{ids:?}");
}

fn insert_rows(db: &VaultDb, count: i64) {
    let tx = db.connection().unchecked_transaction().unwrap();
    for index in 0..count {
        tx.execute(
            "INSERT INTO articles(id,regulation_file_id,article_number,content) VALUES (?,'f',?,'消防安全 emergency equipment')",
            rusqlite::params![index.to_string(), index.to_string()],
        ).unwrap();
    }
    tx.commit().unwrap();
}

#[test]
fn assessed_filter_runs_before_like_fts_and_fallback_pages() {
    let (_dir, db) = open("assessed");
    for id in ["f", "other"] {
        db.connection().execute(
            "INSERT INTO regulation_files(id,file_name,file_type,upload_time,vault_file_path,regulation_name) VALUES (?,?,'pdf',1,'test.md','安全法规')",
            [id, id],
        ).unwrap();
    }
    insert_rows(&db, 240);
    let tx = db.connection().unchecked_transaction().unwrap();
    for index in 0..205 {
        tx.execute(
            "INSERT INTO articles(id,regulation_file_id,article_number,content,assessment_status,is_compliant) VALUES (?,'f',?,'消防安全 emergency equipment',?,NULL)",
            rusqlite::params![
                format!("assessed-{index}"),
                index.to_string(),
                if index % 2 == 1 { "compliant" } else { "non_compliant" },
            ],
        ).unwrap();
    }
    tx.execute("INSERT INTO articles(id,regulation_file_id,article_number,content,assessment_status,is_compliant) VALUES ('excluded-unassessed','f','x','消防安全 emergency equipment','unassessed',1)", []).unwrap();
    tx.execute("INSERT INTO articles(id,regulation_file_id,article_number,content,assessment_status,is_compliant) VALUES ('excluded-na','f','x','消防安全 emergency equipment','not_applicable',0)", []).unwrap();
    tx.commit().unwrap();
    db.connection().pragma_update(None, "ignore_check_constraints", "ON").unwrap();
    db.connection().execute("INSERT INTO articles(id,regulation_file_id,article_number,content,assessment_status,is_compliant) VALUES ('legacy-true','f','x','消防安全 emergency equipment','invalid',1)", []).unwrap();
    db.connection().execute("INSERT INTO articles(id,regulation_file_id,article_number,content,assessment_status,is_compliant) VALUES ('legacy-false','f','x','消防安全 emergency equipment','',0)", []).unwrap();
    db.connection().execute("INSERT INTO articles(id,regulation_file_id,article_number,content,assessment_status,is_compliant) VALUES ('legacy-na','f','x','消防安全 emergency equipment','invalid',1)", []).unwrap();
    db.connection().execute("UPDATE articles SET judgment_method='not_applicable' WHERE id='legacy-na'", []).unwrap();
    db.connection().pragma_update(None, "ignore_check_constraints", "OFF").unwrap();
    db.connection().execute("INSERT INTO articles(id,regulation_file_id,article_number,content,assessment_status) VALUES ('other-assessed','other','x','消防安全 emergency equipment','compliant')", []).unwrap();

    for query in ["消防", "emergency", "mergency"] {
        let normal = search_articles(&db.connection(), query, &SearchArticlesOptions { limit: Some(200), ..Default::default() }).unwrap();
        assert_eq!(normal.total, 451, "{query}");
        assert_eq!(normal.items.len(), 200);
        assert_eq!(
            search_articles(&db.connection(), query, &SearchArticlesOptions { assessed_only: Some(false), ..Default::default() }).unwrap().total,
            normal.total
        );
        let first = search_articles(
            &db.connection(),
            query,
            &SearchArticlesOptions { assessed_only: Some(true), limit: Some(200), ..Default::default() },
        ).unwrap();
        assert_eq!(first.total, 208);
        assert_eq!(first.items.len(), 200);
        assert!(first.has_more);
        assert!(first.items.iter().all(|item| matches!(item.article.is_compliant, IsCompliant::True | IsCompliant::False)));
        if query == "emergency" {
            assert!(first.items.iter().all(|item| item.score.is_some()));
        }
        let rest = search_articles(
            &db.connection(),
            query,
            &SearchArticlesOptions { assessed_only: Some(true), limit: Some(200), page: Some(2), ..Default::default() },
        ).unwrap();
        assert_eq!(rest.items.len(), 8);
        assert_eq!(rest.total, 208);
        assert!(!rest.has_more);
        let mut ids: Vec<_> = first.items.iter().chain(rest.items.iter()).map(|item| item.article.id.clone()).collect();
        ids.sort();
        ids.dedup();
        assert_eq!(ids.len(), 208);
        for required in ["legacy-true", "legacy-false", "other-assessed"] {
            assert!(ids.iter().any(|id| id == required));
        }
        let by_offset = search_articles(
            &db.connection(),
            query,
            &SearchArticlesOptions { assessed_only: Some(true), limit: Some(200), offset: Some(200), ..Default::default() },
        ).unwrap();
        let rest_ids: Vec<_> = rest.items.iter().map(|item| item.article.id.as_str()).collect();
        let offset_ids: Vec<_> = by_offset.items.iter().map(|item| item.article.id.as_str()).collect();
        assert_eq!(offset_ids, rest_ids);
        assert_eq!(
            search_articles(&db.connection(), query, &SearchArticlesOptions { assessed_only: Some(true), regulation_file_id: Some("other".to_string()), ..Default::default() }).unwrap().total,
            1
        );
        assert_eq!(
            search_articles(&db.connection(), query, &SearchArticlesOptions { assessed_only: Some(true), regulation_file_ids: Some(vec!["f".to_string()]), ..Default::default() }).unwrap().total,
            207
        );
        assert_eq!(
            search_articles(&db.connection(), query, &SearchArticlesOptions { assessed_only: Some(true), regulation_file_ids: Some(vec![]), ..Default::default() }).unwrap().total,
            0
        );
    }
}

fn hot_query_does_not_rewrite(count: i64) {
    let (_dir, db) = open("bench");
    db.connection().execute(
        "INSERT INTO regulation_files(id,file_name,file_type,upload_time,vault_file_path,regulation_name) VALUES ('f','f','pdf',1,'test.md','安全法规')",
        [],
    ).unwrap();
    insert_rows(&db, count);
    search_articles(&db.connection(), "emergency", &SearchArticlesOptions::default()).unwrap();
    let before = db.connection().total_changes();
    for query in ["emergency", "消防"] {
        for _ in 0..10 {
            let page = search_articles(
                &db.connection(),
                query,
                &SearchArticlesOptions { limit: Some(50), page: Some(2), ..Default::default() },
            ).unwrap();
            assert_eq!(page.total, count);
        }
    }
    assert_eq!(db.connection().total_changes(), before);
}

#[test]
fn hot_query_on_10000_articles_does_not_rewrite_the_index() {
    hot_query_does_not_rewrite(10_000);
}

#[test]
fn hot_query_on_50000_articles_does_not_rewrite_the_index() {
    hot_query_does_not_rewrite(50_000);
}

#[test]
fn keyword_ranking_is_retrieval_and_conclusion_stays_null() {
    let target = article(
        "target",
        "file-1",
        "第一条",
        "消防设施",
        "企业应当定期检查消防设施并保存记录。",
        IsCompliant::True,
        JudgmentMethod::Manual,
    );
    let partial = article(
        "partial",
        "file-1",
        "第二条",
        "消防设施",
        "应当检查消防设施。",
        IsCompliant::True,
        JudgmentMethod::Manual,
    );
    let exact = article(
        "exact",
        "file-1",
        "第三条",
        "消防设施",
        "企业应当定期检查消防设施并保存记录。",
        IsCompliant::True,
        JudgmentMethod::Manual,
    );
    let ids: Vec<_> = rank_by_keyword(&target, &[partial, exact.clone()])
        .into_iter()
        .map(|item| item.article.id)
        .collect();
    assert_eq!(ids, vec!["exact", "partial"]);
    let result = ReasoningEngine.perform_reasoning(&target, &[exact]);
    assert_eq!(result.conclusion, None);
    assert_eq!(result.confidence, 0);
    assert!(result.requires_manual_review);
    assert!(result.logic_chain.join(" ").contains("不是合规概率"));
}

fn company(id: &str, name: &str) -> CompanyProfile {
    CompanyProfile {
        id: id.to_string(),
        name: name.to_string(),
        industry: None,
        scale: None,
        contact_person: None,
        contact_email: None,
        metadata: None,
        created_at: None,
        updated_at: None,
    }
}

struct ReasoningFixture {
    _dir: TempDir,
    db: VaultDb,
    target_id: String,
    source_id: String,
    evidence_id: String,
    evidence_hash: String,
}

impl ReasoningFixture {
    fn new() -> Self {
        let (dir, db) = open("reasoning");
        db.seed_company_profile(&company("company-reasoning-tests", "推理测试企业")).unwrap();
        let mut regulation = file_row("reasoning-file");
        regulation.file_name = "消防管理规定.pdf".to_string();
        regulation.regulation_name = "消防管理规定".to_string();
        regulation.vault_file_path = Some("消防管理规定.md".to_string());
        insert_regulation_file(&db.connection(), &regulation).unwrap();
        let target_id = Uuid::new_v4().to_string();
        let source_id = Uuid::new_v4().to_string();
        insert_article(
            &db.connection(),
            &article(&target_id, "reasoning-file", "第二条", "目标条款", "目标条款原文", IsCompliant::Unassessed, JudgmentMethod::PendingReview),
        ).unwrap();
        insert_article(
            &db.connection(),
            &article(&source_id, "reasoning-file", "第一条", "引用条款", "引用条款原文", IsCompliant::True, JudgmentMethod::Manual),
        ).unwrap();
        let evidence = add_article_evidence(
            &db,
            "company-reasoning-tests",
            NewArticleEvidence {
                article_id: &target_id,
                file_name: "现场记录.txt",
                bytes: "消防设施现场照片摘要".as_bytes(),
                note: Some("现场巡检记录"),
                mime_type: None,
            },
        ).unwrap();
        Self {
            _dir: dir,
            db,
            target_id,
            source_id,
            evidence_id: evidence.id,
            evidence_hash: evidence.sha256,
        }
    }

    fn provenance(&self, extra: serde_json::Value) -> serde_json::Value {
        let mut value = json!({
            "version": 1,
            "promptVersion": "fire-review-v1",
            "modelId": "local-test-model",
            "modelUsed": "local",
            "target": {
                "articleId": self.target_id,
                "contentHash": sha256_hex("目标条款原文".as_bytes()),
                "content": "目标条款原文"
            },
            "citations": [{
                "articleId": self.source_id,
                "contentHash": sha256_hex("引用条款原文".as_bytes()),
                "content": "引用条款原文",
                "assessmentStatus": "compliant",
                "similarity": 88
            }],
            "evidence": [{
                "id": self.evidence_id,
                "articleId": self.target_id,
                "sha256": self.evidence_hash,
                "note": "现场巡检记录",
                "noteSource": "manual-attachment-note"
            }],
            "suggestion": {
                "conclusion": false,
                "missingInformation": [],
                "recommendedActions": ["整改消防设施"]
            },
            "generatedAt": 123456
        });
        if let (Some(base), Some(extra)) = (value.as_object_mut(), extra.as_object()) {
            for (key, item) in extra {
                base.insert(key.clone(), item.clone());
            }
        }
        value
    }

    fn log(&self, id: &str, provenance: Option<serde_json::Value>) -> ReasoningLog {
        ReasoningLog {
            id: id.to_string(),
            timestamp: 1_700_000_000_000,
            target_article_id: self.target_id.clone(),
            target_article_content: "目标条款原文".to_string(),
            model_used: "local".to_string(),
            matched_articles: vec![MatchedArticle {
                article_id: self.source_id.clone(),
                regulation_name: Some("消防管理规定".to_string()),
                article_number: Some("第一条".to_string()),
                content: Some("引用条款原文".to_string()),
                similarity: Some(88.0),
                is_compliant: Some(json!(true)),
            }],
            conclusion: Some("建议人工确认后采纳".to_string()),
            confidence: Some(92.0),
            logic_chain: vec!["目标存在消防要求".to_string(), "证据显示现场不符合".to_string()],
            requires_manual_review: true,
            user_action: None,
            override_value: None,
            override_reason: None,
            provenance,
        }
    }
}

#[test]
fn adopt_reasoning_suggestion_is_atomic_and_idempotent() {
    let fixture = ReasoningFixture::new();
    let id = Uuid::new_v4().to_string();
    let log = fixture.log(&id, Some(fixture.provenance(json!({}))));
    insert_reasoning_log(&fixture.db.connection(), &log).unwrap();
    let adopted = adopt_reasoning_suggestion(fixture.db.connection(), fixture.db.data_path(), &id).unwrap();
    assert_eq!(adopted.id, fixture.target_id);
    assert_eq!(adopted.is_compliant, IsCompliant::False);
    assert_eq!(adopted.judgment_method, JudgmentMethod::Manual);
    let reasoning = adopted.reasoning_result.unwrap();
    assert_eq!(reasoning.source_article_id, fixture.source_id);
    assert_eq!(reasoning.source_regulation_name.as_deref(), Some("消防管理规定"));
    assert_eq!(reasoning.source_article_number.as_deref(), Some("第一条"));
    assert_eq!(reasoning.similarity, Some(88.0));
    assert_eq!(reasoning.model_used.as_deref(), Some("local"));
    assert_eq!(reasoning.timestamp, Some(123456));
    assert!(adopted.judgment_time.unwrap_or(0) > 0);
    let stored: (String, Option<i64>, String) = fixture.db.connection().query_row(
        "SELECT user_action, override_value, provenance_json FROM reasoning_logs WHERE id = ?",
        [&id],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    ).unwrap();
    assert_eq!(stored.0, "accepted");
    assert!(stored.1.is_none());
    let audit: serde_json::Value = serde_json::from_str(&stored.2).unwrap();
    assert_eq!(audit["userAdoption"]["action"], "accepted");
    assert_eq!(audit["userAdoption"]["conclusion"], false);
    let judgment_time = adopted.judgment_time;
    let retry = fixture.log(&id, Some(fixture.provenance(json!({
        "suggestion": {"conclusion": true, "missingInformation": [], "recommendedActions": []}
    }))));
    let mut retry = retry;
    retry.conclusion = Some("伪造的重试结论".to_string());
    let error = save_reasoning_log(&fixture.db.connection(), &retry).unwrap_err();
    assert!(error.to_string().contains("已处理的推理日志不能被重试保存覆盖"));
    let kept: (String, String) = fixture.db.connection().query_row(
        "SELECT user_action, conclusion FROM reasoning_logs WHERE id = ?",
        [&id],
        |row| Ok((row.get(0)?, row.get(1)?)),
    ).unwrap();
    assert_eq!(kept.0, "accepted");
    assert_eq!(kept.1, "建议人工确认后采纳");
    assert_eq!(
        adopt_reasoning_suggestion(fixture.db.connection(), fixture.db.data_path(), &id).unwrap().judgment_time,
        judgment_time
    );
}

#[test]
fn adopt_rejects_ungrounded_suggestions_without_writing() {
    let fixture = ReasoningFixture::new();
    let fixtures = [
        json!(null),
        fixture.provenance(json!({"suggestion": {"conclusion": null, "missingInformation": [], "recommendedActions": []}})),
        fixture.provenance(json!({"citations": []})),
        fixture.provenance(json!({"target": {"articleId": fixture.target_id, "contentHash": "changed-hash", "content": "目标条款原文"}})),
        fixture.provenance(json!({"citations": [{"articleId": fixture.source_id, "contentHash": "changed-hash"}]})),
        fixture.provenance(json!({"evidence": [{"id": fixture.evidence_id, "articleId": fixture.target_id, "sha256": "0".repeat(64)}]})),
    ];
    for (index, provenance) in fixtures.into_iter().enumerate() {
        let id = Uuid::new_v4().to_string();
        let stored = if provenance.is_null() { None } else { Some(provenance) };
        insert_reasoning_log(&fixture.db.connection(), &fixture.log(&id, stored)).unwrap();
        assert!(adopt_reasoning_suggestion(&fixture.db.connection(), fixture.db.data_path(), &id).is_err(), "{index}");
        let status: (String, String) = fixture.db.connection().query_row(
            "SELECT assessment_status, judgment_method FROM articles WHERE id = ?",
            [&fixture.target_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        ).unwrap();
        assert_eq!(status.0, "unassessed");
        assert_eq!(status.1, "pending_review");
        let action: Option<String> = fixture.db.connection().query_row(
            "SELECT user_action FROM reasoning_logs WHERE id = ?",
            [&id],
            |row| row.get(0),
        ).unwrap();
        assert!(action.is_none());
    }
}

#[test]
fn pending_save_cannot_forge_an_adoption_audit() {
    let fixture = ReasoningFixture::new();
    let id = Uuid::new_v4().to_string();
    let log = fixture.log(
        &id,
        Some(fixture.provenance(json!({
            "userAdoption": {"action": "accepted", "conclusion": false, "adoptedAt": 1}
        }))),
    );
    let error = save_reasoning_log(&fixture.db.connection(), &log).unwrap_err();
    assert!(error.to_string().contains("不能伪造人工处理审计记录"));
    let found: Option<String> = fixture.db.connection().query_row(
        "SELECT id FROM reasoning_logs WHERE id = ?",
        [&id],
        |row| row.get(0),
    ).optional_or_none();
    assert!(found.is_none());
}

trait OptionalNone {
    fn optional_or_none(self) -> Option<String>;
}

impl OptionalNone for Result<String, rusqlite::Error> {
    fn optional_or_none(self) -> Option<String> {
        match self {
            Ok(value) => Some(value),
            Err(rusqlite::Error::QueryReturnedNoRows) => None,
            Err(error) => panic!("{error}"),
        }
    }
}

#[test]
fn tampered_evidence_file_is_rejected_before_status_changes() {
    let fixture = ReasoningFixture::new();
    let storage: String = fixture.db.connection().query_row(
        "SELECT storage_name FROM article_evidence WHERE id = ?",
        [&fixture.evidence_id],
        |row| row.get(0),
    ).unwrap();
    fs::write(fixture._dir.0.join("evidence").join(storage), "tampered").unwrap();
    let id = Uuid::new_v4().to_string();
    insert_reasoning_log(&fixture.db.connection(), &fixture.log(&id, Some(fixture.provenance(json!({}))))).unwrap();
    let error = adopt_reasoning_suggestion(&fixture.db.connection(), fixture.db.data_path(), &id).unwrap_err();
    assert!(error.to_string().contains("哈希校验失败"), "{error}");
    let status: String = fixture.db.connection().query_row(
        "SELECT assessment_status FROM articles WHERE id = ?",
        [&fixture.target_id],
        |row| row.get(0),
    ).unwrap();
    assert_eq!(status, "unassessed");
}

fn file_stats(db: &VaultDb) -> (i64, i64, i64, i64, i64, f64) {
    db.connection().query_row(
        "SELECT article_count, compliant_count, non_compliant_count, not_applicable_count, unjudged_count, compliance_rate FROM regulation_files WHERE id = 'reasoning-file'",
        [],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?)),
    ).unwrap()
}

#[test]
fn changed_citation_status_or_note_does_not_mutate_counts() {
    let fixture = ReasoningFixture::new();
    let before = file_stats(&fixture.db);
    let status_id = Uuid::new_v4().to_string();
    insert_reasoning_log(&fixture.db.connection(), &fixture.log(&status_id, Some(fixture.provenance(json!({}))))).unwrap();
    fixture.db.connection().execute(
        "UPDATE articles SET assessment_status = 'non_compliant', is_compliant = 0 WHERE id = ?",
        [&fixture.source_id],
    ).unwrap();
    let error = adopt_reasoning_suggestion(&fixture.db.connection(), fixture.db.data_path(), &status_id).unwrap_err();
    assert!(error.to_string().contains("评价状态已变化"), "{error}");
    let target: (String, String) = fixture.db.connection().query_row(
        "SELECT assessment_status, judgment_method FROM articles WHERE id = ?",
        [&fixture.target_id],
        |row| Ok((row.get(0)?, row.get(1)?)),
    ).unwrap();
    assert_eq!(target.0, "unassessed");
    assert_eq!(target.1, "pending_review");
    let action: Option<String> = fixture.db.connection().query_row(
        "SELECT user_action FROM reasoning_logs WHERE id = ?",
        [&status_id],
        |row| row.get(0),
    ).unwrap();
    assert!(action.is_none());
    assert_eq!(file_stats(&fixture.db), before);
    fixture.db.connection().execute(
        "UPDATE articles SET assessment_status = 'compliant', is_compliant = 1 WHERE id = ?",
        [&fixture.source_id],
    ).unwrap();

    let note_id = Uuid::new_v4().to_string();
    insert_reasoning_log(&fixture.db.connection(), &fixture.log(&note_id, Some(fixture.provenance(json!({}))))).unwrap();
    fixture.db.connection().execute(
        "UPDATE article_evidence SET note = '备注已被更改' WHERE id = ?",
        [&fixture.evidence_id],
    ).unwrap();
    let error = adopt_reasoning_suggestion(&fixture.db.connection(), fixture.db.data_path(), &note_id).unwrap_err();
    assert!(error.to_string().contains("备注已变化"), "{error}");
    let target: (String, String) = fixture.db.connection().query_row(
        "SELECT assessment_status, judgment_method FROM articles WHERE id = ?",
        [&fixture.target_id],
        |row| Ok((row.get(0)?, row.get(1)?)),
    ).unwrap();
    assert_eq!(target.0, "unassessed");
    assert_eq!(target.1, "pending_review");
    let action: Option<String> = fixture.db.connection().query_row(
        "SELECT user_action FROM reasoning_logs WHERE id = ?",
        [&note_id],
        |row| row.get(0),
    ).unwrap();
    assert!(action.is_none());
    assert_eq!(file_stats(&fixture.db), before);
}

#[test]
fn statistics_failure_rolls_back_article_and_audit() {
    let fixture = ReasoningFixture::new();
    let id = Uuid::new_v4().to_string();
    insert_reasoning_log(&fixture.db.connection(), &fixture.log(&id, Some(fixture.provenance(json!({}))))).unwrap();
    fixture.db.connection().execute_batch(
        "CREATE TRIGGER reject_regulation_stats BEFORE UPDATE ON regulation_files
         BEGIN SELECT RAISE(ABORT, 'forced statistics failure'); END;",
    ).unwrap();
    let error = adopt_reasoning_suggestion(&fixture.db.connection(), fixture.db.data_path(), &id).unwrap_err();
    assert!(error.to_string().contains("forced statistics failure"), "{error}");
    let target: (String, String) = fixture.db.connection().query_row(
        "SELECT assessment_status, judgment_method FROM articles WHERE id = ?",
        [&fixture.target_id],
        |row| Ok((row.get(0)?, row.get(1)?)),
    ).unwrap();
    assert_eq!(target.0, "unassessed");
    assert_eq!(target.1, "pending_review");
    let action: Option<String> = fixture.db.connection().query_row(
        "SELECT user_action FROM reasoning_logs WHERE id = ?",
        [&id],
        |row| row.get(0),
    ).unwrap();
    assert!(action.is_none());
}

#[test]
fn embeddings_stay_unavailable_even_when_an_onnx_file_exists() {
    let dir = TempDir::new("embed");
    let path = dir.0.join("model.onnx");
    fs::write(&path, b"onnx").unwrap();
    let mut model = EmbeddingModel::new(&path);
    assert!(!model.init());
    let status = model.status();
    assert!(!status.ready);
    assert!(!status.embedding_available);
    assert!(status.reason.contains("tokenizer"));
    assert!(model.warned);
    for error in [
        model.get_embedding("消防安全").unwrap_err(),
        model.compute_similarity("消防安全", "防火检查").unwrap_err(),
        model.compute_batch_similarity("消防安全", &["防火检查"]).unwrap_err(),
    ] {
        assert_eq!(error.code.as_deref(), Some("MODEL_UNAVAILABLE"));
    }
    let mut missing = EmbeddingModel::new(Path::new("models/all-MiniLM-L6-v2/model.onnx"));
    assert!(!missing.init());
    assert!(missing.status().reason.contains("模型文件未找到"));
    assert!(missing.status().reason.contains("tokenizer"));
}

#[test]
fn future_schema_is_refused() {
    let dir = TempDir::new("schema");
    let db = init_database(&dir.0).unwrap();
    db.connection().execute("UPDATE settings SET value = '14' WHERE key = 'schema_version'", []).unwrap();
    drop(db);
    match init_database(&dir.0) {
        Ok(_) => panic!("高于 schema 13 的库必须被拒绝"),
        Err(error) => {
            assert!(error.to_string().contains("高于当前支持版本 13"));
            assert!(error.to_string().contains("拒绝降级"));
        }
    }
}

struct GenerateFixture {
    _dir: TempDir,
    db: VaultDb,
    target_id: String,
    source_id: String,
    evidence_id: String,
}

impl GenerateFixture {
    fn new() -> Self {
        let (dir, db) = open("generate");
        db.seed_company_profile(&company("company-generate-tests", "生成测试企业"))
            .unwrap();
        let mut regulation = file_row("generate-file");
        regulation.file_name = "消防安全管理规定.pdf".to_string();
        regulation.regulation_name = "消防安全管理规定".to_string();
        insert_regulation_file(&db.connection(), &regulation).unwrap();
        let target_id = Uuid::new_v4().to_string();
        let source_id = Uuid::new_v4().to_string();
        insert_article(
            &db.connection(),
            &article(
                &target_id,
                "generate-file",
                "第三条",
                "消防设施检查",
                "企业应当定期检查消防设施并保存检查记录。",
                IsCompliant::Unassessed,
                JudgmentMethod::PendingReview,
            ),
        )
        .unwrap();
        insert_article(
            &db.connection(),
            &article(
                &source_id,
                "generate-file",
                "第八条",
                "消防设施维护",
                "消防设施应当定期检查，维护记录应当保存。",
                IsCompliant::True,
                JudgmentMethod::Manual,
            ),
        )
        .unwrap();
        let evidence = add_article_evidence(
            &db,
            "company-generate-tests",
            NewArticleEvidence {
                article_id: &target_id,
                file_name: "巡检记录.txt",
                bytes: "巡检发现灭火器压力不足".as_bytes(),
                note: Some("2026年9月巡检发现一处灭火器压力不足，已登记维修。"),
                mime_type: None,
            },
        )
        .unwrap();
        Self {
            _dir: dir,
            db,
            target_id,
            source_id,
            evidence_id: evidence.id,
        }
    }

    fn local_input(&self) -> GenerateReasoningInput {
        GenerateReasoningInput {
            company_id: "company-generate-tests".to_string(),
            article_id: self.target_id.clone(),
            api_enabled: false,
            model_id: None,
            model_response: None,
        }
    }
}

#[test]
fn generating_a_local_suggestion_saves_a_log_without_a_compliance_conclusion() {
    let fixture = GenerateFixture::new();
    let generated =
        generate_reasoning_suggestion(&fixture.db.connection(), &fixture.local_input()).unwrap();
    assert_eq!(generated.conclusion, None);
    assert_eq!(generated.model_used, "local");
    assert_eq!(generated.model_id, "keyword-retrieval-v1");
    assert!(generated.requires_manual_review);
    assert!(generated
        .logic_chain
        .iter()
        .any(|line| line.contains("文本相关度") && line.contains("仅用于检索")));
    let stored = get_reasoning_log_by_id(&fixture.db.connection(), &generated.log_id)
        .unwrap()
        .unwrap();
    assert_eq!(stored.target_article_id, fixture.target_id);
    assert_eq!(stored.user_action, None);
    assert_eq!(stored.conclusion.as_deref(), Some("待人工复核"));
    let provenance = stored.provenance.unwrap();
    assert_eq!(provenance["suggestion"]["conclusion"], json!(null));
    assert_eq!(provenance["citations"][0]["articleId"], fixture.source_id);
    assert!(provenance["citations"][0]["textScore"].as_i64().unwrap() > 0);
    let status: String = fixture
        .db
        .connection()
        .query_row(
            "SELECT assessment_status FROM articles WHERE id = ?",
            [&fixture.target_id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(status, "unassessed");
}

#[test]
fn generating_with_a_model_response_saves_an_adoptable_or_overridable_log() {
    let fixture = GenerateFixture::new();
    let response = json!({
        "candidateConclusion": false,
        "citationArticleIds": [fixture.source_id],
        "evidenceIds": [fixture.evidence_id],
        "logicChain": ["企业记录显示巡检发现缺陷，需核对整改闭环。"],
        "missingInformation": ["需补充维修完成记录。"],
        "recommendedActions": ["核实维修并留存验收记录。"]
    })
    .to_string();
    let generated = generate_reasoning_suggestion(
        &fixture.db.connection(),
        &GenerateReasoningInput {
            company_id: "company-generate-tests".to_string(),
            article_id: fixture.target_id.clone(),
            api_enabled: true,
            model_id: Some("mock-model".to_string()),
            model_response: Some(response),
        },
    )
    .unwrap();
    assert_eq!(generated.conclusion, Some(false));
    assert_eq!(generated.model_used, "api");
    let stored = get_reasoning_log_by_id(&fixture.db.connection(), &generated.log_id)
        .unwrap()
        .unwrap();
    assert_eq!(stored.user_action, None);
    assert_eq!(
        stored.provenance.as_ref().unwrap()["citations"][0]["articleId"],
        fixture.source_id
    );

    let adopted = adopt_reasoning_suggestion(
        fixture.db.connection(),
        fixture.db.data_path(),
        &generated.log_id,
    )
    .unwrap();
    assert_eq!(adopted.is_compliant, IsCompliant::False);

    let override_fixture = GenerateFixture::new();
    let override_response = json!({
        "candidateConclusion": false,
        "citationArticleIds": [override_fixture.source_id],
        "evidenceIds": [override_fixture.evidence_id],
        "logicChain": ["企业记录显示巡检发现缺陷，需核对整改闭环。"],
        "missingInformation": [],
        "recommendedActions": ["核实维修并留存验收记录。"]
    })
    .to_string();
    let pending = generate_reasoning_suggestion(
        &override_fixture.db.connection(),
        &GenerateReasoningInput {
            company_id: "company-generate-tests".to_string(),
            article_id: override_fixture.target_id.clone(),
            api_enabled: true,
            model_id: Some("mock-model".to_string()),
            model_response: Some(override_response),
        },
    )
    .unwrap();
    update_reasoning_log_action(
        &override_fixture.db.connection(),
        &pending.log_id,
        "overridden",
        Some(true),
        Some("现场已完成维修验收"),
    )
    .unwrap();
    let overridden = get_reasoning_log_by_id(&override_fixture.db.connection(), &pending.log_id)
        .unwrap()
        .unwrap();
    assert_eq!(overridden.user_action.as_deref(), Some("overridden"));
    assert_eq!(overridden.override_value, Some(true));
    let status: String = override_fixture
        .db
        .connection()
        .query_row(
            "SELECT assessment_status FROM articles WHERE id = ?",
            [&override_fixture.target_id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(status, "unassessed");
}

#[test]
fn skip_reasoning_suggestion_records_skipped_without_changing_the_article() {
    let fixture = GenerateFixture::new();
    let generated =
        generate_reasoning_suggestion(&fixture.db.connection(), &fixture.local_input()).unwrap();
    skip_reasoning_suggestion(&fixture.db.connection(), &generated.log_id).unwrap();
    let stored = get_reasoning_log_by_id(&fixture.db.connection(), &generated.log_id)
        .unwrap()
        .unwrap();
    assert_eq!(stored.user_action.as_deref(), Some("skipped"));
    let status: String = fixture
        .db
        .connection()
        .query_row(
            "SELECT assessment_status FROM articles WHERE id = ?",
            [&fixture.target_id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(status, "unassessed");
    let again = skip_reasoning_suggestion(&fixture.db.connection(), &generated.log_id).unwrap_err();
    assert!(again.to_string().contains("不能重复跳过"), "{again}");
    let adopt = adopt_reasoning_suggestion(
        fixture.db.connection(),
        fixture.db.data_path(),
        &generated.log_id,
    )
    .unwrap_err();
    assert!(adopt.to_string().contains("已被处理"), "{adopt}");
}

#[test]
fn version_history_refuses_regulation_delete_with_the_original_sentence() {
    let (_dir, db) = open("version-delete");
    insert_regulation_file(&db.connection(), &file_row("history-old")).unwrap();
    insert_regulation_file(&db.connection(), &file_row("history-new")).unwrap();
    insert_article(
        &db.connection(),
        &article(
            "history-old-1",
            "history-old",
            "第一条",
            "旧版",
            "开展设备检修前，应当切断电源。",
            IsCompliant::True,
            JudgmentMethod::Manual,
        ),
    )
    .unwrap();
    db.connection()
        .execute(
            "INSERT INTO regulation_version_members(file_id, series_id, sequence, label)
             VALUES ('history-old', 'series-history', 1, '2022 版'),
                    ('history-new', 'series-history', 2, '2026 版')",
            [],
        )
        .unwrap();
    let error = delete_regulation_file(&db.connection(), "history-old").unwrap_err();
    assert_eq!(error.to_string(), "该法规已纳入版本历史，不能删除。");
    assert_eq!(error.code.as_deref(), Some("INVALID_PARAMS"));
    let kept: i64 = db
        .connection()
        .query_row(
            "SELECT COUNT(*) FROM regulation_files WHERE id = 'history-old'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(kept, 1);
}
