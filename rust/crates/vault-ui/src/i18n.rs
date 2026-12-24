//! 界面语言。中文源串是键；缺译时显示中文源串。

use std::collections::HashMap;
use std::sync::OnceLock;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Locale {
    ZhCn,
    En,
}

impl Locale {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::ZhCn => "zh-CN",
            Self::En => "en",
        }
    }

    pub fn parse(value: &str) -> Self {
        if value == "en" {
            Self::En
        } else {
            Self::ZhCn
        }
    }
}

fn dictionary() -> &'static HashMap<String, String> {
    static DICT: OnceLock<HashMap<String, String>> = OnceLock::new();
    DICT.get_or_init(|| {
        serde_json::from_str(include_str!("../assets/en.json")).unwrap_or_default()
    })
}

pub fn tr(locale: Locale, source: &str) -> String {
    if locale == Locale::ZhCn {
        return source.to_string();
    }
    dictionary()
        .get(source)
        .cloned()
        .unwrap_or_else(|| source.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_english_falls_back_to_chinese_source() {
        assert_eq!(
            tr(Locale::En, "法规合规智能体检系统"),
            "Regulatory compliance assessment"
        );
        assert_eq!(
            tr(Locale::En, "这是一条没有英文对照的源串"),
            "这是一条没有英文对照的源串"
        );
        assert_eq!(tr(Locale::ZhCn, "法规合规"), "法规合规");
    }
}
