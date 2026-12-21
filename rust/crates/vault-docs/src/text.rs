//! 文本清洗、页眉页脚和 OCR 归一化。规则与 `text-processor.ts`、`base-parser.ts` 一致。

use fancy_regex::Regex as Fancy;
use regex::Regex;
use std::sync::LazyLock;

pub const MAX_FILE_SIZE: usize = 100 * 1024 * 1024;
pub const OCR_MIN_HAN_CHARS: usize = 4;
pub const OCR_MIN_LATIN_LETTERS: usize = 8;
pub const MIN_CHINESE_CHARS: usize = 30;
pub const MIN_TOTAL_CHARS: usize = 80;
pub const GAP_THRESHOLD_RATIO: f64 = 0.3;
pub const DEFAULT_CHAR_HEIGHT: f64 = 10.0;
pub const SHORT_CONTENT_THRESHOLD: usize = 10;

const HAN_GAP: &str = r"(?<=\p{Script=Han})[ \t\u{00a0}\u{3000}]+(?=\p{Script=Han})";
const DIGIT_GAP: &str = r"第[ \t\u{00a0}\u{3000}]*([0-9](?:[ \t\u{00a0}\u{3000}]*[0-9])*)[ \t\u{00a0}\u{3000}]*(?=[条章节])";

fn fancy(pattern: &str) -> Fancy {
    Fancy::new(pattern).expect("正则应可编译")
}

fn plain(pattern: &str) -> Regex {
    Regex::new(pattern).expect("正则应可编译")
}

pub fn has_substantial_text(text: &str) -> bool {
    let cleaned = plain(r"\s+").replace_all(text, "");
    let chinese = plain(r"[\u4e00-\u9fff]").find_iter(&cleaned).count();
    let total = super::utf16::len(&cleaned);
    chinese >= MIN_CHINESE_CHARS || total >= MIN_TOTAL_CHARS
}

pub fn filter_headers_footers(page_text: &str) -> String {
    let numbered = plain(r"^[-－—–]\s*[0-9]{1,4}\s*[-－—–]$");
    let page_label = plain(r"^第\s*[0-9]+\s*页");
    let rule = plain(r"^[-—\s]+$");
    page_text
        .split('\n')
        .filter(|line| {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                return true;
            }
            if plain(r"^[0-9]+$").is_match(trimmed) && super::utf16::len(trimmed) <= 4 {
                return false;
            }
            if numbered.is_match(trimmed) || page_label.is_match(trimmed) || rule.is_match(trimmed)
            {
                return false;
            }
            true
        })
        .collect::<Vec<_>>()
        .join("\n")
}

pub fn clean_text(text: &str) -> String {
    let newlines = text.replace("\r\n", "\n").replace('\r', "\n");
    let spaces = plain(r"[ \t]+").replace_all(&newlines, " ");
    plain(r"\n{3,}").replace_all(&spaces, "\n\n").into_owned()
}

/// `PARSER_CONSTANTS.OCR_FIXES`，供 `identify()` 预处理使用。
pub fn fix_ocr_errors(text: &str) -> String {
    let steps = [
        (r"(第[一二三四五六七八九十百千零0-9]+)茶", "${1}条"),
        (r"筹([一二三四五六七八九十百千零0-9]+条)", "第${1}"),
        (r"筹([一二三四五六七八九十百千零0-9]+)茶", "第${1}条"),
        (r"(第[一二三四五六七八九十百千零0-9]+)拿", "${1}章"),
        (r"(第[一二三四五六七八九十百千零0-9]+)芳", "${1}节"),
    ];
    let mut fixed = text.to_string();
    for (pattern, replacement) in steps {
        fixed = plain(pattern).replace_all(&fixed, replacement).into_owned();
    }
    fixed
}

/// `normalizeExtractedTextBlock`。`fix_ocr == false` 时不做条章纠错。
pub fn normalize_extracted_text_block(text: &str, fix_ocr: bool) -> String {
    let mut normalized = clean_text(text);
    if fix_ocr {
        let steps = [
            (
                r"(第[一二三四五六七八九十百千零0-9]+)\s+(条|章|节)",
                "${1}${2}",
            ),
            (r"(第[一二三四五六七八九十百千零0-9]+)茶", "${1}条"),
            (r"筹([一二三四五六七八九十百零]+条)", "第${1}"),
            (r"筹([一二三四五六七八九十百零]+)茶", "第${1}条"),
            (r"(第[一二三四五六七八九十百千零0-9]+)拿", "${1}章"),
            (r"(第[一二三四五六七八九十百千零0-9]+)芳", "${1}节"),
        ];
        for (pattern, replacement) in steps {
            normalized = plain(pattern)
                .replace_all(&normalized, replacement)
                .into_owned();
        }
    }
    normalized.trim().to_string()
}

pub fn normalize_ocr_page_text(text: &str) -> String {
    static HAN: LazyLock<Fancy> = LazyLock::new(|| fancy(HAN_GAP));
    static DIGITS: LazyLock<Fancy> = LazyLock::new(|| fancy(DIGIT_GAP));
    let joined = HAN.replace_all(text, "").into_owned();
    let joined_numbers = DIGITS
        .replace_all(&joined, |caps: &fancy_regex::Captures| {
            let number = caps.get(1).map(|m| m.as_str()).unwrap_or("");
            let mut compact = String::from("第");
            compact.extend(number.chars().filter(|ch| ch.is_ascii_digit()));
            compact
        })
        .into_owned();
    normalize_extracted_text_block(&joined_numbers, false)
}

pub fn count_script(text: &str, property: &str) -> usize {
    plain(&format!(r"\p{{{property}}}")).find_iter(text).count()
}

pub fn is_js_whitespace(ch: char) -> bool {
    matches!(
        ch,
        '\u{0009}'
            | '\u{000B}'
            | '\u{000C}'
            | '\u{0020}'
            | '\u{00A0}'
            | '\u{FEFF}'
            | '\n'
            | '\r'
            | '\u{2028}'
            | '\u{2029}'
    ) || unicode_zs(ch)
}

fn unicode_zs(ch: char) -> bool {
    matches!(
        ch,
        '\u{1680}' | '\u{2000}'..='\u{200A}' | '\u{202F}' | '\u{205F}' | '\u{3000}'
    )
}

pub fn cleaned_substring(text: &str, start: usize, end: usize) -> String {
    let raw = super::utf16::slice(text, start, end);
    let trimmed = raw.trim();
    let mut chars = trimmed.chars().peekable();
    while chars.peek().is_some_and(|ch| {
        is_js_whitespace(*ch) || matches!(*ch, '：' | ':' | '。' | '、' | '，' | ',')
    }) {
        chars.next();
    }
    chars.collect::<String>().trim().to_string()
}
