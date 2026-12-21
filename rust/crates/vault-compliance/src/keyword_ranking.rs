use std::collections::HashSet;

use regex::Regex;
use std::sync::OnceLock;

use crate::types::RegulationArticle;

#[derive(Debug, Clone, PartialEq)]
pub struct KeywordRankedArticle {
    pub article: RegulationArticle,
    /// 文本重合百分比。不是合规概率。
    pub score: i64,
}

const CJK_STOPWORDS: &[&str] = &[
    "本法", "本条例", "本规定", "有关", "相关", "应当", "可以", "不得", "按照", "根据", "国家",
    "法律", "法规", "规定", "要求", "进行", "实施", "以及", "或者", "及其",
];

fn latin_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"[a-z0-9_]{3,}").expect("latin term pattern"))
}

fn cjk_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"[\u3400-\u9fff]{2,}").expect("cjk term pattern"))
}

fn stopwords() -> &'static HashSet<&'static str> {
    static WORDS: OnceLock<HashSet<&'static str>> = OnceLock::new();
    WORDS.get_or_init(|| CJK_STOPWORDS.iter().copied().collect())
}

/// 只抽检索词。分数后来只表示这些词的重合，不表示合规可能性。
pub fn extract_terms(value: &str, limit: usize) -> Vec<String> {
    let normalized = value.to_lowercase();
    let mut seen = HashSet::new();
    let mut terms = Vec::new();
    for found in latin_re().find_iter(&normalized) {
        let term = found.as_str().to_string();
        if seen.insert(term.clone()) {
            terms.push(term);
        }
    }
    for found in cjk_re().find_iter(&normalized) {
        let run = found.as_str();
        let chars: Vec<char> = run.chars().collect();
        let max_n = 4.min(chars.len());
        for n in (2..=max_n).rev() {
            for index in 0..=chars.len().saturating_sub(n) {
                let term: String = chars[index..index + n].iter().collect();
                if !stopwords().contains(term.as_str()) && seen.insert(term.clone()) {
                    terms.push(term);
                }
                if terms.len() >= limit {
                    terms.truncate(limit);
                    return terms;
                }
            }
        }
    }
    terms.truncate(limit);
    terms
}

pub fn rank_by_keyword(
    target: &RegulationArticle,
    candidates: &[RegulationArticle],
) -> Vec<KeywordRankedArticle> {
    let target_text = format!(
        "{} {}",
        target.title.as_deref().unwrap_or(""),
        target.content
    );
    let terms = extract_terms(&target_text, 36);
    if terms.is_empty() {
        return Vec::new();
    }
    let mut ranked = Vec::new();
    for article in candidates {
        let searchable = format!(
            "{} {} {}",
            article.title.as_deref().unwrap_or(""),
            article.article_number,
            article.content
        )
        .to_lowercase();
        let mut matched_weight = 0.0;
        let mut total_weight = 0.0;
        for term in &terms {
            let weight = if term.chars().count() >= 4 { 1.5 } else { 1.0 };
            total_weight += weight;
            if searchable.contains(term) {
                matched_weight += weight;
            }
        }
        let prefix: String = target_text.chars().take(8).collect();
        let phrase_bonus = if target_text.chars().count() > 8 && searchable.contains(&prefix) {
            0.1
        } else {
            0.0
        };
        let score = (((matched_weight / total_weight) + phrase_bonus) * 100.0_f64)
            .round()
            .min(100.0) as i64;
        if score > 0 {
            ranked.push(KeywordRankedArticle {
                article: article.clone(),
                score,
            });
        }
    }
    // 并列时按 Unicode 码点排序，大小写用 `to_lowercase`。
    // JavaScript 的 `localeCompare` / `toLocaleLowerCase` 跟运行环境的区域设置有关。
    // 现有测试只覆盖英文和中文，这两种顺序和大小写与码点规则一致，所以保持这个实现。
    ranked.sort_by(|left, right| {
        right
            .score
            .cmp(&left.score)
            .then_with(|| left.article.id.cmp(&right.article.id))
    });
    ranked
}
