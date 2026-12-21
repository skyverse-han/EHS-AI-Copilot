//! 金样来自现有 Vitest：`documentImportParser.test.ts`、`source-span.test.ts`、
//! `ocr-processor-abort.test.ts` 里能在库边界表达的输入输出。期望值不改。

use std::fs;
use std::sync::atomic::{AtomicUsize, Ordering};
use vault_docs::{
    create_document_import_parse_result, extract_metadata, parse_document_import_bytes,
    parse_docx_bytes, parse_docx_raw, parse_pdf_pages, simple_docx, simple_pdf, validate_ocr_image,
    verify_ocr_sources, AbortFlag, ArticleIdentifier, DocumentStore, ExtractedMetadata, FileType,
    ImportStatus, OcrGate, ParseError, PdfPageInput, PdfParseHooks, PdfTextItem, SourceAnchor,
    SourceTextBlock, TesseractCli, DOCUMENT_IMPORT_PARSER_VERSION,
};

fn metadata() -> ExtractedMetadata {
    ExtractedMetadata {
        regulation_name: "测试法规".into(),
        publish_org: "测试机构".into(),
        publish_date: "2026-01-01".into(),
        effective_date: "2026-02-01".into(),
    }
}

fn parsed(text: &str, blocks: Vec<SourceTextBlock>) -> vault_docs::ParseResult {
    vault_docs::ParseResult {
        text: text.into(),
        metadata: metadata(),
        is_scanned: None,
        source_blocks: blocks,
        warnings: Vec::new(),
    }
}

fn char_index(text: &str, needle: &str) -> usize {
    let byte = text
        .find(needle)
        .unwrap_or_else(|| panic!("missing {needle}"));
    text[..byte].chars().count()
}

fn char_slice(text: &str, start: usize, end: usize) -> String {
    text.chars()
        .skip(start)
        .take(end.saturating_sub(start))
        .collect()
}

fn contents(result: &vault_docs::DocumentImportParseResult) -> Vec<String> {
    result
        .draft
        .clauses
        .iter()
        .map(|clause| clause.content.clone())
        .collect()
}

fn numbers(result: &vault_docs::DocumentImportParseResult) -> Vec<String> {
    result
        .draft
        .clauses
        .iter()
        .map(|clause| clause.article_number.clone())
        .collect()
}

#[test]
fn uses_a_confirmed_pdf_article_sequence() {
    let text = "目录\n第一章 总则\n第一条 …… 1\n第二条 …… 2\n第三条 …… 3\n第一章 总则\n第一条 为了加强管理。\n（一）第一项；\n（二）第二项。\n参照第九十条规定办理。\n1. 保留列举\n第二条 生产经营单位\n应当履行职责。\n本条规定适用于第二章规定的情形。\n第二章\n生产经营单位的安全生产保障\n第三条 继续履行义务。\n第四条 最后一项内容。  \n";
    let result = create_document_import_parse_result(
        "structured.pdf",
        &parsed(text, Vec::new()),
        DOCUMENT_IMPORT_PARSER_VERSION,
    )
    .unwrap();
    assert_eq!(result.draft.parser_version, "renderer-import-v4");
    assert_eq!(result.checkpoint.normalized_text, text);
    assert_eq!(
        numbers(&result),
        vec!["第一条", "第二条", "第三条", "第四条"]
    );
    assert_eq!(
        result.draft.clauses[0].content,
        "为了加强管理。\n（一）第一项；\n（二）第二项。\n参照第九十条规定办理。\n1. 保留列举"
    );
    assert_eq!(
        result.draft.clauses[1].content,
        "生产经营单位\n应当履行职责。\n本条规定适用于第二章规定的情形。"
    );
    assert_eq!(result.draft.clauses[3].content, "最后一项内容。");
}

#[test]
fn ends_the_source_span_before_a_following_page_chapter_title() {
    let text = "第一条 第一条正文。\n第二条 第二条正文。\n\n第二章 管理保障\n第三条 第三条正文。\n第四条 最后正文。";
    let second_end = char_index(text, "\n\n");
    let chapter_start = char_index(text, "第二章");
    let result = create_document_import_parse_result(
        "chapter.pdf",
        &parsed(
            text,
            vec![
                SourceTextBlock::Pdf {
                    page: 1,
                    text_start: 0,
                    text_end: chapter_start,
                },
                SourceTextBlock::Pdf {
                    page: 2,
                    text_start: chapter_start,
                    text_end: text.chars().count(),
                },
            ],
        ),
        DOCUMENT_IMPORT_PARSER_VERSION,
    )
    .unwrap();
    let second = char_index(text, "第二条");
    assert_eq!(
        result.draft.clauses[1].source_anchor,
        Some(SourceAnchor::Pdf {
            page_start: 1,
            page_end: 1,
            text_start: second,
            text_end: second_end
        })
    );
    let anchor = result.draft.clauses[1].source_anchor.as_ref().unwrap();
    let (start, end) = match anchor {
        SourceAnchor::Pdf {
            text_start,
            text_end,
            ..
        } => (*text_start, *text_end),
        _ => panic!("pdf anchor"),
    };
    assert_eq!(char_slice(text, start, end), "第二条 第二条正文。");
    assert!(matches!(
        result.draft.clauses[2].source_anchor,
        Some(SourceAnchor::Pdf {
            page_start: 2,
            page_end: 2,
            ..
        })
    ));
}

#[test]
fn handles_a_chapter_heading_on_the_article_line() {
    let text = "第一条 第一条正文。 第二章 安全管理\n第二条 第二条正文。\n第三章 法律责任 第三条 第三条正文。";
    let result = create_document_import_parse_result(
        "inline-chapter.pdf",
        &parsed(text, Vec::new()),
        DOCUMENT_IMPORT_PARSER_VERSION,
    )
    .unwrap();
    assert_eq!(
        contents(&result),
        vec!["第一条正文。", "第二条正文。", "第三条正文。"]
    );
}

#[test]
fn supports_excerpts_and_a_missing_article_number() {
    let text = "第十条 第十条正文。\n第十一条 第十一条正文。\n第十二条 第十二条正文。\n第十五条 节选省略两条后的正文。";
    let result = create_document_import_parse_result(
        "excerpt.pdf",
        &parsed(text, Vec::new()),
        DOCUMENT_IMPORT_PARSER_VERSION,
    )
    .unwrap();
    assert_eq!(
        numbers(&result),
        vec!["第十条", "第十一条", "第十二条", "第十五条"]
    );
}

#[test]
fn prefers_actual_body_over_a_plain_contents_list() {
    let text = "目录\n第一条 立法目的\n第二条 适用范围\n第三条 安全责任\n第一章 总则\n第一条\n为了加强安全管理，制定本法。\n第二条 本法适用于生产经营单位。\n第三条 单位应当承担责任。";
    let result = create_document_import_parse_result(
        "plain-contents.pdf",
        &parsed(text, Vec::new()),
        DOCUMENT_IMPORT_PARSER_VERSION,
    )
    .unwrap();
    assert_eq!(
        contents(&result),
        vec![
            "为了加强安全管理，制定本法。",
            "本法适用于生产经营单位。",
            "单位应当承担责任。"
        ]
    );
}

#[test]
fn retains_legacy_behavior_for_old_versions_docx_and_single_articles() {
    let text = "第一条 主要内容。\n（一）第一项内容。\n第二条 次要内容。\n第三条 最后内容。";
    let current = create_document_import_parse_result(
        "new.pdf",
        &parsed(text, Vec::new()),
        DOCUMENT_IMPORT_PARSER_VERSION,
    )
    .unwrap();
    let legacy = create_document_import_parse_result(
        "old.pdf",
        &parsed(text, Vec::new()),
        "renderer-import-v3",
    )
    .unwrap();
    let docx = create_document_import_parse_result(
        "new.docx",
        &parsed(text, Vec::new()),
        DOCUMENT_IMPORT_PARSER_VERSION,
    )
    .unwrap();
    assert_eq!(current.draft.clauses.len(), 3);
    let project = |result: &vault_docs::DocumentImportParseResult| {
        result
            .draft
            .clauses
            .iter()
            .map(|clause| (clause.article_number.clone(), clause.content.clone()))
            .collect::<Vec<_>>()
    };
    assert_eq!(project(&legacy), project(&docx));
    assert_eq!(legacy.checkpoint.parser_version, "renderer-import-v3");
    let single_text = "第一条 主要内容。（一）第一项内容。";
    let single = create_document_import_parse_result(
        "single.pdf",
        &parsed(single_text, Vec::new()),
        DOCUMENT_IMPORT_PARSER_VERSION,
    )
    .unwrap();
    let single_legacy = create_document_import_parse_result(
        "single.pdf",
        &parsed(single_text, Vec::new()),
        "renderer-import-v3",
    )
    .unwrap();
    assert_eq!(project(&single), project(&single_legacy));
}

#[test]
fn keeps_repeated_text_tied_to_its_original_pdf_page() {
    let text = "第一条 重复文本内容。\n\n第二条 重复文本内容。";
    let page_break = char_index(text, "\n\n");
    let _second_start = char_index(text, "第二条");
    let result = create_document_import_parse_result(
        "test.pdf",
        &parsed(
            text,
            vec![
                SourceTextBlock::Pdf {
                    page: 1,
                    text_start: 0,
                    text_end: page_break,
                },
                SourceTextBlock::Pdf {
                    page: 2,
                    text_start: page_break + 2,
                    text_end: text.chars().count(),
                },
            ],
        ),
        DOCUMENT_IMPORT_PARSER_VERSION,
    )
    .unwrap();
    assert_eq!(result.draft.clauses.len(), 2);
    assert!(matches!(
        result.draft.clauses[0].source_anchor,
        Some(SourceAnchor::Pdf {
            page_start: 1,
            page_end: 1,
            ..
        })
    ));
    assert!(matches!(
        result.draft.clauses[1].source_anchor,
        Some(SourceAnchor::Pdf {
            page_start: 2,
            page_end: 2,
            ..
        })
    ));
    let first = result.draft.clauses[0].source_anchor.as_ref().unwrap();
    let second = result.draft.clauses[1].source_anchor.as_ref().unwrap();
    let slice = |anchor: &SourceAnchor| match anchor {
        SourceAnchor::Pdf {
            text_start,
            text_end,
            ..
        } => char_slice(text, *text_start, *text_end),
        _ => panic!("pdf"),
    };
    assert!(slice(first).contains("第一条"));
    assert!(slice(second).contains("第二条"));
}

#[test]
fn maps_a_clause_continuing_across_pdf_pages() {
    let text = "第一条 这一条跨页继续\n\n续页内容结束。\n\n第二条 下一项内容。";
    let split = char_index(text, "\n\n");
    let second_split =
        split + 2 + char_index(&char_slice(text, split + 2, text.chars().count()), "\n\n");
    let result = create_document_import_parse_result(
        "cross.pdf",
        &parsed(
            text,
            vec![
                SourceTextBlock::Pdf {
                    page: 1,
                    text_start: 0,
                    text_end: split,
                },
                SourceTextBlock::Pdf {
                    page: 2,
                    text_start: split + 2,
                    text_end: second_split,
                },
                SourceTextBlock::Pdf {
                    page: 3,
                    text_start: second_split + 2,
                    text_end: text.chars().count(),
                },
            ],
        ),
        DOCUMENT_IMPORT_PARSER_VERSION,
    )
    .unwrap();
    assert!(matches!(
        result.draft.clauses[0].source_anchor,
        Some(SourceAnchor::Pdf {
            page_start: 1,
            page_end: 2,
            ..
        })
    ));
}

#[test]
fn preserves_one_based_docx_paragraph_numbers_across_empty_paragraphs() {
    let text = "第一条 DOCX 条款内容\n\n第二条 下一段内容";
    let second_start = char_index(text, "第二条");
    let result = create_document_import_parse_result(
        "test.docx",
        &parsed(
            text,
            vec![
                SourceTextBlock::Docx {
                    paragraph: 1,
                    text_start: 0,
                    text_end: "第一条 DOCX 条款内容".chars().count(),
                },
                SourceTextBlock::Docx {
                    paragraph: 3,
                    text_start: second_start,
                    text_end: text.chars().count(),
                },
            ],
        ),
        DOCUMENT_IMPORT_PARSER_VERSION,
    )
    .unwrap();
    assert!(matches!(
        result.draft.clauses[0].source_anchor,
        Some(SourceAnchor::Docx {
            paragraph_start: 1,
            paragraph_end: 1,
            ..
        })
    ));
    assert!(matches!(
        result.draft.clauses[1].source_anchor,
        Some(SourceAnchor::Docx {
            paragraph_start: 3,
            paragraph_end: 3,
            ..
        })
    ));
}

#[test]
fn does_not_invent_anchors_without_a_source_map() {
    let result = create_document_import_parse_result(
        "manual.docx",
        &parsed("第一条 只有文本，没有来源映射。", Vec::new()),
        DOCUMENT_IMPORT_PARSER_VERSION,
    )
    .unwrap();
    assert!(result.draft.clauses[0].source_anchor.is_none());
    assert!(result
        .draft
        .warnings
        .iter()
        .any(|warning| warning.contains("定位不可用")));
}

#[test]
fn stops_before_parsing_when_the_abort_flag_is_already_set() {
    let abort = AbortFlag::new();
    abort.abort();
    let error = parse_document_import_bytes("manual.docx", b"content", Some(&abort)).unwrap_err();
    assert!(error.is_abort());
}

fn page(text: &str) -> PdfPageInput {
    PdfPageInput {
        items: vec![PdfTextItem {
            text: text.into(),
            transform: [1.0, 0.0, 0.0, 1.0, 0.0, 700.0],
            width: text.chars().count() as f64 * 10.0,
            height: 10.0,
        }],
        width: 600.0,
    }
}

#[test]
fn removes_matching_ocr_titles_only_at_page_starts() {
    let calls = AtomicUsize::new(0);
    let mut responses = vec![
        "设备安全检修规程\n第一条 制定检修计划。".to_string(),
        "设 备 安 全 检 修 规 程\n第二条 留存记录，并遵守\n设备安全检修规程".to_string(),
        "设备安全检修规程\n中规定的复查程序。\n第三条 发现异常及时报告。".to_string(),
    ];
    let mut destroyed = false;
    let parsed = parse_pdf_pages(
        "scan.pdf",
        "%PDF-test".len(),
        b"%PDF-test",
        &[page(""), page(""), page("")],
        PdfParseHooks {
            on_page: Some(&mut |_| {}),
            on_destroy: Some(&mut || destroyed = true),
            on_progress: None,
            abort: None,
            ocr: Some(&mut |_| {
                calls.fetch_add(1, Ordering::SeqCst);
                Ok(responses.remove(0))
            }),
        },
    )
    .unwrap();
    let result =
        create_document_import_parse_result("scan.pdf", &parsed, DOCUMENT_IMPORT_PARSER_VERSION)
            .unwrap();
    assert_eq!(result.draft.metadata.regulation_name, "设备安全检修规程");
    let pages = result
        .draft
        .clauses
        .iter()
        .map(|clause| match clause.source_anchor {
            Some(SourceAnchor::Pdf {
                page_start,
                page_end,
                ..
            }) => (page_start, page_end),
            _ => panic!("missing pdf anchor"),
        })
        .collect::<Vec<_>>();
    assert_eq!(pages, vec![(1, 1), (2, 3), (3, 3)]);
    assert_eq!(result.draft.clauses[0].content, "制定检修计划。");
    assert_eq!(
        result.draft.clauses[1].content,
        "留存记录，并遵守\n设备安全检修规程\n\n中规定的复查程序。"
    );
    let SourceTextBlock::Pdf {
        text_start,
        text_end,
        ..
    } = parsed.source_blocks[1]
    else {
        panic!("page")
    };
    let start = parsed
        .text
        .char_indices()
        .nth(text_start)
        .map(|(byte, _)| byte)
        .unwrap_or(parsed.text.len());
    let end = parsed
        .text
        .char_indices()
        .nth(text_end)
        .map(|(byte, _)| byte)
        .unwrap_or(parsed.text.len());
    assert!(parsed.text[start..end].starts_with("第二条"));
    assert!(result
        .draft
        .warnings
        .iter()
        .any(|warning| warning == "第 2、3 页已略去与首页相同的重复标题，可打开原页核对。"));
    assert!(destroyed);
}

#[test]
fn keeps_identical_ocr_leading_lines_that_are_article_headings() {
    let mut responses = vec![
        "第一条 安全检修规程\n必须先断电。".to_string(),
        "第一条 安全检修规程\n必须留存记录。".to_string(),
    ];
    let parsed = parse_pdf_pages(
        "scan.pdf",
        "%PDF-test".len(),
        b"%PDF-test",
        &[page(""), page("")],
        PdfParseHooks {
            on_page: None,
            on_destroy: None,
            on_progress: None,
            abort: None,
            ocr: Some(&mut |_| Ok(responses.remove(0))),
        },
    )
    .unwrap();
    assert_eq!(parsed.text.matches("第一条安全检修规程").count(), 2);
    assert!(!parsed
        .warnings
        .iter()
        .any(|warning| warning.contains("重复标题")));
}

#[test]
fn maps_duplicate_clause_text_to_the_actual_cross_page_range() {
    let page_one = format!("第一条 共同要求{}", "正文内容。".repeat(20));
    let page_two = format!(
        "续页共同要求{}\n第二条 {}",
        "正文内容。".repeat(5),
        "另一条要求。".repeat(12)
    );
    let mut fetches = 0;
    let mut destroyed = 0;
    let parsed = parse_pdf_pages(
        "source.PDF",
        "%PDF-test".len(),
        b"%PDF-test",
        &[page(&page_one), page(&page_two)],
        PdfParseHooks {
            on_page: Some(&mut |_| fetches += 1),
            on_destroy: Some(&mut || destroyed += 1),
            on_progress: None,
            abort: None,
            ocr: None,
        },
    )
    .unwrap();
    let articles = ArticleIdentifier::new().identify_with_spans(&parsed.text, Default::default());
    assert_eq!(parsed.source_blocks.len(), 2);
    assert!(matches!(
        parsed.source_blocks[0],
        SourceTextBlock::Pdf {
            page: 1,
            text_start: 0,
            ..
        }
    ));
    let (first_end, second_start) = match (&parsed.source_blocks[0], &parsed.source_blocks[1]) {
        (SourceTextBlock::Pdf { text_end, .. }, SourceTextBlock::Pdf { text_start, .. }) => {
            (*text_end, *text_start)
        }
        _ => panic!("blocks"),
    };
    assert!(second_start > first_end);
    assert_eq!(articles.len(), 2);
    assert_eq!(articles[0].text_start, 0);
    let pages = parsed
        .source_blocks
        .iter()
        .filter(|block| match block {
            SourceTextBlock::Pdf {
                text_start,
                text_end,
                ..
            } => *text_start < articles[0].text_end && *text_end > articles[0].text_start,
            _ => false,
        })
        .map(|block| match block {
            SourceTextBlock::Pdf { page, .. } => *page,
            _ => 0,
        })
        .collect::<Vec<_>>();
    assert_eq!(pages, vec![1, 2]);
    let start = parsed
        .text
        .char_indices()
        .nth(articles[0].text_start)
        .map(|(byte, _)| byte)
        .unwrap();
    let end = parsed
        .text
        .char_indices()
        .nth(articles[0].text_end)
        .map(|(byte, _)| byte)
        .unwrap_or(parsed.text.len());
    assert!(parsed.text[start..end].contains("续页共同要求"));
    assert_eq!(destroyed, 1);
    assert_eq!(fetches, 2);
}

#[test]
fn uses_mammoth_paragraph_boundaries() {
    let raw = format!(
        "第一条 {}\n\n第二条 {}",
        "首段内容。".repeat(8),
        "次段内容。".repeat(8)
    );
    let parsed = parse_docx_raw("law.DOCX", &raw, None, None).unwrap();
    let paragraphs = parsed
        .source_blocks
        .iter()
        .map(|block| match block {
            SourceTextBlock::Docx { paragraph, .. } => *paragraph,
            _ => 0,
        })
        .collect::<Vec<_>>();
    assert_eq!(paragraphs, vec![1, 3]);
    let articles = ArticleIdentifier::new().identify_with_spans(&parsed.text, Default::default());
    assert_eq!(articles.len(), 2);
    let SourceTextBlock::Docx {
        text_start,
        text_end,
        ..
    } = parsed.source_blocks[1]
    else {
        panic!("docx")
    };
    let start = parsed
        .text
        .char_indices()
        .nth(text_start)
        .map(|(byte, _)| byte)
        .unwrap();
    let end = parsed
        .text
        .char_indices()
        .nth(text_end)
        .map(|(byte, _)| byte)
        .unwrap_or(parsed.text.len());
    assert!(parsed.text[start..end].contains("第二条"));
}

#[test]
fn stops_before_loading_another_pdf_page_after_cancellation() {
    let abort = AbortFlag::new();
    let mut fetches = 0;
    let error = parse_pdf_pages(
        "cancel.pdf",
        "%PDF-test".len(),
        b"%PDF-test",
        &[
            page(&format!("第一条 {}", "足够提取的法规文字。".repeat(12))),
            page(&format!("第二条 {}", "第二页文字。".repeat(12))),
        ],
        PdfParseHooks {
            on_page: Some(&mut |_| fetches += 1),
            on_destroy: None,
            on_progress: Some(&mut |progress| {
                if progress.progress >= 0.5 {
                    abort.abort();
                }
            }),
            abort: Some(&abort),
            ocr: None,
        },
    )
    .unwrap_err();
    assert!(matches!(error, ParseError::Abort));
    assert_eq!(fetches, 1);
}

#[test]
fn pdf_and_docx_bytes_reach_needs_review_with_the_same_article_numbers() {
    let text = "第一条 为了加强管理。\n第二条 生产经营单位应当履行职责。\n第三条 继续履行义务。";
    let pdf = parse_document_import_bytes("structured.pdf", &simple_pdf(text), None).unwrap();
    assert_eq!(numbers(&pdf), vec!["第一条", "第二条", "第三条"]);
    assert_eq!(pdf.draft.clauses[0].content, "为了加强管理。");
    assert!(matches!(
        pdf.draft.clauses[0].source_anchor,
        Some(SourceAnchor::Pdf {
            page_start: 1,
            page_end: 1,
            ..
        })
    ));

    let docx_bytes = simple_docx(&[
        "测试法规",
        "第一条 为了加强管理。",
        "第二条 生产经营单位应当履行职责。",
        "第三条 继续履行义务。",
    ]);
    let parsed = parse_docx_bytes("law.docx", &docx_bytes, None).unwrap();
    let docx =
        create_document_import_parse_result("law.docx", &parsed, DOCUMENT_IMPORT_PARSER_VERSION)
            .unwrap();
    assert_eq!(numbers(&docx), vec!["第一条", "第二条", "第三条"]);
    assert!(matches!(
        docx.draft.clauses[0].source_anchor,
        Some(SourceAnchor::Docx {
            paragraph_start: 3,
            ..
        })
    ));
    assert_eq!(
        extract_metadata(&parsed.text, "law.docx").regulation_name,
        "测试法规"
    );

    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!("vault-docs-pipeline-{nanos}"));
    fs::create_dir_all(&dir).unwrap();
    let mut store = DocumentStore::open(&dir).unwrap();
    store.register_company("company");
    for (name, bytes, file_type) in [
        ("structured.pdf", simple_pdf(text), FileType::Pdf),
        ("law.docx", docx_bytes, FileType::Docx),
    ] {
        let job = store.begin("company", name, &bytes).unwrap();
        assert_eq!(job.file_type, file_type);
        assert_eq!(job.status, ImportStatus::Pending);
        let imported = parse_document_import_bytes(name, &bytes, None).unwrap();
        store
            .update_progress("company", &job.id, job.attempt, 0.5, Some("extracting"))
            .unwrap();
        let value = serde_json::json!({
            "version": imported.checkpoint.version,
            "parserVersion": imported.checkpoint.parser_version,
            "normalizedText": imported.checkpoint.normalized_text,
            "blocks": imported.checkpoint.blocks.iter().map(|block| match block.kind {
                vault_docs::BlockKind::Pdf { page } => serde_json::json!({"kind": "pdf", "page": page, "textStart": block.text_start, "textEnd": block.text_end}),
                vault_docs::BlockKind::Docx { paragraph } => serde_json::json!({"kind": "docx", "paragraph": paragraph, "textStart": block.text_start, "textEnd": block.text_end}),
            }).collect::<Vec<_>>()
        });
        store
            .save_checkpoint(
                "company",
                &job.id,
                job.attempt,
                vault_docs::PARSED_DOCUMENT_CHECKPOINT_STAGE,
                Some(value),
                true,
            )
            .unwrap();
        let review = store
            .save_draft("company", &job.id, job.attempt, imported.draft)
            .unwrap();
        assert_eq!(review.status, ImportStatus::NeedsReview);
        assert_eq!(
            review
                .draft
                .unwrap()
                .clauses
                .iter()
                .map(|clause| clause.article_number.as_str())
                .collect::<Vec<_>>(),
            vec!["第一条", "第二条", "第三条"]
        );
    }
    let _ = fs::remove_dir_all(dir);
}

#[test]
fn language_packs_match_sources_json_and_a_png_can_be_read() {
    let dir = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../src/assets/ocr");
    verify_ocr_sources(&dir).unwrap();
    let png = include_bytes!("fixtures/hello.png");
    validate_ocr_image(png).unwrap();
    let gate = OcrGate::new(TesseractCli::new(&dir));
    let text = gate.recognize("hello", png, None).unwrap();
    assert!(text.contains("HELLO"), "{text:?}");
}
