//! 基于关键字频率的法规分类。
//!
//! 权重与原 `src/services/classifier.ts` 相同：
//! 标题/文件名 3 倍，前 1000 字 2 倍，正文 1 倍。
//! 前 1000 字是正文前缀，因此这段里的命中会再按正文计 1 倍。

use rusqlite::Connection;
use serde_json::Value;

use crate::error::Result;

const TITLE_WEIGHT: i64 = 3;
const FIRST_1000_WEIGHT: i64 = 2;
const BODY_WEIGHT: i64 = 1;
const FIRST_1000_CHARS: usize = 1000;

/// 分类器读取的分类行。`keywords` 对应库里的 JSON 数组。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClassificationCategory {
    pub id: String,
    pub name: String,
    pub parent_id: Option<String>,
    pub level: i64,
    pub keywords: Vec<String>,
}

/// 与原 `ClassificationResult` 对齐。`confidence` 是 0–100 的整数百分比。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClassificationResult {
    pub category_id: Option<String>,
    pub category_name: Option<String>,
    pub parent_category_id: Option<String>,
    pub parent_category_name: Option<String>,
    pub confidence: i64,
    pub matched_keywords: Vec<String>,
}

impl ClassificationResult {
    fn unclassified() -> Self {
        Self {
            category_id: None,
            category_name: None,
            parent_category_id: None,
            parent_category_name: None,
            confidence: 0,
            matched_keywords: Vec::new(),
        }
    }

    /// 写入 `regulation_files.category_confidence` 的值。
    /// 没有分类时保持空，与原导入提交一致。
    pub fn stored_confidence(&self) -> Option<f64> {
        self.category_id.as_ref().map(|_| self.confidence as f64)
    }
}

#[derive(Debug, Clone)]
struct CategoryScore {
    category_id: String,
    category_name: String,
    parent_id: Option<String>,
    parent_name: Option<String>,
    score: i64,
    matched_keywords: Vec<String>,
}

/// 按标题、前 1000 字和正文给分类打分，返回得分最高的分类。
pub fn classify_regulation(
    text: &str,
    file_name: &str,
    regulation_name: &str,
    categories: &[ClassificationCategory],
) -> ClassificationResult {
    let title_text = format!("{file_name} {regulation_name}").to_lowercase();
    let first_1000 = prefix_chars(text, FIRST_1000_CHARS).to_lowercase();
    let body_text = text.to_lowercase();

    let leaf_categories: Vec<&ClassificationCategory> = categories
        .iter()
        .filter(|category| category.level == 2)
        .collect();
    let parent_categories: Vec<&ClassificationCategory> = categories
        .iter()
        .filter(|category| category.level == 1)
        .collect();

    let mut scores = Vec::new();
    for category in &leaf_categories {
        scores.push(score_category(
            category,
            parent_categories
                .iter()
                .find(|parent| parent.id == category.parent_id.as_deref().unwrap_or(""))
                .map(|parent| parent.name.clone()),
            &title_text,
            &first_1000,
            &body_text,
        ));
    }
    for category in &parent_categories {
        scores.push(score_category(
            category,
            None,
            &title_text,
            &first_1000,
            &body_text,
        ));
    }

    scores.sort_by(|left, right| right.score.cmp(&left.score));

    let Some(best) = scores.first() else {
        return ClassificationResult::unclassified();
    };
    if best.score == 0 {
        return ClassificationResult::unclassified();
    }

    let total_score: i64 = scores.iter().map(|score| score.score).sum();
    let confidence = confidence_percent(best.score, total_score);

    if best.parent_id.is_some() {
        return ClassificationResult {
            category_id: Some(best.category_id.clone()),
            category_name: Some(best.category_name.clone()),
            parent_category_id: best.parent_id.clone(),
            parent_category_name: best.parent_name.clone(),
            confidence,
            matched_keywords: best.matched_keywords.clone(),
        };
    }

    let child_scores: Vec<&CategoryScore> = scores
        .iter()
        .filter(|score| score.parent_id.as_deref() == Some(best.category_id.as_str()))
        .collect();
    if let Some(best_child) = child_scores.first() {
        if best_child.score > 0 {
            return ClassificationResult {
                category_id: Some(best_child.category_id.clone()),
                category_name: Some(best_child.category_name.clone()),
                parent_category_id: Some(best.category_id.clone()),
                parent_category_name: Some(best.category_name.clone()),
                confidence: confidence_percent(best_child.score, total_score),
                matched_keywords: best_child.matched_keywords.clone(),
            };
        }
    }

    ClassificationResult {
        category_id: Some(best.category_id.clone()),
        category_name: Some(best.category_name.clone()),
        parent_category_id: None,
        parent_category_name: None,
        confidence,
        matched_keywords: best.matched_keywords.clone(),
    }
}

/// 从企业库读取分类，供导入和手工录入调用 `classify_regulation`。
pub fn load_classification_categories(conn: &Connection) -> Result<Vec<ClassificationCategory>> {
    let mut statement = conn.prepare(
        "SELECT id, name, parent_id, level, keywords
         FROM categories ORDER BY level, sort_order",
    )?;
    let rows = statement.query_map([], |row| {
        let keywords_raw: Option<String> = row.get(4)?;
        Ok(ClassificationCategory {
            id: row.get(0)?,
            name: row.get(1)?,
            parent_id: row.get(2)?,
            level: row.get(3)?,
            keywords: parse_keywords(keywords_raw.as_deref()),
        })
    })?;
    rows.collect::<std::result::Result<Vec<_>, _>>()
        .map_err(Into::into)
}

fn parse_keywords(raw: Option<&str>) -> Vec<String> {
    let Some(raw) = raw.filter(|value| !value.is_empty()) else {
        return Vec::new();
    };
    match serde_json::from_str::<Value>(raw) {
        Ok(Value::Array(items)) => items
            .into_iter()
            .filter_map(|item| item.as_str().map(str::to_string))
            .collect(),
        _ => Vec::new(),
    }
}

fn score_category(
    category: &ClassificationCategory,
    parent_name: Option<String>,
    title_text: &str,
    first_1000: &str,
    body_text: &str,
) -> CategoryScore {
    let mut score = 0;
    let mut matched = Vec::new();
    for keyword in &category.keywords {
        let kw = keyword.to_lowercase();
        if kw.is_empty() {
            continue;
        }
        let title_count = count_matches(title_text, &kw);
        if title_count > 0 {
            score += title_count as i64 * TITLE_WEIGHT;
            push_matched(&mut matched, keyword);
        }
        let first_1000_count = count_matches(first_1000, &kw);
        if first_1000_count > 0 {
            score += first_1000_count as i64 * FIRST_1000_WEIGHT;
            push_matched(&mut matched, keyword);
        }
        let body_count = count_matches(body_text, &kw);
        if body_count > 0 {
            score += body_count as i64 * BODY_WEIGHT;
            push_matched(&mut matched, keyword);
        }
    }
    CategoryScore {
        category_id: category.id.clone(),
        category_name: category.name.clone(),
        parent_id: category.parent_id.clone(),
        parent_name: if category.parent_id.is_some() {
            parent_name
        } else {
            None
        },
        score,
        matched_keywords: matched,
    }
}

fn count_matches(haystack: &str, keyword: &str) -> usize {
    haystack.match_indices(keyword).count()
}

fn push_matched(matched: &mut Vec<String>, keyword: &str) {
    if !matched.iter().any(|item| item == keyword) {
        matched.push(keyword.to_string());
    }
}

fn prefix_chars(text: &str, max: usize) -> String {
    text.chars().take(max).collect()
}

fn confidence_percent(score: i64, total_score: i64) -> i64 {
    if total_score <= 0 {
        return 0;
    }
    (((score as f64 / total_score as f64) * 100.0).round() as i64).min(100)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::init_database;
    use std::fs;
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn category(
        id: &str,
        name: &str,
        parent_id: Option<&str>,
        level: i64,
        keywords: &[&str],
    ) -> ClassificationCategory {
        ClassificationCategory {
            id: id.to_string(),
            name: name.to_string(),
            parent_id: parent_id.map(str::to_string),
            level,
            keywords: keywords
                .iter()
                .map(|keyword| (*keyword).to_string())
                .collect(),
        }
    }

    fn weight_categories() -> Vec<ClassificationCategory> {
        vec![
            category("title-cat", "标题类", None, 1, &["标题词"]),
            category("head-cat", "前文类", None, 1, &["前文词"]),
            category("body-cat", "正文类", None, 1, &["正文词"]),
        ]
    }

    fn pad_after_prefix(prefix: &str, tail: &str) -> String {
        let mut text = prefix.to_string();
        while text.chars().count() < FIRST_1000_CHARS {
            text.push('填');
        }
        text.push_str(tail);
        text
    }

    #[test]
    fn title_hit_scores_three_first_thousand_scores_two_plus_body_and_later_body_scores_one() {
        let title_text = "标题词.pdf 无关法规";
        let first_1000 = "前文词";
        let body_text = "前文词正文词";
        let categories = weight_categories();

        let title = score_category(&categories[0], None, title_text, first_1000, body_text);
        let head = score_category(&categories[1], None, title_text, first_1000, body_text);
        let body = score_category(&categories[2], None, title_text, first_1000, body_text);

        assert_eq!(TITLE_WEIGHT, 3);
        assert_eq!(FIRST_1000_WEIGHT, 2);
        assert_eq!(BODY_WEIGHT, 1);
        assert_eq!(title.score, 3, "标题命中一次只计 3 倍");
        assert_eq!(head.score, 3, "前 1000 字命中一次计 2 倍，正文再计 1 倍");
        assert_eq!(body.score, 1, "1000 字之后的正文命中一次计 1 倍");
    }

    #[test]
    fn title_weight_beats_two_later_body_hits() {
        let categories = weight_categories();
        let text = pad_after_prefix("无关正文", "正文词正文词");
        let result = classify_regulation(&text, "标题词.pdf", "无关法规", &categories);
        assert_eq!(result.category_id.as_deref(), Some("title-cat"));
        assert_eq!(result.confidence, 60);
        assert_eq!(result.matched_keywords, vec!["标题词".to_string()]);
        assert_eq!(result.stored_confidence(), Some(60.0));
    }

    #[test]
    fn first_thousand_weight_beats_two_later_body_hits() {
        let categories = weight_categories();
        let text = pad_after_prefix("前文词", "正文词正文词");
        let result = classify_regulation(&text, "无关.pdf", "无关法规", &categories);
        assert_eq!(result.category_id.as_deref(), Some("head-cat"));
        assert_eq!(result.confidence, 60);
        assert_eq!(result.matched_keywords, vec!["前文词".to_string()]);
    }

    #[test]
    fn unmatched_text_stays_unclassified_with_empty_confidence() {
        let categories = weight_categories();
        let result = classify_regulation("没有关键字", "note.pdf", "普通说明", &categories);
        assert_eq!(result, ClassificationResult::unclassified());
        assert_eq!(result.stored_confidence(), None);
    }

    #[test]
    fn winning_parent_yields_to_its_scoring_child() {
        let categories = vec![
            category("cat-safety", "安全类", None, 1, &["安全生产"]),
            category("cat-env", "环保类", None, 1, &["环境保护"]),
            category(
                "cat-safety-fire",
                "消防类",
                Some("cat-safety"),
                2,
                &["消防"],
            ),
        ];
        let text = pad_after_prefix("无关", "消防");
        let result = classify_regulation(&text, "安全生产.pdf", "安全生产", &categories);
        assert_eq!(result.category_id.as_deref(), Some("cat-safety-fire"));
        assert_eq!(result.category_name.as_deref(), Some("消防类"));
        assert_eq!(result.parent_category_id.as_deref(), Some("cat-safety"));
        assert_eq!(result.parent_category_name.as_deref(), Some("安全类"));
        assert_eq!(result.matched_keywords, vec!["消防".to_string()]);
    }

    #[test]
    fn seeded_fire_regulation_chooses_fire_category() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "vault-compliance-classify-{}-{nanos}",
            std::process::id()
        ));
        fs::create_dir_all(&dir).unwrap();
        let db = init_database(&dir).unwrap();
        let categories = load_classification_categories(db.connection()).unwrap();
        let result = classify_regulation(
            "第一条 消防设施应当保持完好。",
            "消防管理规定.pdf",
            "消防管理规定",
            &categories,
        );
        assert_eq!(result.category_id.as_deref(), Some("cat-safety-fire"));
        assert_eq!(result.category_name.as_deref(), Some("消防类"));
        assert_eq!(result.parent_category_id.as_deref(), Some("cat-safety"));
        assert!(result.confidence > 0);
        assert!(result
            .matched_keywords
            .iter()
            .any(|keyword| keyword == "消防"));
        let _ = fs::remove_dir_all(PathBuf::from(&dir));
    }
}
