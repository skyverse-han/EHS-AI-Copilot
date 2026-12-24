/// 可以写进日志的密钥信息：长度和前 4 个字符。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CredentialDisclosure {
    pub length: usize,
    pub prefix: String,
}

pub fn credential_disclosure(credential: &str) -> CredentialDisclosure {
    CredentialDisclosure {
        length: credential.chars().count(),
        prefix: credential.chars().take(4).collect(),
    }
}

/// 从文本里去掉完整密钥。长度不超过 4 时，前缀就是密钥本身，保留给日志字段。
pub(crate) fn redact_credential(text: &str, credential: &str) -> String {
    if credential.chars().count() <= 4 {
        return redact_key_query(text);
    }
    let encoded = encode_uri_component(credential);
    let redacted = text.replace(credential, "[redacted]");
    redact_key_query(&redacted.replace(&encoded, "[redacted]"))
}

pub(crate) fn redact_log_line(text: impl Into<String>, credential: &str) -> String {
    redact_credential(&text.into(), credential)
}

/// `encodeURIComponent`：保留 A-Z a-z 0-9 和 `- _ . ! ~ * ' ( )`，其余按 UTF-8 百分号编码。
pub(crate) fn encode_uri_component(value: &str) -> String {
    const UNRESERVED: &[u8] =
        b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.!~*'()";
    let mut out = String::new();
    for byte in value.as_bytes() {
        if UNRESERVED.contains(byte) {
            out.push(*byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

fn redact_key_query(url: &str) -> String {
    let mut result = String::new();
    let mut rest = url;
    while let Some(pos) = find_key_param(rest) {
        result.push_str(&rest[..pos]);
        result.push_str("key=[redacted]");
        let after = &rest[pos + "key=".len()..];
        if let Some(end) = after.find(|character: char| {
            character == '&' || character == '#' || character.is_whitespace()
        }) {
            rest = &after[end..];
        } else {
            rest = "";
        }
    }
    result.push_str(rest);
    result
}

fn find_key_param(value: &str) -> Option<usize> {
    let mut search = 0;
    while let Some(relative) = value[search..].find("key=") {
        let absolute = search + relative;
        if absolute > 0 {
            let before = value[..absolute].chars().next_back();
            if before == Some('?') || before == Some('&') {
                return Some(absolute);
            }
        }
        search = absolute + "key=".len();
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn disclosure_keeps_only_four_characters() {
        let shown = credential_disclosure("sk-super-UNIQUE");
        assert_eq!(shown.length, "sk-super-UNIQUE".chars().count());
        assert_eq!(shown.prefix, "sk-s");
        let line = redact_log_line(
            format!(
                "url=https://example.test?key=sk-super-UNIQUE prefix={}",
                shown.prefix
            ),
            "sk-super-UNIQUE",
        );
        assert!(line.contains("sk-s"));
        assert!(!line.contains("UNIQUE"));
        assert!(!line.contains("sk-super-UNIQUE"));
    }

    #[test]
    fn encode_uri_component_matches_javascript() {
        assert_eq!(encode_uri_component("a+b c/d"), "a%2Bb%20c%2Fd");
        assert_eq!(encode_uri_component("gemini-1.5-flash"), "gemini-1.5-flash");
    }
}
