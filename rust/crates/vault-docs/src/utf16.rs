//! JavaScript 字符串下标是 UTF-16 码元。金样里的 textStart / textEnd 沿用这个下标。

pub fn len(text: &str) -> usize {
    text.encode_utf16().count()
}

pub fn index_at(text: &str, byte: usize) -> usize {
    text[..byte].encode_utf16().count()
}

pub fn byte_at(text: &str, utf16_index: usize) -> usize {
    let mut units = 0;
    for (byte, ch) in text.char_indices() {
        if units >= utf16_index {
            return byte;
        }
        units += ch.len_utf16();
    }
    text.len()
}

pub fn slice(text: &str, start: usize, end: usize) -> String {
    let start = start.min(end);
    let from = byte_at(text, start);
    let to = byte_at(text, end);
    text[from..to].to_string()
}

pub fn find(haystack: &str, needle: &str) -> Option<usize> {
    haystack.find(needle).map(|byte| index_at(haystack, byte))
}

pub fn char_before(text: &str, utf16_index: usize) -> Option<char> {
    if utf16_index == 0 {
        return None;
    }
    let byte = byte_at(text, utf16_index);
    text[..byte].chars().next_back()
}
