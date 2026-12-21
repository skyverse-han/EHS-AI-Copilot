//! 报告 Markdown 子集。对照 `src/components/ReportRenderer.tsx`：标题、表格、引用、
//! 清单、加粗和行内代码。不嵌网页。

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SpanKind {
    Text,
    Strong,
    Code,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Span {
    pub kind: SpanKind,
    pub text: String,
}

impl Span {
    fn text(text: impl Into<String>) -> Self {
        Self {
            kind: SpanKind::Text,
            text: text.into(),
        }
    }

    fn strong(text: impl Into<String>) -> Self {
        Self {
            kind: SpanKind::Strong,
            text: text.into(),
        }
    }

    fn code(text: impl Into<String>) -> Self {
        Self {
            kind: SpanKind::Code,
            text: text.into(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReportBlock {
    Title(Vec<Span>),
    Section {
        number: Option<String>,
        title: Vec<Span>,
    },
    Subsection(Vec<Span>),
    Rule,
    Quote(Vec<Span>),
    Check {
        checked: bool,
        text: Vec<Span>,
    },
    Bullet {
        nested: bool,
        text: Vec<Span>,
    },
    Ordered {
        number: String,
        text: Vec<Span>,
    },
    Table {
        header: Vec<Vec<Span>>,
        rows: Vec<Vec<Vec<Span>>>,
    },
    Paragraph(Vec<Span>),
    Gap,
}

pub fn parse_report_markdown(markdown: &str) -> Vec<ReportBlock> {
    let lines: Vec<String> = markdown
        .split('\n')
        .map(|line| line.trim_end_matches('\r').to_string())
        .collect();
    let mut index = 0;
    if lines.first().is_some_and(|line| line.starts_with("---")) {
        index = 1;
        while index < lines.len() && !lines[index].starts_with("---") {
            index += 1;
        }
        index += 1;
    }
    let mut blocks = Vec::new();
    while index < lines.len() {
        let line = lines[index].as_str();
        if line.starts_with('|') && line.contains('|') {
            let mut rows = Vec::new();
            while index < lines.len() && lines[index].starts_with('|') && lines[index].contains('|')
            {
                let cells: Vec<String> = lines[index]
                    .split('|')
                    .filter(|cell| !cell.trim().is_empty())
                    .map(|cell| cell.trim().to_string())
                    .collect();
                if !cells.is_empty()
                    && !cells
                        .iter()
                        .all(|cell| cell.chars().all(|ch| ch == '-' || ch == ':'))
                {
                    rows.push(cells);
                }
                index += 1;
            }
            if let Some((header, body)) = rows.split_first() {
                blocks.push(ReportBlock::Table {
                    header: header.iter().map(|cell| inline(cell)).collect(),
                    rows: body
                        .iter()
                        .map(|row| row.iter().map(|cell| inline(cell)).collect())
                        .collect(),
                });
            }
            continue;
        }
        if let Some(title) = line.strip_prefix("# ") {
            blocks.push(ReportBlock::Title(inline(title)));
        } else if let Some(title) = line.strip_prefix("## ") {
            blocks.push(ReportBlock::Section {
                number: section_number(title),
                title: inline(strip_section_prefix(title)),
            });
        } else if let Some(title) = line.strip_prefix("### ") {
            blocks.push(ReportBlock::Subsection(inline(title)));
        } else if line == "---" {
            blocks.push(ReportBlock::Rule);
        } else if let Some(text) = line.strip_prefix("> ") {
            blocks.push(ReportBlock::Quote(inline(text)));
        } else if let Some(text) = line.strip_prefix("- [x] ") {
            blocks.push(ReportBlock::Check {
                checked: true,
                text: inline(text),
            });
        } else if let Some(text) = line.strip_prefix("- [ ] ") {
            blocks.push(ReportBlock::Check {
                checked: false,
                text: inline(text),
            });
        } else if let Some(rest) = unordered(line) {
            blocks.push(ReportBlock::Bullet {
                nested: rest.0,
                text: inline(rest.1),
            });
        } else if let Some((number, text)) = ordered(line) {
            blocks.push(ReportBlock::Ordered {
                number,
                text: inline(text),
            });
        } else if line.trim().is_empty() {
            blocks.push(ReportBlock::Gap);
        } else {
            blocks.push(ReportBlock::Paragraph(inline(line)));
        }
        index += 1;
    }
    blocks
}

pub fn plain(spans: &[Span]) -> String {
    spans.iter().map(|span| span.text.as_str()).collect()
}

fn section_number(title: &str) -> Option<String> {
    let chars: Vec<char> = title.chars().collect();
    let mut index = 0;
    while index < chars.len() && "一二三四五六七八九十".contains(chars[index]) {
        index += 1;
    }
    if index == 0 || index >= chars.len() || !"、．.".contains(chars[index]) {
        return None;
    }
    let word: String = chars[..index].iter().collect();
    match word.as_str() {
        "一" => Some("01".into()),
        "二" => Some("02".into()),
        "三" => Some("03".into()),
        "四" => Some("04".into()),
        "五" => Some("05".into()),
        "六" => Some("06".into()),
        "七" => Some("07".into()),
        "八" => Some("08".into()),
        "九" => Some("09".into()),
        "十" => Some("10".into()),
        _ => None,
    }
}

fn strip_section_prefix(title: &str) -> &str {
    let chars: Vec<char> = title.chars().collect();
    let mut index = 0;
    while index < chars.len() && "一二三四五六七八九十".contains(chars[index]) {
        index += 1;
    }
    if index == 0 || index >= chars.len() || !"、．.".contains(chars[index]) {
        return title;
    }
    index += 1;
    while index < chars.len() && chars[index].is_whitespace() {
        index += 1;
    }
    let byte = title.chars().take(index).map(char::len_utf8).sum();
    &title[byte..]
}

fn unordered(line: &str) -> Option<(bool, &str)> {
    let trimmed = line.trim_start_matches(' ');
    let indent = line.len() - trimmed.len();
    let rest = trimmed.strip_prefix("- ")?;
    Some((indent > 0, rest))
}

fn ordered(line: &str) -> Option<(String, &str)> {
    let (number, rest) = line.split_once('.')?;
    if number.is_empty() || !number.chars().all(|ch| ch.is_ascii_digit()) {
        return None;
    }
    let text = rest.strip_prefix(' ')?;
    if text.is_empty() {
        return None;
    }
    Some((number.to_string(), text))
}

fn inline(text: &str) -> Vec<Span> {
    let mut spans = Vec::new();
    let chars: Vec<char> = text.chars().collect();
    let mut index = 0;
    let mut start = 0;
    while index < chars.len() {
        if chars[index] == '`' {
            push_text(&mut spans, &chars, start, index);
            let end = chars[index + 1..]
                .iter()
                .position(|ch| *ch == '`')
                .map(|pos| index + 1 + pos);
            if let Some(end) = end {
                spans.push(Span::code(chars[index + 1..end].iter().collect::<String>()));
                index = end + 1;
                start = index;
                continue;
            }
        }
        if chars[index] == '*' && chars.get(index + 1) == Some(&'*') {
            push_text(&mut spans, &chars, start, index);
            let mut end = index + 2;
            let mut found = None;
            while end + 1 < chars.len() {
                if chars[end] == '*' && chars[end + 1] == '*' {
                    found = Some(end);
                    break;
                }
                end += 1;
            }
            if let Some(end) = found {
                spans.push(Span::strong(
                    chars[index + 2..end].iter().collect::<String>(),
                ));
                index = end + 2;
                start = index;
                continue;
            }
        }
        index += 1;
    }
    push_text(&mut spans, &chars, start, chars.len());
    if spans.is_empty() {
        spans.push(Span::text(text));
    }
    spans
}

fn push_text(spans: &mut Vec<Span>, chars: &[char], start: usize, end: usize) {
    if end > start {
        spans.push(Span::text(chars[start..end].iter().collect::<String>()));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn renders_the_report_subset() {
        let markdown = "---\ntitle: 跳过\n---\n# 合规报告\n\n## 一、概况\n\n正文 **重点** 与 `条款`。\n\n| 项目 | 数量 |\n| --- | --- |\n| 合规 | 1 |\n\n> 引用\n\n- [x] 已核对\n- [ ] 待核对\n- 条目\n  - 子项\n1. 第一步\n\n---\n";
        let blocks = parse_report_markdown(markdown);
        assert!(matches!(blocks[0], ReportBlock::Title(_)));
        assert_eq!(plain(title(&blocks[0])), "合规报告");
        match &blocks[2] {
            ReportBlock::Section { number, title } => {
                assert_eq!(number.as_deref(), Some("01"));
                assert_eq!(plain(title), "概况");
            }
            other => panic!("unexpected {other:?}"),
        }
        assert!(plain(&paragraph(&blocks[4])).contains("重点"));
        assert!(
            matches!(blocks[4], ReportBlock::Paragraph(ref spans) if spans.iter().any(|span| span.kind == SpanKind::Strong && span.text == "重点"))
        );
        assert!(
            matches!(blocks[4], ReportBlock::Paragraph(ref spans) if spans.iter().any(|span| span.kind == SpanKind::Code && span.text == "条款"))
        );
        match &blocks[6] {
            ReportBlock::Table { header, rows } => {
                assert_eq!(plain(&header[0]), "项目");
                assert_eq!(plain(&rows[0][1]), "1");
            }
            other => panic!("unexpected {other:?}"),
        }
        assert!(matches!(blocks[8], ReportBlock::Quote(_)));
        assert!(matches!(
            blocks[10],
            ReportBlock::Check { checked: true, .. }
        ));
        assert!(matches!(
            blocks[11],
            ReportBlock::Check { checked: false, .. }
        ));
        assert!(matches!(
            blocks[12],
            ReportBlock::Bullet { nested: false, .. }
        ));
        assert!(matches!(
            blocks[13],
            ReportBlock::Bullet { nested: true, .. }
        ));
        assert!(matches!(blocks[14], ReportBlock::Ordered { .. }));
        assert!(matches!(blocks[16], ReportBlock::Rule));
    }

    fn title(block: &ReportBlock) -> &[Span] {
        match block {
            ReportBlock::Title(spans) => spans,
            _ => &[],
        }
    }

    fn paragraph(block: &ReportBlock) -> &[Span] {
        match block {
            ReportBlock::Paragraph(spans) => spans,
            _ => &[],
        }
    }
}
