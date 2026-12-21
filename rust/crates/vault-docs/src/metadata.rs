//! 从法规正文提取名称、机构和日期。规则与 `metadata-extractor.ts` 一致。

use regex::Regex;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ExtractedMetadata {
    pub regulation_name: String,
    pub publish_org: String,
    pub publish_date: String,
    pub effective_date: String,
}

pub fn extract(full_text: &str, file_name: &str) -> ExtractedMetadata {
    ExtractedMetadata {
        regulation_name: regulation_name(full_text, file_name),
        publish_org: publish_org(full_text),
        publish_date: publish_date(full_text),
        effective_date: effective_date(full_text),
    }
}

fn regulation_name(full_text: &str, file_name: &str) -> String {
    let first = full_text
        .lines()
        .find(|line| !line.trim().is_empty())
        .unwrap_or("")
        .trim();
    let stripped = Regex::new(r"^#+\s*")
        .unwrap()
        .replace(first, "")
        .into_owned();
    if !stripped.is_empty() {
        return stripped;
    }
    Regex::new(r"\.(pdf|docx)$")
        .unwrap()
        .replace_all(file_name, "")
        .into_owned()
}

fn publish_org(full_text: &str) -> String {
    let patterns = [
        r"（([^）]*人民代表大会常务委员会[^）]*)）",
        r"（([^）]*国务院[^）]*)）",
        r"（([^）]*部[^）]*令[^）]*)）",
        r"（([^）]*部[^）]*)）",
    ];
    for pattern in patterns {
        if let Some(caps) = Regex::new(pattern).unwrap().captures(full_text) {
            return caps.get(1).map(|m| m.as_str()).unwrap_or("").to_string();
        }
    }
    String::new()
}

fn publish_date(full_text: &str) -> String {
    let patterns = [
        r"([0-9]{4})年([0-9]{1,2})月([0-9]{1,2})日",
        r"通过日期[：:]\s*([0-9]{4}[-/][0-9]{1,2}[-/][0-9]{1,2})",
    ];
    format_date(full_text, &patterns)
}

fn effective_date(full_text: &str) -> String {
    let patterns = [
        r"(?:施行|生效)[日期：]*[自从]*\s*([0-9]{4})年([0-9]{1,2})月([0-9]{1,2})日",
        r"(?:施行|生效)[日期：]*\s*([0-9]{4}[-/][0-9]{1,2}[-/][0-9]{1,2})",
    ];
    format_date(full_text, &patterns)
}

fn format_date(full_text: &str, patterns: &[&str]) -> String {
    for pattern in patterns {
        if let Some(caps) = Regex::new(pattern).unwrap().captures(full_text) {
            if caps.len() == 4 {
                let year = caps.get(1).unwrap().as_str();
                let month = caps.get(2).unwrap().as_str();
                let day = caps.get(3).unwrap().as_str();
                return format!("{year}-{month:0>2}-{day:0>2}");
            }
            return caps
                .get(1)
                .map(|m| m.as_str().to_string())
                .unwrap_or_default();
        }
    }
    String::new()
}
