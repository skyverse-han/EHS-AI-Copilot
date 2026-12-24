use crate::jsutil::{is_js_ws, js_trim, js_trim_end};

pub fn clean_text(value: &str) -> String {
    let mut stripped = String::with_capacity(value.len());
    for ch in value.chars() {
        let code = ch as u32;
        let forbidden = (0x00..=0x08).contains(&code)
            || code == 0x0B
            || code == 0x0C
            || (0x0E..=0x1F).contains(&code)
            || code == 0xFFFE
            || code == 0xFFFF;
        if !forbidden {
            stripped.push(ch);
        }
    }
    let chars: Vec<char> = stripped.chars().collect();
    let mut out = String::with_capacity(stripped.len());
    let mut index = 0;
    while index < chars.len() {
        match chars[index] {
            '\r' => {
                out.push('\n');
                if index + 1 < chars.len() && chars[index + 1] == '\n' {
                    index += 1;
                }
            }
            '\t' => out.push_str("  "),
            ch => out.push(ch),
        }
        index += 1;
    }
    out
}

pub fn markdown_text(value: &str) -> String {
    let flat = collapse_newlines(js_trim(&clean_text(value)));
    let mut out = String::with_capacity(flat.len());
    for ch in flat.chars() {
        if "\\`*_{}[]()<>#+-.!|&~".contains(ch) {
            out.push('\\');
        }
        out.push(ch);
    }
    out
}

fn collapse_newlines(value: &str) -> String {
    let chars: Vec<char> = value.chars().collect();
    let mut out = String::new();
    let mut index = 0;
    while index < chars.len() {
        if is_js_ws(chars[index]) {
            let start = index;
            let mut has_newline = false;
            while index < chars.len() && is_js_ws(chars[index]) {
                if matches!(chars[index], '\n' | '\r' | '\u{2028}' | '\u{2029}') {
                    has_newline = true;
                }
                index += 1;
            }
            if has_newline {
                out.push(' ');
            } else {
                for ch in &chars[start..index] {
                    out.push(*ch);
                }
            }
        } else {
            out.push(chars[index]);
            index += 1;
        }
    }
    out
}

pub fn wrap_lines(value: &str, columns: f64) -> Vec<String> {
    let cleaned = clean_text(value);
    let mut lines = Vec::new();
    for paragraph in cleaned.split('\n') {
        let paragraph = js_trim(paragraph);
        let mut line = String::new();
        let mut width = 0.0;
        for character in paragraph.chars() {
            let size = if ('\u{0020}'..='\u{007E}').contains(&character) {
                0.72
            } else {
                1.0
            };
            if width + size > columns {
                lines.push(js_trim_end(&line).to_string());
                line.clear();
                width = 0.0;
            }
            if !line.is_empty() || character != ' ' {
                line.push(character);
                width += size;
            }
        }
        if !line.is_empty() {
            lines.push(js_trim_end(&line).to_string());
        }
    }
    lines
}

pub fn xml_escape(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for ch in value.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            ch => out.push(ch),
        }
    }
    out
}
