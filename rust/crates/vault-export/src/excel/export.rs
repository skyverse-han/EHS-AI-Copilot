use crate::compliance::{calculate_compliance_stats, get_assessment_status, ComplianceStats};
use crate::excel::xlsx::Workbook;
use crate::types::{AssessmentStatus, GroundingContext, RegulationArticle, RegulationFile, SourceAnchor};
use crate::util::{to_fixed_1, zh_datetime, zh_datetime_ms};

fn status_info(article: &RegulationArticle) -> &'static str {
    match get_assessment_status(article) {
        AssessmentStatus::Compliant => "合规",
        AssessmentStatus::NonCompliant => "不合规",
        AssessmentStatus::NotApplicable => "不涉及",
        AssessmentStatus::Unassessed => "未判定",
    }
}

fn method_text(article: &RegulationArticle) -> &'static str {
    match get_assessment_status(article) {
        AssessmentStatus::Unassessed => "未判定",
        AssessmentStatus::NotApplicable => "不涉及",
        _ => match article.judgment_method.as_deref() {
            Some("manual") => "人工判定",
            Some("auto") => "自动判定",
            Some("pending_review") => "待复核",
            _ => "方式未记录",
        },
    }
}

pub fn format_source_anchor(anchor: Option<&SourceAnchor>) -> String {
    match anchor {
        None => "来源位置未记录".into(),
        Some(SourceAnchor::Pdf { page_start, page_end, .. }) if page_start == page_end => format!("PDF 第 {page_start} 页"),
        Some(SourceAnchor::Pdf { page_start, page_end, .. }) => format!("PDF 第 {page_start}-{page_end} 页"),
        Some(SourceAnchor::Docx { paragraph_start, paragraph_end, .. }) if paragraph_start == paragraph_end => {
            format!("DOCX 第 {paragraph_start} 段")
        }
        Some(SourceAnchor::Docx { paragraph_start, paragraph_end, .. }) => format!("DOCX 第 {paragraph_start}-{paragraph_end} 段"),
    }
}

fn stats_line(stats: &ComplianceStats) -> String {
    format!(
        "合规 {} 项；不合规 {} 项；不涉及 {} 项；未判定 {} 项；合规率 {}%；自动 {} 项；人工 {} 项",
        stats.compliant,
        stats.non_compliant,
        stats.not_applicable,
        stats.unjudged,
        to_fixed_1(stats.compliance_rate),
        stats.auto_judged,
        stats.manual_judged
    )
}

fn add_assessment_summary(book: &mut Workbook, articles: &[RegulationArticle]) {
    let stats = calculate_compliance_stats(articles);
    let sheet = book.add_sheet("判定统计");
    for (col, header) in ["统计项目", "数量/比例", "口径"].iter().enumerate() {
        sheet.set_text(1, (col + 1) as u32, *header);
    }
    let rows = [
        ("条款总数", Cellish::Int(stats.total), "当前导出范围内的法规条款数"),
        ("合规", Cellish::Int(stats.compliant), "assessment status = compliant"),
        ("不合规", Cellish::Int(stats.non_compliant), "assessment status = non_compliant"),
        ("不涉及", Cellish::Int(stats.not_applicable), "assessment status = not_applicable"),
        ("未判定", Cellish::Int(stats.unjudged), "assessment status = unassessed"),
        ("自动判定", Cellish::Int(stats.auto_judged), "仅统计已有最终四态评价且判定方式为 auto 的条款"),
        ("人工判定", Cellish::Int(stats.manual_judged), "仅统计已有最终四态评价且判定方式为 manual 的条款"),
        ("综合合规率", Cellish::Text(format!("{}%", to_fixed_1(stats.compliance_rate))), "合规数 ÷（合规 + 不合规 + 未判定）；不涉及不计入分母"),
    ];
    for (idx, (label, value, definition)) in rows.iter().enumerate() {
        let row = (idx + 2) as u32;
        sheet.set_text(row, 1, *label);
        match value {
            Cellish::Int(n) => sheet.set_int(row, 2, *n),
            Cellish::Text(text) => sheet.set_text(row, 2, text),
        }
        sheet.set_text(row, 3, *definition);
    }
}

enum Cellish {
    Int(i64),
    Text(String),
}

fn excel_anchor(anchor: Option<&SourceAnchor>) -> String {
    match anchor {
        Some(SourceAnchor::Pdf { page_start, page_end, .. }) => format!("PDF {page_start}-{page_end}页"),
        Some(SourceAnchor::Docx { paragraph_start, paragraph_end, .. }) => format!("DOCX {paragraph_start}-{paragraph_end}段"),
        None => String::new(),
    }
}

fn add_grounding_sheet(book: &mut Workbook, context: Option<&GroundingContext>) {
    let Some(context) = context else { return };
    let sheet = book.add_sheet("来源与AI建议");
    for (col, header) in [
        "记录类型", "目标条款ID", "法规/条款", "来源或日志ID", "来源位置/文件名", "SHA-256", "备注/候选建议", "待补信息/附件说明", "关联Evidence ID",
    ]
    .iter()
    .enumerate()
    {
        sheet.set_text(1, (col + 1) as u32, *header);
    }
    let mut row = 2u32;
    for item in &context.evidence {
        let note = item.note.trim();
        sheet.set_text(row, 1, "证据附件");
        sheet.set_text(row, 2, &item.article_id);
        sheet.set_text(row, 3, format!("{} {}", item.regulation_name, item.article_number));
        sheet.set_text(row, 4, &item.id);
        sheet.set_text(row, 5, &item.file_name);
        sheet.set_text(row, 6, &item.sha256);
        sheet.set_text(row, 7, if note.is_empty() { "未填写人工事实备注" } else { note });
        sheet.set_text(row, 8, format!("字节数 {}；登记时间 {}；附件正文未读取", item.byte_size, zh_datetime_ms(item.created_at)));
        sheet.set_text(row, 9, &item.id);
        row += 1;
    }
    for suggestion in &context.suggestions {
        let citations = if suggestion.citations.is_empty() {
            "无可用条款引用".to_string()
        } else {
            suggestion
                .citations
                .iter()
                .map(|item| {
                    let anchor = excel_anchor(item.source_anchor.as_ref());
                    if anchor.is_empty() {
                        format!("{} {}（{}）", item.regulation_name, item.article_number, item.article_id)
                    } else {
                        format!("{} {}（{}；{anchor}）", item.regulation_name, item.article_number, item.article_id)
                    }
                })
                .collect::<Vec<_>>()
                .join("；")
        };
        let hashes = if suggestion.citations.is_empty() {
            "无可用引用哈希".to_string()
        } else {
            suggestion.citations.iter().map(|item| format!("{}: {}", item.article_id, item.content_hash)).collect::<Vec<_>>().join("\n")
        };
        let candidate = match suggestion.conclusion {
            Some(true) => "候选：合规",
            Some(false) => "候选：不合规",
            None => "无候选结论",
        };
        let action = match suggestion.user_action.as_deref() {
            Some("accepted") => "人工已采纳",
            Some("overridden") => "人工已覆盖",
            Some("skipped") => "人工已跳过",
            _ => "未处理，待人工复核",
        };
        let follow = {
            let mut parts = suggestion.missing_information.clone();
            parts.extend(suggestion.recommended_actions.iter().cloned());
            if parts.is_empty() { "无额外记录".into() } else { parts.join("；") }
        };
        let evidence = if suggestion.evidence_ids.is_empty() {
            "无引用证据附件".into()
        } else {
            suggestion.evidence_ids.join(", ")
        };
        sheet.set_text(row, 1, "AI候选建议");
        sheet.set_text(row, 2, &suggestion.target_article_id);
        sheet.set_text(row, 3, format!("{} {}", suggestion.target_regulation_name, suggestion.target_article_number));
        sheet.set_text(row, 4, &suggestion.log_id);
        sheet.set_text(row, 5, citations);
        sheet.set_text(row, 6, hashes);
        sheet.set_text(
            row,
            7,
            format!("{candidate}；{action}；{}/{}；建议不等于最终评价；文本检索相关度不代表合规概率", suggestion.model_used, suggestion.model_id),
        );
        sheet.set_text(row, 8, follow);
        sheet.set_text(row, 9, evidence);
        row += 1;
    }
    if row == 2 {
        sheet.set_text(2, 1, "说明");
        sheet.set_text(2, 7, "本次范围没有已登记证据或结构化AI建议。AI建议不等于最终评价。");
    }
}

fn file_stats(file: &RegulationFile, articles: Option<&[RegulationArticle]>) -> ComplianceStats {
    if let Some(rows) = articles {
        let owned: Vec<RegulationArticle> = rows.iter().filter(|article| article.regulation_file_id == file.id).cloned().collect();
        return calculate_compliance_stats(&owned);
    }
    ComplianceStats {
        total: file.article_count,
        applicable: file.compliant_count + file.non_compliant_count + file.unjudged_count,
        compliant: file.compliant_count,
        non_compliant: file.non_compliant_count,
        not_applicable: file.not_applicable_count,
        unjudged: file.unjudged_count,
        auto_judged: file.auto_judged_count,
        manual_judged: file.manual_judged_count,
        compliance_rate: file.compliance_rate,
    }
}

pub fn generate_excel_buffer(file: &RegulationFile, articles: &[RegulationArticle], context: Option<&GroundingContext>) -> Result<Vec<u8>, String> {
    let mut book = Workbook::new();
    let name = if file.regulation_name.is_empty() { "条款导出".into() } else { file.regulation_name.clone() };
    let sheet = book.add_sheet(&name);
    let headers = ["条款编号", "条款内容", "合规状态", "判定方式", "判定时间", "置信度", "备注", "不合规描述", "整改方案", "责任人", "整改期限", "条款ID", "来源位置"];
    let stats = calculate_compliance_stats(articles);
    let meta = [
        "法规合规条款导出".to_string(),
        format!("法规名称: {}", if file.regulation_name.is_empty() { "未知" } else { file.regulation_name.as_str() }),
        format!(
            "发布机构: {}    发布日期: {}    生效日期: {}",
            file.publish_org.as_deref().filter(|t| !t.is_empty()).unwrap_or("未知"),
            file.publish_date.as_deref().filter(|t| !t.is_empty()).unwrap_or("未知"),
            file.effective_date.as_deref().filter(|t| !t.is_empty()).unwrap_or("未知")
        ),
        stats_line(&stats),
        format!("导出时间: {}", zh_datetime()),
        String::new(),
        String::new(),
    ];
    for (idx, text) in meta.iter().enumerate() {
        if !text.is_empty() {
            sheet.set_text((idx + 1) as u32, 1, text);
        }
    }
    let header_row = meta.len() as u32 + 1;
    for (col, header) in headers.iter().enumerate() {
        sheet.set_text(header_row, (col + 1) as u32, *header);
    }
    for (idx, article) in articles.iter().enumerate() {
        let row = header_row + 1 + idx as u32;
        let detail = article.non_compliance.as_ref();
        let values = [
            article.article_number.clone(),
            article.content.clone(),
            status_info(article).to_string(),
            method_text(article).to_string(),
            article.judgment_time.map(zh_datetime_ms).unwrap_or_default(),
            article.judgment_confidence.map(|n| format!("{n}%")).unwrap_or_default(),
            article.notes.clone().unwrap_or_default(),
            detail.map(|d| d.description.clone()).unwrap_or_default(),
            detail.map(|d| d.remediation_plan.clone()).unwrap_or_default(),
            detail.map(|d| d.responsible_person.clone()).unwrap_or_default(),
            detail.map(|d| d.deadline.clone()).unwrap_or_default(),
            article.id.clone(),
            format_source_anchor(article.source_anchor.as_ref()),
        ];
        for (col, value) in values.iter().enumerate() {
            sheet.set_text(row, (col + 1) as u32, value);
        }
    }
    add_assessment_summary(&mut book, articles);
    add_grounding_sheet(&mut book, context);
    book.to_bytes()
}

pub fn generate_inventory_excel(files: &[RegulationFile], context: Option<&GroundingContext>) -> Result<Vec<u8>, String> {
    let mut book = Workbook::new();
    let sheet = book.add_sheet("法规清单");
    sheet.set_text(1, 1, "法规文件清单");
    sheet.set_text(2, 1, format!("导出时间: {}    共 {} 项", zh_datetime(), files.len()));
    let headers = ["序号", "法规名称", "发布机构", "发布时间", "生效时间", "分类类别", "条款数", "合规", "不合规", "不涉及", "未判定", "自动判定", "人工判定", "合规率"];
    for (col, header) in headers.iter().enumerate() {
        sheet.set_text(4, (col + 1) as u32, *header);
    }
    for (idx, file) in files.iter().enumerate() {
        let stats = file_stats(file, context.and_then(|ctx| ctx_articles(ctx)));
        let row = 5 + idx as u32;
        sheet.set_int(row, 1, (idx + 1) as i64);
        let texts = [
            empty_or(&file.regulation_name, "未知"),
            empty_or(file.publish_org.as_deref().unwrap_or(""), "-"),
            empty_or(file.publish_date.as_deref().unwrap_or(""), "-"),
            empty_or(file.effective_date.as_deref().unwrap_or(""), "-"),
            empty_or(file.category_name.as_deref().unwrap_or(""), "未分类"),
        ];
        for (col, text) in texts.iter().enumerate() {
            sheet.set_text(row, (col + 2) as u32, *text);
        }
        for (col, value) in [
            stats.total, stats.compliant, stats.non_compliant, stats.not_applicable, stats.unjudged, stats.auto_judged, stats.manual_judged,
        ]
        .iter()
        .enumerate()
        {
            sheet.set_int(row, (col + 7) as u32, *value);
        }
        sheet.set_text(row, 14, format!("{}%", to_fixed_1(stats.compliance_rate)));
    }
    if let Some(articles) = context.and_then(|ctx| ctx_articles(ctx)) {
        add_assessment_summary(&mut book, articles);
    }
    add_grounding_sheet(&mut book, context);
    book.to_bytes()
}

fn empty_or<'a>(value: &'a str, fallback: &'a str) -> &'a str {
    if value.is_empty() { fallback } else { value }
}

fn ctx_articles<'a>(context: &'a GroundingContext) -> Option<&'a [RegulationArticle]> {
    let _ = context;
    None
}

pub fn generate_file_with_clauses_excel(file: &RegulationFile, articles: &[RegulationArticle], context: Option<&GroundingContext>) -> Result<Vec<u8>, String> {
    let mut book = Workbook::new();
    write_clause_sheet(&mut book, if file.regulation_name.is_empty() { "法规条款" } else { file.regulation_name.as_str() }, "法规文件与条款详情", &[(file, articles)], articles, false);
    add_assessment_summary(&mut book, articles);
    add_grounding_sheet(&mut book, context);
    book.to_bytes()
}

pub fn generate_all_files_with_clauses_excel(
    files: &[(&RegulationFile, &[RegulationArticle])],
    context: Option<&GroundingContext>,
) -> Result<Vec<u8>, String> {
    let mut book = Workbook::new();
    let owned: Vec<RegulationArticle> = files.iter().flat_map(|(_, articles)| articles.iter().cloned()).collect();
    write_clause_sheet(&mut book, "全部法规条款", "全部法规文件与条款导出", files, &owned, true);
    add_assessment_summary(&mut book, &owned);
    add_grounding_sheet(&mut book, context);
    book.to_bytes()
}

fn write_clause_sheet(
    book: &mut Workbook,
    sheet_name: &str,
    title: &str,
    files: &[(&RegulationFile, &[RegulationArticle])],
    stats_articles: &[RegulationArticle],
    count_files: bool,
) {
    let sheet = book.add_sheet(sheet_name);
    let stats = calculate_compliance_stats(stats_articles);
    sheet.set_text(1, 1, title);
    sheet.set_text(2, 1, stats_line(&stats));
    let info = if count_files {
        format!("导出时间: {}　　共 {} 部法规", zh_datetime(), files.len())
    } else {
        format!("导出时间: {}", zh_datetime())
    };
    sheet.set_text(3, 1, info);
    let headers = ["法规名称", "发布机构", "发布时间", "生效时间", "条款编号", "条款内容", "合规状态", "判定方式", "备注", "不合规描述", "整改方案", "条款ID", "来源位置"];
    for (col, header) in headers.iter().enumerate() {
        sheet.set_text(5, (col + 1) as u32, *header);
    }
    let mut row = 6u32;
    for (file, articles) in files {
        for article in *articles {
            let detail = article.non_compliance.as_ref();
            let values = [
                empty_or(&file.regulation_name, "未知").to_string(),
                empty_or(file.publish_org.as_deref().unwrap_or(""), "-").to_string(),
                empty_or(file.publish_date.as_deref().unwrap_or(""), "-").to_string(),
                empty_or(file.effective_date.as_deref().unwrap_or(""), "-").to_string(),
                article.article_number.clone(),
                article.content.clone(),
                status_info(article).to_string(),
                method_text(article).to_string(),
                article.notes.clone().unwrap_or_default(),
                detail.map(|d| d.description.clone()).unwrap_or_default(),
                detail.map(|d| d.remediation_plan.clone()).unwrap_or_default(),
                article.id.clone(),
                format_source_anchor(article.source_anchor.as_ref()),
            ];
            for (col, value) in values.iter().enumerate() {
                sheet.set_text(row, (col + 1) as u32, value);
            }
            row += 1;
        }
    }
}

pub fn generate_import_template() -> Result<Vec<u8>, String> {
    let mut book = Workbook::new();
    let sheet = book.add_sheet("法规数据导入模板");
    sheet.set_text(1, 1, "法规数据导入模板");
    sheet.set_text(2, 1, "请在下方填写数据，红色标题为必填项。法规名称相同的行将归入同一条法规记录。");
    for (col, header) in import_headers().iter().enumerate() {
        sheet.set_text(4, (col + 1) as u32, *header);
    }
    let help = book.add_sheet("填写说明");
    help.set_text(1, 1, "字段");
    help.set_text(1, 2, "说明");
    let rows = [
        ("法规名称*", "必填。同一法规名称的行将归入同一条法规记录。"),
        ("发布机构", "选填。发布该法规的机构名称。"),
        ("发布时间", "选填。法规发布日期，如\"2024-01-01\"。"),
        ("生效时间", "选填。法规生效/实施日期。"),
        ("条款编号*", "必填。如\"第一条\"、\"第十条\"。"),
        ("条款内容*", "必填。条款正文内容。"),
        ("合规状态", "选填。可选值：合规、不合规、不涉及、待确认（留空视为待确认）。"),
        ("判定方式", "选填。可选值：人工判定、自动判定、待审核（留空默认待审核）。"),
        ("备注", "选填。补充说明。"),
        ("不合规描述", "选填。不合规情况的描述（仅不合规时填写）。"),
        ("整改方案", "选填。整改方法/措施（仅不合规时填写）。"),
    ];
    for (idx, (field, desc)) in rows.iter().enumerate() {
        help.set_text((idx + 2) as u32, 1, *field);
        help.set_text((idx + 2) as u32, 2, *desc);
    }
    book.to_bytes()
}

pub fn import_headers() -> [&'static str; 11] {
    ["法规名称", "发布机构", "发布时间", "生效时间", "条款编号", "条款内容", "合规状态", "判定方式", "备注", "不合规描述", "整改方案"]
}
