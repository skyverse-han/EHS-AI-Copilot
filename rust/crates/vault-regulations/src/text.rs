use std::sync::OnceLock;

use regex::Regex;

/// ECMAScript `WhiteSpace` and `LineTerminator`, which `\s` and `trim` use.
pub(crate) fn is_js_whitespace(ch: char) -> bool {
    matches!(
        ch,
        '\t' | '\n'
            | '\u{000B}'
            | '\u{000C}'
            | '\r'
            | ' '
            | '\u{00A0}'
            | '\u{1680}'
            | '\u{2028}'
            | '\u{2029}'
            | '\u{202F}'
            | '\u{205F}'
            | '\u{3000}'
            | '\u{FEFF}'
    ) || ('\u{2000}'..='\u{200A}').contains(&ch)
}

pub(crate) fn js_trim(value: &str) -> &str {
    value.trim_matches(is_js_whitespace)
}

fn is_han(ch: char) -> bool {
    static HAN: OnceLock<Regex> = OnceLock::new();
    let han = HAN.get_or_init(|| Regex::new(r"\p{Script=Han}").expect("han script"));
    let mut buf = [0u8; 4];
    han.is_match(ch.encode_utf8(&mut buf))
}

fn touches_cjk(ch: char) -> bool {
    is_han(ch)
        || matches!(
            ch,
            '，' | '。' | '；' | '、' | '：' | '！' | '？' | '（' | '）'
        )
}

/// Collapse whitespace, then drop spaces that sit against Han text or Chinese punctuation.
pub(crate) fn normalize_text(value: &str) -> String {
    let trimmed = js_trim(value);
    let mut collapsed = String::new();
    let mut pending_space = false;
    let mut started = false;
    for ch in trimmed.chars() {
        if is_js_whitespace(ch) {
            if started {
                pending_space = true;
            }
            continue;
        }
        if pending_space {
            collapsed.push(' ');
            pending_space = false;
        }
        collapsed.push(ch);
        started = true;
    }
    let chars: Vec<char> = collapsed.chars().collect();
    let mut out = String::new();
    for (index, &ch) in chars.iter().enumerate() {
        if ch == ' ' {
            let before = index > 0 && touches_cjk(chars[index - 1]);
            let after = index + 1 < chars.len() && touches_cjk(chars[index + 1]);
            if before || after {
                continue;
            }
        }
        out.push(ch);
    }
    out
}

fn fullwidth_to_half(ch: char) -> char {
    match ch {
        '０'..='９' | '（' | '）' | '．' => char::from_u32(ch as u32 - 0xFEE0).unwrap_or(ch),
        other => other,
    }
}

fn half_punct_to_full(ch: char) -> char {
    match ch {
        ',' | ':' | ';' | '!' | '?' | '(' | ')' => char::from_u32(ch as u32 + 0xFEE0).unwrap_or(ch),
        other => other,
    }
}

fn unwrap_wrapping_parens(value: &str) -> String {
    let mut chars = value.chars();
    if chars.next() != Some('(') || value.chars().next_back() != Some(')') {
        return value.to_string();
    }
    let inner: String = value
        .chars()
        .skip(1)
        .take(value.chars().count().saturating_sub(2))
        .collect();
    if inner.is_empty() || inner.contains('(') || inner.contains(')') {
        return value.to_string();
    }
    format!("({})", js_trim(&inner))
}

/// 合并常见的数字宽度和排版空白。保留编号层级、标点和原有编号体系。
pub(crate) fn normalize_number(value: &str) -> String {
    let converted: String = normalize_text(value)
        .chars()
        .map(fullwidth_to_half)
        .collect();
    unwrap_wrapping_parens(&converted)
}

/// 同一标点的全角和半角排版等价，保留标点本身和正文用字。
pub(crate) fn comparable_article_text(value: &str) -> String {
    let widened: String = value.chars().map(half_punct_to_full).collect();
    normalize_text(&widened)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pairs_equivalent_numbers_and_punctuation() {
        assert_eq!(normalize_number("  第 一 条  "), normalize_number("第一条"));
        assert_eq!(normalize_number("（ 1 ）"), normalize_number("(1)"));
        assert_eq!(normalize_number("第１条"), normalize_number("第1条"));
        assert_eq!(
            comparable_article_text("切断电源， 验电"),
            comparable_article_text("切断电源，验电")
        );
        assert_eq!(
            comparable_article_text("hello, world"),
            comparable_article_text("hello，world")
        );
        assert_ne!(
            comparable_article_text("结束."),
            comparable_article_text("结束。")
        );
    }
}
