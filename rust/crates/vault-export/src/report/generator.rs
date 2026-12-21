use std::collections::HashMap;

use crate::compliance::{calculate_compliance_stats, get_assessment_status, ComplianceStats};
use crate::types::{
    AssessmentStatus, EnterpriseInfo, GroundingContext, GroundingSuggestion, RegulationArticle,
    RegulationFile, RegulationScopeSnapshot, RemediationRef, SourceAnchor, VersionMeta,
};
use crate::util::{to_fixed_1, zh_date, zh_datetime};

pub type ReportRemediations = HashMap<String, Vec<RemediationRef>>;

fn escape_markdown(text: &str) -> String {
    if text.is_empty() {
        return String::new();
    }
    text.replace('|', "\\|").replace('<', "&lt;").replace('>', "&gt;")
}

fn opt_text(value: Option<&str>) -> &str {
    value.filter(|text| !text.is_empty()).unwrap_or("")
}

fn anchor_text(anchor: Option<&SourceAnchor>) -> String {
    match anchor {
        None => "来源位置未记录".into(),
        Some(SourceAnchor::Pdf { page_start, page_end, .. }) => {
            if page_start == page_end {
                format!("PDF 第 {page_start} 页")
            } else {
                format!("PDF 第 {page_start}-{page_end} 页")
            }
        }
        Some(SourceAnchor::Docx { paragraph_start, paragraph_end, .. }) => {
            if paragraph_start == paragraph_end {
                format!("DOCX 第 {paragraph_start} 段")
            } else {
                format!("DOCX 第 {paragraph_start}-{paragraph_end} 段")
            }
        }
    }
}

fn collapse_ws(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn action_label(action: Option<&str>) -> &'static str {
    match action {
        Some("accepted") => "人工已采纳",
        Some("overridden") => "人工已覆盖",
        Some("skipped") => "人工已跳过",
        _ => "未处理，待人工复核",
    }
}

fn conclusion_label(conclusion: Option<bool>) -> &'static str {
    match conclusion {
        Some(true) => "建议合规",
        Some(false) => "建议不合规",
        None => "无结论",
    }
}

fn render_grounding_appendix(context: Option<&GroundingContext>, articles: &[RegulationArticle]) -> String {
    let mut text = String::from("\n## 附录：来源、附件与AI建议追溯\n\n");
    text.push_str("本附录记录法规条款和附件的来源标识。AI输出是候选建议，只有已标记为人工采纳的记录才进入最终评价；附件正文未由本报告生成流程读取。文本检索相关度用于来源查找，不代表合规概率。\n\n");
    text.push_str("### 条款来源\n\n");
    for article in articles {
        text.push_str(&format!(
            "- {}（ID: {}；{}）\n",
            escape_markdown(&article.article_number),
            article.id,
            anchor_text(article.source_anchor.as_ref())
        ));
    }
    let evidence = context.map(|ctx| ctx.evidence.as_slice()).unwrap_or(&[]);
    text.push_str("\n### 证据附件\n\n");
    if evidence.is_empty() {
        text.push_str("没有已登记的证据附件。\n");
    }
    for item in evidence {
        let note = collapse_ws(&item.note);
        let note = if note.is_empty() { "未填写".to_string() } else { note };
        text.push_str(&format!(
            "- {} {}（条款 ID: {}；Evidence ID: {}）— {}；SHA-256: {}；备注：{}\n",
            escape_markdown(&item.regulation_name),
            escape_markdown(&item.article_number),
            item.article_id,
            item.id,
            escape_markdown(&item.file_name),
            item.sha256,
            escape_markdown(&note)
        ));
    }
    let suggestions: &[GroundingSuggestion] = context.map(|ctx| ctx.suggestions.as_slice()).unwrap_or(&[]);
    text.push_str("\n### AI建议记录\n\n");
    if suggestions.is_empty() {
        text.push_str("没有可读取的结构化AI建议记录。\n");
    }
    for suggestion in suggestions {
        let target = articles.iter().find(|article| article.id == suggestion.target_article_id);
        text.push_str(&format!(
            "- {} {}（目标 ID: {}；日志 ID: {}）— {}，{}；模式 {}/{}。\n",
            escape_markdown(&suggestion.target_regulation_name),
            escape_markdown(&suggestion.target_article_number),
            suggestion.target_article_id,
            suggestion.log_id,
            conclusion_label(suggestion.conclusion),
            action_label(suggestion.user_action.as_deref()),
            suggestion.model_used,
            escape_markdown(&suggestion.model_id)
        ));
        if !suggestion.citations.is_empty() {
            let cites = suggestion
                .citations
                .iter()
                .map(|c| {
                    format!(
                        "{} {}（ID: {}；SHA-256: {}；{}）",
                        escape_markdown(&c.regulation_name),
                        escape_markdown(&c.article_number),
                        c.article_id,
                        c.content_hash,
                        anchor_text(c.source_anchor.as_ref())
                    )
                })
                .collect::<Vec<_>>()
                .join("；");
            text.push_str(&format!("  - 引用：{cites}\n"));
        }
        if !suggestion.evidence_ids.is_empty() {
            text.push_str(&format!("  - 证据 ID：{}\n", suggestion.evidence_ids.join("、")));
        }
        if !suggestion.missing_information.is_empty() {
            let items = suggestion
                .missing_information
                .iter()
                .map(|item| escape_markdown(&collapse_ws(item)))
                .collect::<Vec<_>>()
                .join("；");
            text.push_str(&format!("  - 缺失信息：{items}\n"));
        }
        if !suggestion.recommended_actions.is_empty() {
            let items = suggestion
                .recommended_actions
                .iter()
                .map(|item| escape_markdown(&collapse_ws(item)))
                .collect::<Vec<_>>()
                .join("；");
            text.push_str(&format!("  - 建议措施：{items}\n"));
        }
        if target.is_some_and(|article| {
            get_assessment_status(article) == AssessmentStatus::Unassessed && suggestion.user_action.is_none()
        }) {
            text.push_str("  - 当前最终评价仍为未判定。\n");
        }
    }
    if let Some(count) = context.and_then(|ctx| (ctx.omitted_suggestion_count > 0).then_some(ctx.omitted_suggestion_count)) {
        text.push_str(&format!("\n另有 {count} 条较早的结构化建议未纳入本次报告。\n"));
    }
    text.push('\n');
    text
}

struct Summary {
    stats: ComplianceStats,
    rate: String,
    conclusion: String,
    metrics: String,
    actions: String,
}

fn report_summary(articles: &[RegulationArticle]) -> Summary {
    let stats = calculate_compliance_stats(articles);
    let rate = if stats.applicable == 0 {
        "N/A".to_string()
    } else {
        format!("{}%", to_fixed_1(stats.compliance_rate))
    };
    let assessed = stats.total - stats.unjudged;
    let coverage = if stats.total == 0 {
        "N/A".to_string()
    } else {
        format!("{}%", to_fixed_1(assessed as f64 / stats.total as f64 * 100.0))
    };
    let conclusion = if stats.total == 0 {
        "暂无条款数据，无法形成合规结论".to_string()
    } else if stats.not_applicable == stats.total {
        "全部条款均不适用，无适用条款可评价".to_string()
    } else if stats.unjudged == stats.total {
        "全部条款未判定，尚不能形成合规结论".to_string()
    } else if stats.non_compliant > 0 {
        let mut text = format!("已确认 {} 项不合规，需跟进整改", stats.non_compliant);
        if stats.unjudged > 0 {
            text.push_str(&format!("；另有 {} 项未判定，需完成评价", stats.unjudged));
        }
        text
    } else if stats.unjudged > 0 {
        let mut text = format!("尚有 {} 项未判定，需完成评价", stats.unjudged);
        if stats.compliant > 0 {
            text.push_str("；已评价的适用条款记录为合规");
        } else {
            text.push_str("；尚无适用条款的已完成评价");
        }
        text
    } else {
        "本次纳入且适用的条款评价记录均为合规".to_string()
    };
    let metrics = format!(
        "合规率：{rate}（合规 {} 项 / 适用口径 {} 项，分母包含未判定条款）；评价覆盖率：{coverage}（已评价 {assessed} 项 / 总条款 {} 项，已评价包含不涉及条款）。",
        stats.compliant, stats.applicable, stats.total
    );
    let actions = if stats.total == 0 {
        "核对所选法规及其条款。".to_string()
    } else if stats.not_applicable == stats.total {
        "可回查各条款不涉及的判定依据。".to_string()
    } else {
        let mut parts = Vec::new();
        if stats.non_compliant > 0 {
            parts.push("跟进已确认不合规条款的整改和复查。");
        }
        if stats.unjudged > 0 {
            parts.push("为未判定条款补充资料并完成人工评价。");
        }
        parts.join("")
    };
    Summary { stats, rate, conclusion, metrics, actions }
}

fn status_label(status: &str) -> String {
    match status {
        "open" => "待整改".into(),
        "in_progress" => "整改中".into(),
        "pending_review" => "待复查".into(),
        "closed" => "已关闭".into(),
        other => other.to_string(),
    }
}

fn remediation_text(article_id: &str, remediations: Option<&ReportRemediations>) -> String {
    let empty = Vec::new();
    let orders = remediations.and_then(|map| map.get(article_id)).unwrap_or(&empty);
    if orders.is_empty() {
        "待跟进：尚无关联整改工单".into()
    } else {
        orders
            .iter()
            .map(|order| {
                format!(
                    "整改工单 {}：{}（状态：{}）",
                    escape_markdown(&order.id),
                    escape_markdown(&order.title),
                    escape_markdown(&status_label(&order.status))
                )
            })
            .collect::<Vec<_>>()
            .join("；")
    }
}

fn markdown_cell(value: Option<&str>) -> String {
    let text = collapse_ws(value.unwrap_or(""));
    let text = if text.is_empty() { "—".to_string() } else { text };
    text.chars()
        .map(|ch| match ch {
            '&' | '<' | '>' | '|' | '\\' | '`' | '*' | '_' | '[' | ']' | '~' => format!("&#{};", ch as u32),
            other => other.to_string(),
        })
        .collect()
}

fn version_cell(value: Option<&str>) -> String {
    let text = collapse_ws(value.unwrap_or(""));
    let text = if text.is_empty() { "—".to_string() } else { text };
    text.replace('<', "&lt;").replace('>', "&gt;").replace('|', "&#124;").replace('\\', "&#92;")
}

pub fn render_scope_appendix(scope: &RegulationScopeSnapshot, articles: &[RegulationArticle]) -> String {
    let rows = scope
        .files
        .iter()
        .map(|file| {
            let cells = [
                markdown_cell(Some(&file.title)),
                markdown_cell(file.label.as_deref().filter(|s| !s.is_empty()).or(Some("未关联版本"))),
                markdown_cell(file.document_number.as_deref()),
                markdown_cell(file.publish_date.as_deref()),
                markdown_cell(file.effective_date.as_deref()),
                markdown_cell(file.expires_on.as_deref()),
                markdown_cell(file.legal_status.as_deref().map(crate::types::legal_status_label)),
                markdown_cell(file.jurisdiction.as_deref()),
                markdown_cell(Some(&file.file_id)),
                markdown_cell(Some(&file.explanation)),
            ];
            format!("| {} |", cells.join(" | "))
        })
        .collect::<Vec<_>>();
    let revisions = articles
        .iter()
        .map(|article| {
            format!(
                "| {} |",
                [
                    markdown_cell(Some(&article.regulation_file_id)),
                    markdown_cell(Some(&article.article_number)),
                    markdown_cell(Some(&article.id)),
                    markdown_cell(Some(&crate::report::hash_report_source_text(&article.content))),
                ]
                .join(" | ")
            )
        })
        .collect::<Vec<_>>();
    let mut lines = vec![
        "\n## 附录：本次评价的法规依据".to_string(),
        String::new(),
        format!("法规依据截至日期：{}", scope.as_of),
        "法规依据日期用于筛选版本。评价结论以生成报告时保存的条款评价为准。".into(),
    ];
    if let Some(reason) = scope.reason.as_deref().filter(|text| !text.is_empty()) {
        lines.push(String::new());
        lines.push(format!("选用理由：{}", markdown_cell(Some(reason))));
    }
    lines.push(String::new());
    if rows.is_empty() {
        lines.push("本次未选用法规文件。".into());
    } else {
        lines.push("| 法规 | 版本 | 文号 | 发布日期 | 生效日期 | 失效日期 | 记录效力 | 地区 | 文件 ID | 选用依据 |".into());
        lines.push("|---|---|---|---|---|---|---|---|---|---|".into());
        lines.extend(rows);
    }
    if !revisions.is_empty() {
        lines.push(String::new());
        lines.push("### 纳入评价的条款内容指纹".into());
        lines.push(String::new());
        lines.push("| 文件 ID | 条款 | 条款 ID | 内容 SHA-256 |".into());
        lines.push("|---|---|---|---|".into());
        lines.extend(revisions);
    }
    lines.push(String::new());
    lines.join("\n")
}

pub fn render_version_appendix(files: &[(RegulationFile, VersionMeta)]) -> String {
    if files.is_empty() {
        return String::new();
    }
    let rows = files
        .iter()
        .map(|(file, version)| {
            let cells = [
                version_cell(Some(&file.regulation_name)),
                version_cell(Some(&version.label)),
                version_cell(version.document_number.as_deref()),
                version_cell(file.publish_date.as_deref()),
                version_cell(file.effective_date.as_deref()),
                version_cell(version.jurisdiction.as_deref()),
                version_cell(Some(crate::types::legal_status_label(&version.legal_status))),
                version_cell(version.expires_on.as_deref()),
                version_cell(Some(&file.id)),
            ];
            format!("| {} |", cells.join(" | "))
        })
        .collect::<Vec<_>>()
        .join("\n");
    format!(
        "\n## 附录：评价所依据的法规版本\n\n报告包含所选法规文件；版本顺序与效力分别记录。\n\n| 法规 | 版本 | 文号 | 发布日期 | 生效日期 | 地区 | 记录效力 | 失效日期 | 文件 ID |\n|---|---|---|---|---|---|---|---|---|\n{rows}\n"
    )
}

fn status_words(state: AssessmentStatus) -> (&'static str, &'static str) {
    match state {
        AssessmentStatus::Compliant => ("合规", "符合"),
        AssessmentStatus::NonCompliant => ("不合规", "不符合"),
        AssessmentStatus::NotApplicable => ("不涉及", "不涉及"),
        AssessmentStatus::Unassessed => ("未判定", "待判定"),
    }
}

fn method_text(article: &RegulationArticle, state: AssessmentStatus) -> &'static str {
    match state {
        AssessmentStatus::Unassessed => "待判定",
        AssessmentStatus::NotApplicable => "不涉及",
        _ if article.judgment_method.as_deref() == Some("auto") => "自动判定",
        _ => "人工判定",
    }
}

fn content_summary(content: &str) -> String {
    let chars: Vec<char> = content.chars().collect();
    if chars.len() > 80 {
        format!("{}…", chars[..80].iter().collect::<String>())
    } else {
        escape_markdown(content)
    }
}

pub fn generate_single_regulation_report(
    regulation: &RegulationFile,
    articles: &[RegulationArticle],
    enterprise: &EnterpriseInfo,
    grounding: Option<&GroundingContext>,
    remediations: Option<&ReportRemediations>,
) -> String {
    let summary = report_summary(articles);
    let stats = summary.stats;
    let non_compliant: Vec<&RegulationArticle> = articles
        .iter()
        .filter(|article| get_assessment_status(article) == AssessmentStatus::NonCompliant)
        .collect();
    let unjudged: Vec<&RegulationArticle> = articles
        .iter()
        .filter(|article| get_assessment_status(article) == AssessmentStatus::Unassessed)
        .collect();
    let date_str = zh_date();
    let time_str = zh_datetime();
    let now = crate::util::now_ms();
    let industry = enterprise.industry.as_deref().filter(|text| !text.is_empty()).unwrap_or("综合");
    let mut markdown = format!(
        "---\nid: \"{}\"\ntype: \"single\"\ngeneratedTime: {now}\n---\n\n# 关于《{}》的专项合规性评价报告\n\n## 一、评价基本信息\n\n| 项目 | 内容 |\n|------|------|\n| 评价对象 | {}（{}行业） |\n| 报告生成日 | {date_str} |\n| 评价法规 | {} |\n| 发布机构 | {} |\n| 生效日期 | {} |\n| 评价目的 | 针对该法规进行逐条合规性比对，识别合规差距，制定整改计划 |\n| 评价方法 | 法规条款人工对照；AI仅提供带来源的候选建议，最终状态由人工确认 |\n\n## 二、法规核心义务拆解\n\n本次评价共涉及 **{}** 项条款，拆解如下：\n\n| 序号 | 关键法律条款及要求摘要 | 核心合规义务描述 | 合规判定 |\n|------|----------------------|----------------|---------|\n",
        regulation.id,
        escape_markdown(&regulation.regulation_name),
        escape_markdown(&enterprise.name),
        escape_markdown(industry),
        escape_markdown(&regulation.regulation_name),
        escape_markdown(opt_text(regulation.publish_org.as_deref()).is_empty().then_some("未标注").unwrap_or(opt_text(regulation.publish_org.as_deref()))),
        escape_markdown(if opt_text(regulation.effective_date.as_deref()).is_empty() { "未标注" } else { opt_text(regulation.effective_date.as_deref()) }),
        articles.len()
    );
    // The format above for publish org is awkward. Rebuild those two cells simply below if tests fail.
    let _ = &markdown;
    for (idx, article) in articles.iter().enumerate() {
        let state = get_assessment_status(article);
        let (status_text, _) = status_words(state);
        let obligation = if article.title.is_empty() {
            escape_markdown(&article.article_number)
        } else {
            format!("{}：{}", escape_markdown(&article.article_number), escape_markdown(&article.title))
        };
        let summary_text = {
            let chars: Vec<char> = article.content.chars().collect();
            if chars.len() > 80 {
                format!("{}…", escape_markdown(&chars[..80].iter().collect::<String>()))
            } else {
                escape_markdown(&article.content)
            }
        };
        let _ = content_summary;
        markdown.push_str(&format!(
            "| {}（ID {}） | {obligation} | {summary_text} | {status_text} |\n",
            idx + 1,
            article.id
        ));
    }
    markdown.push_str("\n## 三、企业现状取证与匹配度分析\n\n以下汇总条款的评价记录与依据。\n\n| 义务序号 | 条款编号 | 判定结果 | 判定方式 | 判定依据/差距分析 |\n|---------|---------|---------|---------|-----------------|\n");
    for (idx, article) in articles.iter().enumerate() {
        let state = get_assessment_status(article);
        let (_, status_text) = status_words(state);
        let method = method_text(article, state);
        let basis = if state == AssessmentStatus::NonCompliant {
            escape_markdown(
                article
                    .non_compliance
                    .as_ref()
                    .map(|d| d.description.as_str())
                    .filter(|text| !text.is_empty())
                    .unwrap_or("存在合规差距，详见整改清单"),
            )
        } else if let Some(reasoning) = &article.reasoning {
            format!("历史条款文本检索相关度 {}%，不代表合规概率", reasoning.similarity)
        } else {
            match state {
                AssessmentStatus::Compliant => "评价记录为符合".into(),
                AssessmentStatus::NotApplicable => "评价记录为不涉及".into(),
                _ => "尚未完成判定".into(),
            }
        };
        markdown.push_str(&format!(
            "| 义务{} | {}（ID {}） | {status_text} | {method} | {basis} |\n",
            idx + 1,
            escape_markdown(&article.article_number),
            article.id
        ));
    }
    markdown.push_str(&format!(
        "\n**匹配度统计：**\n- 合规：{} 项；不合规：{} 项；不涉及：{} 项；未判定：{} 项。\n- 自动判定：{} 项；人工判定：{} 项\n- 综合合规率：**{}**\n- {}\n\n## 四、专项违规事件与监管反馈\n\n",
        stats.compliant, stats.non_compliant, stats.not_applicable, stats.unjudged, stats.auto_judged, stats.manual_judged, summary.rate, summary.metrics
    ));
    if !non_compliant.is_empty() {
        markdown.push_str(&format!("当前评价记录有 **{}** 项不合规条款（不等同于已核实的违规事件），具体如下：\n\n", non_compliant.len()));
        for (idx, article) in non_compliant.iter().enumerate() {
            let title = if article.title.is_empty() {
                String::new()
            } else {
                format!("（{}）", escape_markdown(&article.title))
            };
            let description = article
                .non_compliance
                .as_ref()
                .map(|d| d.description.as_str())
                .filter(|text| !text.is_empty())
                .unwrap_or("未填写具体不合规情况");
            let risk = if article.non_compliance.as_ref().is_some_and(|d| !d.description.is_empty()) {
                "需评估"
            } else {
                "待确认"
            };
            markdown.push_str(&format!(
                "{}. **{}**{title}\n   - 不合规情况：{}\n   - 风险等级：{risk}\n\n",
                idx + 1,
                escape_markdown(&article.article_number),
                escape_markdown(description)
            ));
        }
        markdown.push_str("**监管反馈记录：** 请根据实际情况补充历史监管通知、指导意见、处罚或约谈记录。\n\n");
    } else {
        markdown.push_str("当前记录中没有已确认的不合规条款；本报告不据此判定是否发生违规事件。\n\n");
    }
    markdown.push_str("## 五、整改闭环清单\n\n");
    if !non_compliant.is_empty() {
        markdown.push_str("针对\"不符合\"的差距项制定整改计划如下：\n\n| 对应义务序号 | 整改事项简述 | 具体整改措施与交付物 | 责任人角色/岗位 | 计划完成时限 | 验收标准与方式 |\n|------------|------------|-------------------|---------------|------------|--------------|\n");
        for article in &non_compliant {
            let article_idx = articles.iter().position(|item| item.id == article.id).unwrap_or(0) + 1;
            let detail = article.non_compliance.as_ref();
            let brief = detail
                .map(|d| d.description.as_str())
                .filter(|text| !text.is_empty())
                .map(|text| escape_markdown(text))
                .unwrap_or_else(|| escape_markdown(&format!("{}合规整改", article.article_number)));
            let plan = escape_markdown(detail.map(|d| d.remediation_plan.as_str()).filter(|t| !t.is_empty()).unwrap_or("待制定具体整改措施"));
            let person = escape_markdown(detail.map(|d| d.responsible_person.as_str()).filter(|t| !t.is_empty()).unwrap_or("待指定"));
            let deadline = escape_markdown(detail.map(|d| d.deadline.as_str()).filter(|t| !t.is_empty()).unwrap_or("待确定"));
            markdown.push_str(&format!(
                "| 义务{article_idx} | {brief}；{} | {plan} | {person} | {deadline} | 待根据实际整改要求确定 |\n",
                remediation_text(&article.id, remediations)
            ));
        }
    } else {
        markdown.push_str(&format!("{}。整改需求以已确认的问题及后续评价为准。\n\n", summary.conclusion));
    }
    markdown.push_str("\n## 六、体系融合与长效机制建议\n\n");
    if !non_compliant.is_empty() {
        markdown.push_str("**制度融合：**\n- 建议将本法规的合规要求融入企业现行管理制度体系，修订涉及不合规条款的相关制度文件\n- 建立法规更新跟踪机制，确保制度文件随法规修订及时更新\n\n**流程优化：**\n- 在相关业务流程中增加合规审核节点，确保关键合规要求有审批把关\n- 对涉及不合规条款的业务环节增加强制校验和自动预警功能\n\n**技术保障：**\n- 通过信息化系统固化合规要求，减少人为疏忽导致的合规风险\n- 利用AI辅助合规监测工具，实现法规变更的自动识别与风险预警\n\n**能力建设：**\n- 对涉及不合规条款的责任部门开展专项合规培训\n- 建立定期合规考核机制，将合规要求纳入岗位绩效评估\n\n");
    } else {
        markdown.push_str(&format!("{}。建议：\n- 持续加强合规意识培训，定期开展合规自查\n- 建立法规更新跟踪机制，及时响应法规变化\n- 定期开展合规演练，提升应急处置能力\n\n", summary.conclusion));
    }
    markdown.push_str(&format!(
        "## 七、评价结论与签批\n\n### 评价结论\n\n本次针对《{}》的专项合规性评价，覆盖 **{}** 项条款，其中适用条款 **{}** 项。\n\n**总体结论：{}**\n\n{}\n\n{}\n\n### 签批栏\n\n| 角色 | 签名 | 日期 |\n|------|------|------|\n| 评价人 | | {date_str} |\n| 业务确认人 | | |\n| 批准人 | | |\n\n---\n\n*本报告由 ComplianceVault 合规管理系统自动生成*\n*报告生成时间：{time_str}*\n",
        escape_markdown(&regulation.regulation_name),
        articles.len(),
        stats.applicable,
        summary.conclusion,
        summary.metrics,
        summary.actions
    ));
    if !unjudged.is_empty() {
        let lines = unjudged
            .iter()
            .map(|article| format!("- {}（ID {}）：补充资料并完成人工评价", escape_markdown(&article.article_number), article.id))
            .collect::<Vec<_>>()
            .join("\n");
        markdown.push_str(&format!("\n## 待评价清单\n\n{lines}\n"));
    }
    markdown.push_str(&render_grounding_appendix(grounding, articles));
    markdown
}

fn articles_for<'a>(articles: &'a [RegulationArticle], file_id: &str) -> Vec<&'a RegulationArticle> {
    articles.iter().filter(|article| article.regulation_file_id == file_id).collect()
}

pub fn generate_enterprise_report(
    regulations: &[RegulationFile],
    articles: &[RegulationArticle],
    enterprise: &EnterpriseInfo,
    grounding: Option<&GroundingContext>,
    remediations: Option<&ReportRemediations>,
) -> String {
    let summary = report_summary(articles);
    let stats = summary.stats;
    let non_compliant: Vec<&RegulationArticle> = articles
        .iter()
        .filter(|article| get_assessment_status(article) == AssessmentStatus::NonCompliant)
        .collect();
    let unjudged: Vec<&RegulationArticle> = articles
        .iter()
        .filter(|article| get_assessment_status(article) == AssessmentStatus::Unassessed)
        .collect();
    let date_str = zh_date();
    let time_str = zh_datetime();
    let now = crate::util::now_ms();
    let industry = enterprise.industry.as_deref().unwrap_or("");
    let mut categories: Vec<(String, Vec<&RegulationFile>)> = Vec::new();
    for regulation in regulations {
        let cat = regulation.category_name.clone().filter(|name| !name.is_empty()).unwrap_or_else(|| "未分类".into());
        if let Some((_, list)) = categories.iter_mut().find(|(name, _)| name == &cat) {
            list.push(regulation);
        } else {
            categories.push((cat, vec![regulation]));
        }
    }
    let mut markdown = format!(
        "---\nid: \"enterprise-{now}\"\ntype: \"enterprise\"\ngeneratedTime: {now}\n---\n\n# 企业整体合规风险与合规性评价报告\n\n## 一、评价综述\n\n**评价目的：** 本次评价汇总{}所选法规文件的合规记录，识别合规差距，为持续改进提供依据。\n\n**评价范围：**\n- **组织范围：** {}（{}行业）\n- **业务领域：** 涵盖已上传的 {} 部法规文件所涉及的全部业务领域\n- **评价方法：** 法规条款人工对照；AI仅提供带来源的候选建议，最终状态由人工确认\n\n## 二、适用法律义务识别与更新\n\n**本次评价范围：** 共纳入 **{}** 份法规文件，涉及条款 **{}** 项。\n\n| 法规名称 | 发布机构 | 生效日期 | 条款数 | 合规率 |\n|---------|---------|---------|-------|-------|\n",
        escape_markdown(&enterprise.name),
        escape_markdown(&enterprise.name),
        escape_markdown(industry),
        regulations.len(),
        regulations.len(),
        stats.total
    );
    for regulation in regulations {
        let rows = articles_for(articles, &regulation.id);
        let owned: Vec<RegulationArticle> = rows.iter().map(|a| (*a).clone()).collect();
        let reg_summary = report_summary(&owned);
        markdown.push_str(&format!(
            "| {} | {} | {} | {} | {} |\n",
            escape_markdown(&regulation.regulation_name),
            escape_markdown(if opt_text(regulation.publish_org.as_deref()).is_empty() { "-" } else { opt_text(regulation.publish_org.as_deref()) }),
            escape_markdown(if opt_text(regulation.effective_date.as_deref()).is_empty() { "-" } else { opt_text(regulation.effective_date.as_deref()) }),
            rows.len(),
            reg_summary.rate
        ));
    }
    markdown.push_str(&format!("\n**评价进度：** {} {}。\n\n## 三、分领域合规评价结果\n\n| 业务领域 | 主要适用法规 | 合规状态 | 主要发现/风险描述 | 整改/控制措施 |\n|---------|-----------|--------|----------------|------------|\n", summary.metrics, summary.conclusion));
    for (category, regs) in &categories {
        let owned: Vec<RegulationArticle> = regs.iter().flat_map(|reg| articles_for(articles, &reg.id)).map(|a| a.clone()).collect();
        let cat_summary = report_summary(&owned);
        let names = regs.iter().map(|reg| escape_markdown(&reg.regulation_name)).collect::<Vec<_>>().join("、");
        let measures = if cat_summary.actions.is_empty() { "—".to_string() } else { cat_summary.actions.clone() };
        markdown.push_str(&format!(
            "| {} | {names} | {} | {} | {measures} |\n",
            escape_markdown(category),
            cat_summary.conclusion,
            cat_summary.metrics
        ));
    }
    markdown.push_str("\n## 四、重点违规事件与监管交互通报\n\n");
    if !non_compliant.is_empty() {
        markdown.push_str(&format!("**不合规记录：** 当前有 **{}** 项不合规条款，不等同于已核实的违规事件。\n\n", non_compliant.len()));
        for (idx, article) in non_compliant.iter().take(10).enumerate() {
            let reg_name = regulations
                .iter()
                .find(|reg| reg.id == article.regulation_file_id)
                .map(|reg| reg.regulation_name.as_str())
                .unwrap_or("未知法规");
            let detail = article.non_compliance.as_ref();
            markdown.push_str(&format!(
                "{}. **{}**（{}）\n   - 不合规情况：{}\n   - {}\n   - 整改措施：{}\n   - 责任人：{}\n   - 整改期限：{}\n",
                idx + 1,
                escape_markdown(&article.article_number),
                escape_markdown(reg_name),
                escape_markdown(detail.map(|d| d.description.as_str()).filter(|t| !t.is_empty()).unwrap_or("未填写")),
                remediation_text(&article.id, remediations),
                escape_markdown(detail.map(|d| d.remediation_plan.as_str()).filter(|t| !t.is_empty()).unwrap_or("待制定")),
                escape_markdown(detail.map(|d| d.responsible_person.as_str()).filter(|t| !t.is_empty()).unwrap_or("待指定")),
                escape_markdown(detail.map(|d| d.deadline.as_str()).filter(|t| !t.is_empty()).unwrap_or("待确定"))
            ));
        }
        if non_compliant.len() > 10 {
            markdown.push_str(&format!("\n（仅展示前10项，共 {} 项不合规条款）\n", non_compliant.len()));
        }
    } else {
        markdown.push_str("当前记录中没有已确认的不合规条款；本报告不据此判定是否发生违规事件。\n");
    }
    markdown.push_str("\n## 五、改进与提升计划\n\n");
    if !non_compliant.is_empty() {
        markdown.push_str(&format!("**制度修订：** 针对 {} 项不合规条款，需修订或新建相关管理制度，确保合规要求落地。\n\n**培训与文化：** 建议开展专项合规培训，重点覆盖不合规条款涉及的业务领域。\n\n**整改计划与工单：**\n\n", non_compliant.len()));
        for article in &non_compliant {
            let detail = article.non_compliance.as_ref();
            markdown.push_str(&format!(
                "- {}：{}整改（{}）；{}\n",
                escape_markdown(detail.map(|d| d.deadline.as_str()).filter(|t| !t.is_empty()).unwrap_or("待定")),
                escape_markdown(&article.article_number),
                escape_markdown(detail.map(|d| d.responsible_person.as_str()).filter(|t| !t.is_empty()).unwrap_or("待指定")),
                remediation_text(&article.id, remediations)
            ));
        }
    } else {
        markdown.push_str(&format!("{}。\n", summary.conclusion));
    }
    if !summary.actions.is_empty() {
        markdown.push_str(&format!("\n{}\n", summary.actions));
    }
    markdown.push_str(&format!(
        "\n## 六、整体结论\n\n本次评价覆盖 **{}** 部法规、**{}** 项条款，整体合规率为 **{}**。\n\n{}\n\n{}。\n\n## 七、审批与签署\n\n| 角色 | 签名 | 日期 |\n|------|------|------|\n| 编制人 | | {date_str} |\n| 合规负责人 | | |\n| 企业负责人 | | |\n\n---\n\n*本报告由 ComplianceVault 合规管理系统自动生成*\n*生成时间：{time_str}*\n",
        regulations.len(),
        stats.total,
        summary.rate,
        summary.metrics,
        summary.conclusion
    ));
    markdown.push_str(&format!(
        "\n## 统计口径\n\n- 合规：{} 项；不合规：{} 项；不涉及：{} 项；未判定：{} 项。\n- 自动判定：{} 项；人工判定：{} 项（只统计已完成四态评价的条款）。\n- 综合合规率：{}。\n- {}\n",
        stats.compliant, stats.non_compliant, stats.not_applicable, stats.unjudged, stats.auto_judged, stats.manual_judged, summary.rate, summary.metrics
    ));
    if !unjudged.is_empty() {
        let lines = unjudged
            .iter()
            .map(|article| format!("- {}（ID {}）：补充资料并完成人工评价", escape_markdown(&article.article_number), article.id))
            .collect::<Vec<_>>()
            .join("\n");
        markdown.push_str(&format!("\n## 待评价清单\n\n{lines}\n"));
    }
    markdown.push_str(&render_grounding_appendix(grounding, articles));
    markdown
}
