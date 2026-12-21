use crate::util::to_iso_ms;

#[derive(Debug, Clone)]
pub struct VaultFileRow {
    pub id: String,
    pub file_name: String,
    pub file_type: String,
    pub upload_time: i64,
    pub regulation_name: String,
    pub publish_org: Option<String>,
    pub publish_date: Option<String>,
    pub effective_date: Option<String>,
}

#[derive(Debug, Clone)]
pub struct VaultArticleRow {
    pub article_number: String,
    pub content: String,
    pub is_compliant: Option<i64>,
    pub judgment_method: Option<String>,
    pub judgment_confidence: Option<f64>,
    pub judgment_time: Option<i64>,
    pub notes: Option<String>,
    pub non_compliance_description: Option<String>,
    pub non_compliance_remediation_plan: Option<String>,
    pub non_compliance_responsible_person: Option<String>,
    pub non_compliance_deadline: Option<String>,
    pub reasoning_source_article_id: Option<String>,
    pub reasoning_source_regulation_name: Option<String>,
    pub reasoning_source_article_number: Option<String>,
    pub reasoning_similarity: Option<f64>,
}

pub fn escape_markdown(text: &str) -> String {
    if text.is_empty() {
        return String::new();
    }
    text.replace('\\', "\\\\")
        .replace('[', "\\[")
        .replace(']', "\\]")
        .replace('|', "\\|")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

fn opt<'a>(value: Option<&'a str>) -> &'a str {
    value.unwrap_or("")
}

pub fn generate_regulation_markdown(file: &VaultFileRow, articles: &[VaultArticleRow]) -> String {
    let mut md = format!(
        "---\nid: \"{}\"\nfileName: \"{}\"\nfileType: \"{}\"\nuploadTime: {}\nregulationName: \"{}\"\npublishOrg: \"{}\"\npublishDate: \"{}\"\neffectiveDate: \"{}\"\n---\n\n# {}\n\n> 发布机构：{} | 发布日期：{} | 生效日期：{}\n\n---\n\n",
        file.id,
        escape_markdown(&file.file_name),
        file.file_type,
        file.upload_time,
        escape_markdown(&file.regulation_name),
        escape_markdown(opt(file.publish_org.as_deref())),
        opt(file.publish_date.as_deref()),
        opt(file.effective_date.as_deref()),
        escape_markdown(&file.regulation_name),
        escape_markdown(file.publish_org.as_deref().filter(|t| !t.is_empty()).unwrap_or("未知")),
        file.publish_date.as_deref().filter(|t| !t.is_empty()).unwrap_or("未知"),
        file.effective_date.as_deref().filter(|t| !t.is_empty()).unwrap_or("未知")
    );
    for article in articles {
        let status = match article.is_compliant {
            Some(1) => "合规",
            Some(0) => "不合规",
            _ => "未判定",
        };
        let method = match article.judgment_method.as_deref() {
            Some("auto") => "自动判定",
            Some("manual") => "人工判定",
            _ => "待确认",
        };
        md.push_str(&format!("## {} - {status}\n\n{}\n\n**判定方式**：{method}", escape_markdown(&article.article_number), escape_markdown(&article.content)));
        if let Some(confidence) = article.judgment_confidence.filter(|value| *value != 0.0) {
            md.push_str(&format!("  **置信度**：{confidence}%"));
        }
        md.push('\n');
        if let Some(notes) = article.notes.as_deref().filter(|text| !text.is_empty()) {
            md.push_str(&format!("**备注**：{}\n", escape_markdown(notes)));
        }
        if article.is_compliant == Some(0) {
            if let Some(description) = article.non_compliance_description.as_deref().filter(|text| !text.is_empty()) {
                md.push_str(&format!(
                    "\n**不合规情况**：{}\n**整改措施**：{}\n**负责人**：{}\n**完成时间**：{}\n",
                    escape_markdown(description),
                    escape_markdown(article.non_compliance_remediation_plan.as_deref().filter(|t| !t.is_empty()).unwrap_or("未填写")),
                    escape_markdown(article.non_compliance_responsible_person.as_deref().filter(|t| !t.is_empty()).unwrap_or("未指定")),
                    article.non_compliance_deadline.as_deref().filter(|t| !t.is_empty()).unwrap_or("未设置")
                ));
            }
        }
        md.push_str("\n---\n\n");
    }
    md
}

pub fn generate_assessment_markdown(file: &VaultFileRow, articles: &[VaultArticleRow]) -> String {
    let compliant = articles.iter().filter(|a| a.is_compliant == Some(1)).count();
    let non_compliant = articles.iter().filter(|a| a.is_compliant == Some(0)).count();
    let unjudged = articles.iter().filter(|a| a.is_compliant.is_none()).count();
    let applicable = articles.len() - articles.iter().filter(|a| a.judgment_method.as_deref() == Some("not_applicable")).count();
    let rate = if applicable > 0 { (compliant as f64 / applicable as f64) * 100.0 } else { 0.0 };
    let rate_text = crate::util::to_fixed_1(rate);
    let mut md = format!(
        "---\nid: \"{}\"\nregulationFileId: \"{}\"\nregulationName: \"{}\"\nassessmentTime: {}\ncomplianceRate: {rate_text}\ntotalArticles: {}\ncompliantCount: {compliant}\nnonCompliantCount: {non_compliant}\nunjudgedCount: {unjudged}\n---\n\n# 合规评价记录：{}\n\n> 合规率：{rate_text}% | 总条款：{} | 合规：{compliant} | 不合规：{non_compliant} | 待判定：{unjudged}\n\n---\n\n",
        file.id,
        file.id,
        escape_markdown(&file.regulation_name),
        crate::util::now_ms(),
        articles.len(),
        escape_markdown(&file.regulation_name),
        articles.len()
    );
    for article in articles {
        let status = match article.is_compliant {
            Some(1) => "合规",
            Some(0) => "不合规",
            _ => "待人工复核",
        };
        let method = match article.judgment_method.as_deref() {
            Some("auto") => "自动判定",
            Some("manual") => "人工判定",
            _ => "待确认",
        };
        let when = article.judgment_time.map(to_iso_ms).unwrap_or_else(|| "未判定".into());
        md.push_str(&format!("## {status} - {}\n\n**判定方式**：{method}  **判定时间**：{when}\n", escape_markdown(&article.article_number)));
        if article.reasoning_source_article_id.is_some() {
            md.push_str(&format!(
                "**推理依据**：匹配到《{}》{}（相似度 {}%）\n",
                escape_markdown(article.reasoning_source_regulation_name.as_deref().unwrap_or("")),
                escape_markdown(article.reasoning_source_article_number.as_deref().unwrap_or("")),
                article.reasoning_similarity.unwrap_or(0.0)
            ));
        }
        if article.is_compliant == Some(0) {
            md.push_str(&format!(
                "**不合规情况**：{}\n**整改措施**：{}\n**负责人**：{}  **完成时间**：{}\n",
                escape_markdown(article.non_compliance_description.as_deref().filter(|t| !t.is_empty()).unwrap_or("未填写")),
                escape_markdown(article.non_compliance_remediation_plan.as_deref().filter(|t| !t.is_empty()).unwrap_or("未填写")),
                escape_markdown(article.non_compliance_responsible_person.as_deref().filter(|t| !t.is_empty()).unwrap_or("未指定")),
                article.non_compliance_deadline.as_deref().filter(|t| !t.is_empty()).unwrap_or("未设置")
            ));
        }
        md.push_str("\n---\n\n");
    }
    md
}
