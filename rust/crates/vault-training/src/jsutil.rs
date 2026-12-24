use serde_json::Value;

/// JavaScript `String.prototype.trim` 的空白，不含 Rust `trim` 多出来的 U+0085。
pub fn is_js_ws(ch: char) -> bool {
    matches!(
        ch,
        '\u{0009}'
            | '\u{000A}'
            | '\u{000B}'
            | '\u{000C}'
            | '\u{000D}'
            | '\u{0020}'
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

pub fn js_trim(value: &str) -> &str {
    let start = value
        .char_indices()
        .find(|(_, ch)| !is_js_ws(*ch))
        .map(|(index, _)| index)
        .unwrap_or(value.len());
    if start == value.len() {
        return "";
    }
    let end = value
        .char_indices()
        .rev()
        .find(|(_, ch)| !is_js_ws(*ch))
        .map(|(index, ch)| index + ch.len_utf8())
        .unwrap_or(start);
    &value[start..end]
}

pub fn js_trim_end(value: &str) -> &str {
    let end = value
        .char_indices()
        .rev()
        .find(|(_, ch)| !is_js_ws(*ch))
        .map(|(index, ch)| index + ch.len_utf8())
        .unwrap_or(0);
    &value[..end]
}

/// Zod 和 JavaScript 的 `string.length` 都按 UTF-16 码元计。
pub fn utf16_len(value: &str) -> usize {
    value.encode_utf16().count()
}

pub fn js_number(value: f64) -> String {
    if value.is_finite() && value.fract() == 0.0 && value.abs() < 1e21 {
        format!("{}", value as i64)
    } else {
        serde_json::to_string(&value).unwrap_or_else(|_| "null".into())
    }
}

pub fn write_js_string(out: &mut String, value: &str) {
    out.push('"');
    for ch in value.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\u{0008}' => out.push_str("\\b"),
            '\u{000C}' => out.push_str("\\f"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            ch if (ch as u32) < 0x20 || ch == '\u{2028}' || ch == '\u{2029}' => {
                out.push_str(&format!("\\u{:04x}", ch as u32));
            }
            ch => out.push(ch),
        }
    }
    out.push('"');
}

pub fn js_json_string(value: &str) -> String {
    let mut out = String::new();
    write_js_string(&mut out, value);
    out
}

/// `JSON.stringify(value, null, 2)`，中文不转义，并补上末尾换行。
pub fn stringify_pretty(value: &Value) -> String {
    let mut out = String::new();
    write_value(&mut out, value, 0);
    out.push('\n');
    out
}

fn write_value(out: &mut String, value: &Value, indent: usize) {
    match value {
        Value::Null => out.push_str("null"),
        Value::Bool(true) => out.push_str("true"),
        Value::Bool(false) => out.push_str("false"),
        Value::Number(number) => out.push_str(&number.to_string()),
        Value::String(text) => write_js_string(out, text),
        Value::Array(items) if items.is_empty() => out.push_str("[]"),
        Value::Array(items) => {
            out.push_str("[\n");
            for (index, item) in items.iter().enumerate() {
                pad(out, indent + 1);
                write_value(out, item, indent + 1);
                if index + 1 != items.len() {
                    out.push(',');
                }
                out.push('\n');
            }
            pad(out, indent);
            out.push(']');
        }
        Value::Object(map) if map.is_empty() => out.push_str("{}"),
        Value::Object(map) => {
            out.push_str("{\n");
            let len = map.len();
            for (index, (key, item)) in map.iter().enumerate() {
                pad(out, indent + 1);
                write_js_string(out, key);
                out.push_str(": ");
                write_value(out, item, indent + 1);
                if index + 1 != len {
                    out.push(',');
                }
                out.push('\n');
            }
            pad(out, indent);
            out.push('}');
        }
    }
}

fn pad(out: &mut String, level: usize) {
    for _ in 0..level {
        out.push_str("  ");
    }
}
