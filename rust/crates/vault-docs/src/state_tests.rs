use super::*;
use crate::import_parse::{DraftMetadata, SourceAnchor, PARSED_DOCUMENT_CHECKPOINT_STAGE};
use std::fs;

const COMPANY: &str = "company-document-tests";

fn pdf_bytes() -> Vec<u8> {
    b"%PDF-1.7\nunit fixture\n".to_vec()
}

fn sample_draft(article_number: &str, content: &str) -> DocumentDraft {
    DocumentDraft {
        metadata: DraftMetadata {
            regulation_name: "测试消防法规".into(),
            publish_org: Some("测试机关".into()),
            publish_date: None,
            effective_date: None,
            source_url: Some("https://example.test/regulation".into()),
        },
        clauses: vec![DraftClause {
            id: Uuid::new_v4().to_string(),
            article_number: article_number.into(),
            title: Some("消防设施管理".into()),
            content: content.into(),
            source_anchor: Some(SourceAnchor::Pdf {
                page_start: 1,
                page_end: 1,
                text_start: 0,
                text_end: content.chars().count(),
            }),
        }],
        parser_version: "test-parser-1".into(),
        warnings: Vec::new(),
    }
}

fn open_store() -> (DocumentStore, PathBuf) {
    let dir = std::env::temp_dir().join(format!("vault-docs-state-{}", Uuid::new_v4()));
    fs::create_dir_all(&dir).unwrap();
    let mut store = DocumentStore::open(&dir).unwrap();
    store.register_company(COMPANY);
    (store, dir)
}

#[test]
fn stores_originals_under_generated_names_and_deduplicates() {
    let (mut store, dir) = open_store();
    let bytes = pdf_bytes();
    let first = store.begin(COMPANY, "消防法规.pdf", &bytes).unwrap();
    let duplicate = store.begin(COMPANY, "renamed.pdf", &bytes).unwrap();
    assert_eq!(duplicate.id, first.id);
    assert_eq!(duplicate.source_hash, sha256_hex(&bytes));
    assert_eq!(duplicate.file_name, "消防法规.pdf");
    let names = fs::read_dir(dir.join("originals"))
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect::<Vec<_>>();
    assert_eq!(names.len(), 1);
    assert!(regex::Regex::new(r"^[0-9a-f-]{36}\.pdf$")
        .unwrap()
        .is_match(&names[0]));
    assert_eq!(
        fs::read(dir.join("originals").join(&names[0])).unwrap(),
        bytes
    );
    let original = store.original(COMPANY, "job", &first.id).unwrap();
    assert_eq!(original.source_hash, first.source_hash);
    assert_eq!(original.job_id, first.id);

    store
        .jobs
        .iter_mut()
        .find(|job| job.id == first.id)
        .unwrap()
        .storage_name = "../../outside.pdf".into();
    let error = store.original(COMPANY, "job", &first.id).unwrap_err();
    assert!(error.message.contains("资产索引无效"), "{}", error.message);
    let error = store.begin(COMPANY, "wrong.docx", &bytes).unwrap_err();
    assert!(error.message.contains("签名无效"), "{}", error.message);
    let error = store
        .begin(COMPANY, r"..\..\outside.pdf", &bytes)
        .unwrap_err();
    assert!(
        error.message.contains("文件名不得包含路径"),
        "{}",
        error.message
    );
    let _ = fs::remove_dir_all(dir);
}

#[test]
fn keeps_unconfirmed_drafts_out_of_formal_tables_and_commits_once() {
    let (mut store, dir) = open_store();
    let job = store.begin(COMPANY, "消防法规.pdf", &pdf_bytes()).unwrap();
    store
        .update_progress(COMPANY, &job.id, job.attempt, 0.5, Some("extracting"))
        .unwrap();
    let incomplete = DocumentDraft {
        metadata: DraftMetadata {
            regulation_name: "测试消防法规".into(),
            publish_org: None,
            publish_date: None,
            effective_date: None,
            source_url: None,
        },
        clauses: vec![DraftClause {
            id: Uuid::new_v4().to_string(),
            article_number: String::new(),
            title: None,
            content: String::new(),
            source_anchor: None,
        }],
        parser_version: "test-parser-1".into(),
        warnings: Vec::new(),
    };
    let review = store
        .save_draft(COMPANY, &job.id, job.attempt, incomplete.clone())
        .unwrap();
    assert_eq!(review.status, ImportStatus::NeedsReview);
    let listed = store.list(COMPANY).unwrap();
    assert!(listed[0].draft.is_none());
    assert!(listed[0].checkpoints.is_none());
    assert_eq!(store.get(COMPANY, &job.id).unwrap().draft, Some(incomplete));
    assert_eq!(store.regulation_count(), 0);
    assert_eq!(store.article_count(), 0);
    let error = store
        .commit(COMPANY, &job.id, job.attempt, None)
        .unwrap_err();
    assert!(error.message.contains("编号不能为空"), "{}", error.message);
    assert_eq!(
        store.get(COMPANY, &job.id).unwrap().status,
        ImportStatus::NeedsReview
    );

    let complete = sample_draft("第一条", "消防设施应当保持完好。");
    let committed = store
        .commit(COMPANY, &job.id, job.attempt, Some(complete.clone()))
        .unwrap();
    let repeated = store.commit(COMPANY, &job.id, job.attempt, None).unwrap();
    assert_eq!(committed.job.status, ImportStatus::Completed);
    assert_eq!(
        committed.file.source_url.as_deref(),
        Some("https://example.test/regulation")
    );
    assert_eq!(repeated.file.id, committed.file.id);
    assert_eq!(store.regulation_count(), 1);
    assert_eq!(store.article_count(), 1);
    assert_eq!(
        store.articles()[0].source_anchor,
        complete.clauses[0].source_anchor
    );
    let by_regulation = store
        .original(COMPANY, "regulation", &committed.file.id)
        .unwrap();
    assert_eq!(by_regulation.source_hash, job.source_hash);
    assert_eq!(by_regulation.job_id, job.id);
    let _ = fs::remove_dir_all(dir);
}

#[test]
fn reopens_a_deleted_completed_import_and_rejects_old_attempts() {
    let (mut store, dir) = open_store();
    let source = "消防设施应当保持完好并记录检查结果。";
    let imported = sample_draft("第一条", source);
    let job = store.begin(COMPANY, "消防法规.pdf", &pdf_bytes()).unwrap();
    store.save_checkpoint(COMPANY, &job.id, job.attempt, PARSED_DOCUMENT_CHECKPOINT_STAGE, Some(serde_json::json!({
        "version": 1, "parserVersion": "test-parser-1", "normalizedText": source,
        "blocks": [{ "kind": "pdf", "page": 1, "textStart": 0, "textEnd": source.chars().count() }]
    })), true).unwrap();
    store
        .save_draft(COMPANY, &job.id, job.attempt, imported.clone())
        .unwrap();
    let first = store.commit(COMPANY, &job.id, job.attempt, None).unwrap();
    assert_eq!(first.job.status, ImportStatus::Completed);
    assert_eq!(store.regulation_count(), 1);
    let duplicate = store.begin(COMPANY, "renamed.pdf", &pdf_bytes()).unwrap();
    assert_eq!(duplicate.id, job.id);
    assert_eq!(duplicate.status, ImportStatus::Completed);
    assert_eq!(duplicate.attempt, job.attempt);
    assert_eq!(
        duplicate.regulation_file_id.as_deref(),
        Some(first.file.id.as_str())
    );

    store.delete_regulation(&first.file.id);
    assert_eq!(store.regulation_count(), 0);
    let summary = &store.list(COMPANY).unwrap()[0];
    assert_eq!(summary.status, ImportStatus::NeedsReview);
    assert_eq!(summary.attempt, job.attempt + 1);
    assert!(summary.regulation_file_id.is_none());
    assert!(summary.draft.is_none());

    let uploaded = store
        .begin(COMPANY, "消防法规-重传.pdf", &pdf_bytes())
        .unwrap();
    assert_eq!(uploaded.id, job.id);
    assert_eq!(uploaded.status, ImportStatus::NeedsReview);
    assert_eq!(uploaded.attempt, job.attempt + 1);
    assert_eq!(uploaded.draft, Some(imported));
    assert!(uploaded
        .checkpoints
        .unwrap()
        .iter()
        .any(
            |checkpoint| checkpoint.stage == PARSED_DOCUMENT_CHECKPOINT_STAGE
                && checkpoint.completed
        ));
    let retained = store.original(COMPANY, "job", &job.id).unwrap();
    assert_eq!(retained.bytes, pdf_bytes());
    assert!(store
        .commit(COMPANY, &job.id, job.attempt, None)
        .unwrap_err()
        .message
        .contains("尝试次数已变化"));
    assert!(store
        .save_draft(
            COMPANY,
            &job.id,
            job.attempt,
            sample_draft("第一条", source)
        )
        .unwrap_err()
        .message
        .contains("尝试次数已变化"));
    let second = store
        .commit(COMPANY, &job.id, uploaded.attempt, None)
        .unwrap();
    assert_eq!(second.job.status, ImportStatus::Completed);
    assert_ne!(second.file.id, first.file.id);
    assert_eq!(second.job.source_hash, job.source_hash);
    assert_eq!(store.regulation_count(), 1);
    assert_eq!(store.article_count(), 1);
    let again = store
        .begin(COMPANY, "renamed-again.pdf", &pdf_bytes())
        .unwrap();
    assert_eq!(again.status, ImportStatus::Completed);
    assert_eq!(again.attempt, uploaded.attempt);
    assert_eq!(
        again.regulation_file_id.as_deref(),
        Some(second.file.id.as_str())
    );
    let _ = fs::remove_dir_all(dir);
}

#[test]
fn repairs_an_orphan_completed_job_left_by_set_null() {
    let (mut store, dir) = open_store();
    let parsed = "消防设施应保持完好。";
    let job = store.begin(COMPANY, "消防法规.pdf", &pdf_bytes()).unwrap();
    store.save_checkpoint(COMPANY, &job.id, 1, PARSED_DOCUMENT_CHECKPOINT_STAGE, Some(serde_json::json!({
        "version": 1, "parserVersion": "test-parser-1", "normalizedText": parsed,
        "blocks": [{ "kind": "pdf", "page": 1, "textStart": 0, "textEnd": parsed.chars().count() }]
    })), true).unwrap();
    let saved = sample_draft("第一条", parsed);
    store
        .save_draft(COMPANY, &job.id, 1, saved.clone())
        .unwrap();
    let committed = store.commit(COMPANY, &job.id, 1, None).unwrap();
    store.detach_regulation(&committed.file.id);
    assert_eq!(
        store
            .jobs
            .iter()
            .find(|row| row.id == job.id)
            .unwrap()
            .status,
        ImportStatus::Completed
    );
    assert!(store
        .jobs
        .iter()
        .find(|row| row.id == job.id)
        .unwrap()
        .regulation_file_id
        .is_none());
    let summary = &store.list(COMPANY).unwrap()[0];
    assert_eq!(summary.status, ImportStatus::NeedsReview);
    assert_eq!(summary.attempt, 2);
    assert!(summary.regulation_file_id.is_none());
    let again = store
        .begin(COMPANY, "same-bytes.pdf", &pdf_bytes())
        .unwrap();
    assert_eq!(again.id, job.id);
    assert_eq!(again.status, ImportStatus::NeedsReview);
    assert_eq!(again.attempt, 2);
    assert_eq!(again.draft, Some(saved));
    let retried = store.retry(COMPANY, &job.id).unwrap();
    assert_eq!(retried.status, ImportStatus::NeedsReview);
    assert_eq!(retried.attempt, 2);
    assert!(store
        .commit(COMPANY, &job.id, 1, None)
        .unwrap_err()
        .message
        .contains("尝试次数已变化"));
    let recommitted = store.commit(COMPANY, &job.id, 2, None).unwrap();
    assert_eq!(recommitted.job.status, ImportStatus::Completed);
    assert_eq!(recommitted.job.source_hash, job.source_hash);
    assert_eq!(store.regulation_count(), 1);
    let _ = fs::remove_dir_all(dir);
}

#[test]
fn recovers_interrupted_work_and_preserves_completed_checkpoints() {
    let (mut store, dir) = open_store();
    let job = store.begin(COMPANY, "消防法规.pdf", &pdf_bytes()).unwrap();
    store
        .save_checkpoint(
            COMPANY,
            &job.id,
            1,
            "extract",
            Some(serde_json::json!({"text": "保留"})),
            true,
        )
        .unwrap();
    store
        .save_checkpoint(
            COMPANY,
            &job.id,
            1,
            "classify",
            Some(serde_json::json!({"partial": true})),
            false,
        )
        .unwrap();
    store
        .update_progress(COMPANY, &job.id, 1, 0.4, Some("extract"))
        .unwrap();
    assert_eq!(store.recover_interrupted(), 1);
    assert_eq!(
        store.get(COMPANY, &job.id).unwrap().status,
        ImportStatus::Interrupted
    );
    let retried = store.retry(COMPANY, &job.id).unwrap();
    assert_eq!(retried.attempt, 2);
    assert_eq!(retried.status, ImportStatus::Pending);
    assert_eq!(
        retried
            .checkpoints
            .unwrap()
            .iter()
            .map(|checkpoint| checkpoint.stage.as_str())
            .collect::<Vec<_>>(),
        vec!["extract"]
    );
    assert!(store
        .update_progress(COMPANY, &job.id, 1, 0.9, Some("late-result"))
        .unwrap_err()
        .message
        .contains("尝试次数已变化"));
    store
        .save_draft(
            COMPANY,
            &job.id,
            2,
            sample_draft("第一条", "消防设施应当保持完好。"),
        )
        .unwrap();
    let review = store.get(COMPANY, &job.id).unwrap();
    let preserved = store.retry(COMPANY, &job.id).unwrap();
    assert_eq!(preserved.status, ImportStatus::NeedsReview);
    assert_eq!(preserved.attempt, review.attempt);
    assert_eq!(preserved.draft, review.draft);
    let _ = fs::remove_dir_all(dir);
}

#[test]
fn rejects_late_cancelled_saves_and_rolls_back_a_failed_commit() {
    let (mut store, dir) = open_store();
    let job = store.begin(COMPANY, "消防法规.pdf", &pdf_bytes()).unwrap();
    store.cancel(COMPANY, &job.id).unwrap();
    assert!(store
        .save_draft(
            COMPANY,
            &job.id,
            1,
            sample_draft("第一条", "消防设施应当保持完好。")
        )
        .unwrap_err()
        .message
        .contains("状态不允许"));
    assert_eq!(store.regulation_count(), 0);
    let retried = store.retry(COMPANY, &job.id).unwrap();
    assert_eq!(retried.attempt, 2);
    assert!(store
        .save_checkpoint(
            COMPANY,
            &job.id,
            1,
            "late",
            Some(serde_json::json!({})),
            false
        )
        .unwrap_err()
        .message
        .contains("尝试次数已变化"));
    let parsed = serde_json::json!({
        "version": 1,
        "parserVersion": "test-parser-1",
        "normalizedText": "消防设施应当保持完好。",
        "blocks": [{ "kind": "pdf", "page": 1, "textStart": 0, "textEnd": 11 }]
    });
    assert!(crate::checkpoint_value_is_valid(&parsed));
    assert!(!crate::checkpoint_value_is_valid(&serde_json::json!({
        "version": 1, "parserVersion": "test-parser-1", "normalizedText": "消防设施应当保持完好。",
        "blocks": [{ "kind": "docx", "paragraph": 2, "textStart": 0, "textEnd": 99 }]
    })));
    store
        .save_checkpoint(
            COMPANY,
            &job.id,
            2,
            PARSED_DOCUMENT_CHECKPOINT_STAGE,
            Some(parsed),
            true,
        )
        .unwrap();
    store
        .save_draft(
            COMPANY,
            &job.id,
            retried.attempt,
            sample_draft("第一条", "消防设施应当保持完好。"),
        )
        .unwrap();
    store.commit_fault = Some("fixture failure".into());
    let error = store
        .commit(COMPANY, &job.id, retried.attempt, None)
        .unwrap_err();
    assert!(
        error.message.contains("fixture failure"),
        "{}",
        error.message
    );
    assert_eq!(store.regulation_count(), 0);
    assert_eq!(store.article_count(), 0);
    let failed = store.get(COMPANY, &job.id).unwrap();
    assert_eq!(failed.status, ImportStatus::Failed);
    assert_eq!(failed.draft.unwrap().clauses.len(), 1);
    let second = store.retry(COMPANY, &job.id).unwrap();
    assert_eq!(second.attempt, 3);
    assert_eq!(second.status, ImportStatus::NeedsReview);
    assert_eq!(second.draft.unwrap().clauses.len(), 1);
    assert_eq!(
        store.commit(COMPANY, &job.id, 3, None).unwrap().job.status,
        ImportStatus::Completed
    );
    assert_eq!(store.regulation_count(), 1);
    let _ = fs::remove_dir_all(dir);
}

#[test]
fn rejects_non_json_checkpoint_values_without_mutating_the_task() {
    let (mut store, dir) = open_store();
    let job = store.begin(COMPANY, "消防法规.pdf", &pdf_bytes()).unwrap();
    let error = store
        .save_checkpoint(COMPANY, &job.id, job.attempt, "undefined", None, false)
        .unwrap_err();
    assert!(error.message.contains("可序列化 JSON"), "{}", error.message);
    assert_eq!(
        store.get(COMPANY, &job.id).unwrap().status,
        ImportStatus::Pending
    );
    assert_eq!(store.checkpoint_count(), 0);
    let _ = fs::remove_dir_all(dir);
}

#[test]
fn completed_checkpoint_value_stays_when_a_later_write_is_incomplete() {
    let (mut store, dir) = open_store();
    let job = store.begin(COMPANY, "消防法规.pdf", &pdf_bytes()).unwrap();
    store
        .save_checkpoint(
            COMPANY,
            &job.id,
            1,
            "extract",
            Some(serde_json::json!({"text": "保留"})),
            true,
        )
        .unwrap();
    store
        .save_checkpoint(
            COMPANY,
            &job.id,
            1,
            "extract",
            Some(serde_json::json!({"text": "覆盖"})),
            false,
        )
        .unwrap();
    let checkpoint = store
        .get(COMPANY, &job.id)
        .unwrap()
        .checkpoints
        .unwrap()
        .remove(0);
    assert!(checkpoint.completed);
    assert_eq!(checkpoint.value["text"], "保留");
    let _ = fs::remove_dir_all(dir);
}
