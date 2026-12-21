//! 条款识别。半开区间和法定条序列与 `article-identifier.ts` 一致。

use fancy_regex::Regex as Fancy;
use regex::Regex;
use std::sync::LazyLock;

use crate::text::{clean_text, cleaned_substring, fix_ocr_errors, SHORT_CONTENT_THRESHOLD};
use crate::utf16;

const HIGH_LEVEL: &[&str] = &["chapter", "section", "article"];
const LOW_LEVEL: &[&str] = &["bracket_num", "chinese_num", "arabic_num"];
const LEGAL_NUMBER: &str = r"[一二三四五六七八九十百千零〇两0-9]+";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ArticleInfo {
    pub article_number: String,
    pub content: String,
    pub format: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ArticleInfoWithSpan {
    pub article_number: String,
    pub content: String,
    pub format: String,
    pub text_start: usize,
    pub text_end: usize,
}

#[derive(Clone, Debug)]
struct ArticleMatch {
    index: usize,
    header: String,
    length: usize,
    format: String,
    ordinal: Option<u64>,
}

#[derive(Clone, Copy, Debug, Default)]
pub struct ArticleIdentificationOptions {
    /// 仅对新 PDF 尝试确认连续的法定条序列，无法确认时沿用通用识别。
    pub legal_pdf_structure: bool,
}

pub struct ArticleIdentifier;

impl ArticleIdentifier {
    pub fn new() -> Self {
        Self
    }

    pub fn identify(&self, text: &str) -> Vec<ArticleInfo> {
        let cleaned = preprocess(text);
        let matches = find_article_matches(&cleaned);
        let articles = build_articles(&matches, &cleaned);
        post_process(articles)
    }

    pub fn identify_with_spans(
        &self,
        normalized_text: &str,
        options: ArticleIdentificationOptions,
    ) -> Vec<ArticleInfoWithSpan> {
        if options.legal_pdf_structure {
            if let Some(legal) = find_legal_article_sequence(normalized_text) {
                return build_legal_articles(normalized_text, &legal);
            }
        }
        let matches = deduplicate(find_article_matches(normalized_text));
        if matches.is_empty() {
            return Vec::new();
        }
        let mut articles = Vec::new();
        for (i, article_match) in matches.iter().enumerate() {
            let content_start = article_match.index + article_match.length;
            let content_end = matches
                .get(i + 1)
                .map(|next| next.index)
                .unwrap_or_else(|| utf16::len(normalized_text));
            let content = cleaned_substring(normalized_text, content_start, content_end);
            if utf16::len(&content) >= 2 {
                articles.push(ArticleInfoWithSpan {
                    article_number: article_match.header.clone(),
                    content,
                    format: article_match.format.clone(),
                    text_start: article_match.index,
                    text_end: content_end,
                });
            }
        }
        post_process_spans(articles)
    }
}

impl Default for ArticleIdentifier {
    fn default() -> Self {
        Self::new()
    }
}

fn preprocess(text: &str) -> String {
    let cleaned = clean_text(text);
    let lines = cleaned
        .split('\n')
        .map(|line| line.trim_start())
        .collect::<Vec<_>>()
        .join("\n");
    let joined = Regex::new(r"(第[一二三四五六七八九十百千零0-9]+)\s+(条|章|节)")
        .unwrap()
        .replace_all(&lines, "${1}${2}")
        .into_owned();
    fix_ocr_errors(&joined)
}

fn patterns() -> Vec<(&'static str, Regex)> {
    vec![
        (
            "chapter",
            Regex::new(r"第([一二三四五六七八九十百千零0-9]+)章").unwrap(),
        ),
        (
            "section",
            Regex::new(r"第([一二三四五六七八九十百千零0-9]+)节").unwrap(),
        ),
        (
            "article",
            Regex::new(r"第([一二三四五六七八九十百千零0-9]+)条").unwrap(),
        ),
        (
            "bracket_num",
            Regex::new(r"（([一二三四五六七八九十百零]+)）").unwrap(),
        ),
        (
            "chinese_num",
            Regex::new(r"(?m)^([一二三四五六七八九十百零]+)、").unwrap(),
        ),
        (
            "arabic_num",
            Regex::new(r"(?m)^([0-9]{1,2})[.、．]").unwrap(),
        ),
    ]
}

fn find_article_matches(text: &str) -> Vec<ArticleMatch> {
    let mut all = Vec::new();
    for (format, pattern) in patterns() {
        for found in pattern.find_iter(text) {
            let raw = found.as_str();
            let header = raw.trim();
            all.push(ArticleMatch {
                index: utf16::index_at(text, found.start()),
                header: header.to_string(),
                length: utf16::len(header),
                format: format.to_string(),
                ordinal: None,
            });
        }
    }
    all.sort_by(|a, b| a.index.cmp(&b.index));
    all
}

fn deduplicate(matches: Vec<ArticleMatch>) -> Vec<ArticleMatch> {
    let mut deduped: Vec<ArticleMatch> = Vec::new();
    for article_match in matches {
        if let Some(last) = deduped.last() {
            if article_match.index >= last.index + last.length {
                deduped.push(article_match);
            } else if article_match.format == "article" && last.format != "article" {
                *deduped.last_mut().unwrap() = article_match;
            }
        } else {
            deduped.push(article_match);
        }
    }
    deduped
}

fn build_articles(matches: &[ArticleMatch], text: &str) -> Vec<ArticleInfo> {
    let deduped = deduplicate(matches.to_vec());
    let mut articles = Vec::new();
    for (i, article_match) in deduped.iter().enumerate() {
        let start = article_match.index + article_match.length;
        let end = deduped
            .get(i + 1)
            .map(|next| next.index)
            .unwrap_or_else(|| utf16::len(text));
        let content = cleaned_substring(text, start, end);
        if utf16::len(&content) >= 2 {
            articles.push(ArticleInfo {
                article_number: article_match.header.clone(),
                content,
                format: article_match.format.clone(),
            });
        }
    }
    articles
}

fn is_higher_level(current: &str, next: &str) -> bool {
    HIGH_LEVEL.contains(&current) && LOW_LEVEL.contains(&next)
}

fn post_process(articles: Vec<ArticleInfo>) -> Vec<ArticleInfo> {
    let mut result = Vec::new();
    let mut i = 0;
    while i < articles.len() {
        let article = &articles[i];
        let trimmed = article.content.trim();
        if Regex::new(r"^[0-9]+$").unwrap().is_match(trimmed) && utf16::len(trimmed) <= 4 {
            i += 1;
            continue;
        }
        if utf16::len(&article.content) < SHORT_CONTENT_THRESHOLD && i + 1 < articles.len() {
            let next = &articles[i + 1];
            if is_higher_level(&article.format, &next.format) {
                result.push(ArticleInfo {
                    article_number: article.article_number.clone(),
                    content: format!(
                        "{}\n{} {}",
                        article.content, next.article_number, next.content
                    ),
                    format: article.format.clone(),
                });
                i += 2;
                continue;
            }
        }
        result.push(article.clone());
        i += 1;
    }
    result
}

fn post_process_spans(articles: Vec<ArticleInfoWithSpan>) -> Vec<ArticleInfoWithSpan> {
    let mut result = Vec::new();
    let mut i = 0;
    while i < articles.len() {
        let article = &articles[i];
        let trimmed = article.content.trim();
        if Regex::new(r"^[0-9]+$").unwrap().is_match(trimmed) && utf16::len(trimmed) <= 4 {
            i += 1;
            continue;
        }
        if utf16::len(&article.content) < SHORT_CONTENT_THRESHOLD && i + 1 < articles.len() {
            let next = &articles[i + 1];
            if is_higher_level(&article.format, &next.format) {
                result.push(ArticleInfoWithSpan {
                    article_number: article.article_number.clone(),
                    content: format!(
                        "{}\n{} {}",
                        article.content, next.article_number, next.content
                    ),
                    format: article.format.clone(),
                    text_start: article.text_start,
                    text_end: next.text_end,
                });
                i += 2;
                continue;
            }
        }
        result.push(article.clone());
        i += 1;
    }
    result
}

fn legal_ordinal(value: &str) -> u64 {
    if Regex::new(r"^[0-9]+$").unwrap().is_match(value) {
        return value.parse().unwrap_or(0);
    }
    let mut total = 0u64;
    let mut digit = 0u64;
    for ch in value.chars() {
        let unit = match ch {
            '十' => Some(10),
            '百' => Some(100),
            '千' => Some(1000),
            _ => None,
        };
        if let Some(unit) = unit {
            total += (if digit == 0 { 1 } else { digit }) * unit;
            digit = 0;
        } else {
            digit = match ch {
                '零' | '〇' => 0,
                '一' => 1,
                '二' | '两' => 2,
                '三' => 3,
                '四' => 4,
                '五' => 5,
                '六' => 6,
                '七' => 7,
                '八' => 8,
                '九' => 9,
                _ => 0,
            };
        }
    }
    total + digit
}

fn find_legal_article_sequence(text: &str) -> Option<Vec<ArticleMatch>> {
    let pattern = Fancy::new(&format!(
        r"(?m)^[ \t　]*(?:第{LEGAL_NUMBER}[章节][ \t　]+[^。；;！？!?：:\n\r]{{1,40}}[ \t　]+)?(第({LEGAL_NUMBER})[ \t　]*条)(?=[ \t　\n\r])"
    ))
    .ok()?;
    let dots = Regex::new(r"[.．·…]{2,}|\s[0-9]+\s*$").unwrap();
    let digits_only = Regex::new(r"^[0-9]+$").unwrap();
    let reference = Regex::new(r"^(?:规定|所称|的规定)").unwrap();
    let mut candidates = Vec::new();
    for found in pattern.captures_iter(text).flatten() {
        let full = found.get(0)?.as_str();
        let header_raw = found.get(1)?.as_str();
        let number = found.get(2)?.as_str();
        let header_at = full.rfind(header_raw)?;
        let byte = found.get(0)?.start() + header_at;
        let index = utf16::index_at(text, byte);
        let header_len = utf16::len(header_raw);
        let line_end =
            utf16::find(&utf16::slice(text, index, utf16::len(text)), "\n").map(|rel| index + rel);
        let rest_end = line_end.unwrap_or_else(|| utf16::len(text));
        let rest = utf16::slice(text, index + header_len, rest_end)
            .trim()
            .to_string();
        let next_at = line_end
            .map(|pos| pos + 1)
            .unwrap_or_else(|| utf16::len(text));
        if (rest.is_empty() && next_heading_or_end(text, next_at))
            || dots.is_match(&rest)
            || digits_only.is_match(&rest)
            || reference.is_match(&rest)
        {
            continue;
        }
        candidates.push(ArticleMatch {
            index,
            header: Regex::new(r"[ \t　]")
                .unwrap()
                .replace_all(header_raw, "")
                .into_owned(),
            length: header_len,
            format: "article".to_string(),
            ordinal: Some(legal_ordinal(number)),
        });
    }

    let n = candidates.len();
    if n == 0 {
        return None;
    }
    let mut lengths = vec![0i32; n];
    let mut body_scores = vec![0i32; n];
    let mut previous = vec![-1i32; n];
    let mut consecutive = vec![1i32; n];
    let mut best = -1i32;
    for i in 0..n {
        let mut predecessor = -1i32;
        consecutive[i] = 1;
        for j in 0..i {
            let better = predecessor < 0
                || lengths[j] > lengths[predecessor as usize]
                || (lengths[j] == lengths[predecessor as usize]
                    && body_scores[j] > body_scores[predecessor as usize]);
            if candidates[j].ordinal < candidates[i].ordinal && better {
                predecessor = j as i32;
            }
            if candidates[j].ordinal.unwrap_or(0) + 1 == candidates[i].ordinal.unwrap_or(0) {
                consecutive[i] = consecutive[i].max(consecutive[j] + 1);
            }
        }
        previous[i] = predecessor;
        lengths[i] = if predecessor < 0 {
            1
        } else {
            lengths[predecessor as usize] + 1
        };
        let body_end = candidates
            .get(i + 1)
            .map(|next| next.index)
            .unwrap_or_else(|| utf16::len(text));
        let body = utf16::slice(text, candidates[i].index + candidates[i].length, body_end);
        let punct = body.chars().any(|ch| "。；;！？!?".contains(ch));
        body_scores[i] = (if predecessor < 0 {
            0
        } else {
            body_scores[predecessor as usize]
        }) + i32::from(punct);
        if best < 0
            || lengths[i] > lengths[best as usize]
            || (lengths[i] == lengths[best as usize] && body_scores[i] > body_scores[best as usize])
        {
            best = i as i32;
        }
    }
    if best < 0 || !consecutive.iter().any(|length| *length >= 3) {
        return None;
    }
    let mut sequence = Vec::new();
    let mut cursor = best;
    while cursor >= 0 {
        sequence.push(candidates[cursor as usize].clone());
        cursor = previous[cursor as usize];
    }
    sequence.reverse();
    Some(sequence)
}

fn next_heading_or_end(text: &str, utf16_pos: usize) -> bool {
    static PATTERN: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(&format!(r"^\s*(?:第{LEGAL_NUMBER}[条章节]|$)")).unwrap());
    let rest = utf16::slice(text, utf16_pos, utf16::len(text));
    PATTERN.is_match(&rest)
}

fn chapter_suffix_start(tail: &str) -> Option<usize> {
    static PATTERN: LazyLock<Fancy> = LazyLock::new(|| {
        let chapter_title = format!(r"第{LEGAL_NUMBER}[章节][ \t　]+[^。；;！？!?：:\n\r]{{1,40}}");
        let split_chapter =
            format!(r"第{LEGAL_NUMBER}[章节][ \t　]*[\n\r]+[ \t　]*[^。；;！？!?：:\n\r]{{1,40}}");
        Fancy::new(&format!(
            r"(?:^|[\n\r]|(?<=[。！？!?]))[ \t　]*(?:{chapter_title}|{split_chapter})\s*$"
        ))
        .expect("章标题后缀正则应可编译")
    });
    let found = PATTERN.find(tail).ok().flatten()?;
    Some(utf16::index_at(tail, found.start()))
}

fn build_legal_articles(text: &str, matches: &[ArticleMatch]) -> Vec<ArticleInfoWithSpan> {
    let mut articles = Vec::new();
    for (i, article_match) in matches.iter().enumerate() {
        let start = article_match.index + article_match.length;
        let mut end = matches
            .get(i + 1)
            .map(|next| next.index)
            .unwrap_or_else(|| utf16::len(text));
        loop {
            let tail = utf16::slice(text, start, end);
            match chapter_suffix_start(&tail) {
                Some(index) if start + index < end => end = start + index,
                _ => break,
            }
        }
        while end > start
            && utf16::char_before(text, end).is_some_and(crate::text::is_js_whitespace)
        {
            let ch = utf16::char_before(text, end).unwrap();
            end -= ch.len_utf16();
        }
        let content = cleaned_substring(text, start, end);
        if utf16::len(&content) >= 2 {
            articles.push(ArticleInfoWithSpan {
                article_number: article_match.header.clone(),
                content,
                format: "article".to_string(),
                text_start: article_match.index,
                text_end: end,
            });
        }
    }
    articles
}
