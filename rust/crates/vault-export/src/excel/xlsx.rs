use std::collections::BTreeMap;

use crate::util::{xml_escape, xml_unescape};
use crate::zip_io;

#[derive(Debug, Clone, PartialEq)]
pub enum Cell {
    Text(String),
    Int(i64),
    Float(f64),
}

#[derive(Debug, Clone)]
pub struct Sheet {
    pub name: String,
    cells: BTreeMap<(u32, u32), Cell>,
}

impl Sheet {
    pub fn set_text(&mut self, row: u32, col: u32, text: impl Into<String>) {
        self.cells.insert((row, col), Cell::Text(text.into()));
    }

    pub fn set_int(&mut self, row: u32, col: u32, value: i64) {
        self.cells.insert((row, col), Cell::Int(value));
    }

    pub fn text(&self, row: u32, col: u32) -> String {
        match self.cells.get(&(row, col)) {
            Some(Cell::Text(text)) => text.clone(),
            Some(Cell::Int(value)) => value.to_string(),
            Some(Cell::Float(value)) => {
                if value.fract() == 0.0 {
                    format!("{}", *value as i64)
                } else {
                    value.to_string()
                }
            }
            None => String::new(),
        }
    }

    pub fn cell(&self, row: u32, col: u32) -> Option<&Cell> {
        self.cells.get(&(row, col))
    }

    pub fn row_count(&self) -> u32 {
        self.cells.keys().map(|(row, _)| *row).max().unwrap_or(0)
    }

    pub fn joined_text(&self) -> String {
        self.cells.values().map(|cell| match cell {
            Cell::Text(text) => text.clone(),
            Cell::Int(value) => value.to_string(),
            Cell::Float(value) => value.to_string(),
        }).collect::<Vec<_>>().join("\n")
    }
}

#[derive(Debug, Clone, Default)]
pub struct Workbook {
    sheets: Vec<Sheet>,
}

impl Workbook {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn add_sheet(&mut self, name: &str) -> &mut Sheet {
        let name = sanitize_sheet_name(name);
        self.sheets.push(Sheet { name, cells: BTreeMap::new() });
        self.sheets.last_mut().unwrap()
    }

    pub fn sheet(&self, name: &str) -> Option<&Sheet> {
        self.sheets.iter().find(|sheet| sheet.name == name)
    }

    pub fn first_sheet(&self) -> Option<&Sheet> {
        self.sheets.first()
    }

    pub fn to_bytes(&self) -> Result<Vec<u8>, String> {
        let mut entries = Vec::new();
        let mut overrides = String::new();
        let mut sheets_xml = String::new();
        let mut rels = String::from(r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">"#);
        for (index, sheet) in self.sheets.iter().enumerate() {
            let n = index + 1;
            overrides.push_str(&format!(
                r#"<Override PartName="/xl/worksheets/sheet{n}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>"#
            ));
            sheets_xml.push_str(&format!(
                r#"<sheet name="{}" sheetId="{n}" r:id="rId{n}"/>"#,
                xml_escape(&sheet.name)
            ));
            rels.push_str(&format!(
                r#"<Relationship Id="rId{n}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet{n}.xml"/>"#
            ));
            entries.push((format!("xl/worksheets/sheet{n}.xml"), sheet_xml(sheet).into_bytes()));
        }
        rels.push_str("</Relationships>");
        let content_types = format!(
            r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>{overrides}</Types>"#
        );
        let workbook = format!(
            r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>{sheets_xml}</sheets></workbook>"#
        );
        let root_rels = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>"#;
        entries.push(("[Content_Types].xml".into(), content_types.into_bytes()));
        entries.push(("_rels/.rels".into(), root_rels.as_bytes().to_vec()));
        entries.push(("xl/workbook.xml".into(), workbook.into_bytes()));
        entries.push(("xl/_rels/workbook.xml.rels".into(), rels.into_bytes()));
        Ok(zip_io::write_zip(&entries))
    }

    pub fn from_bytes(bytes: &[u8]) -> Result<Self, String> {
        let files = zip_io::read_zip(bytes)?;
        let map: std::collections::HashMap<_, _> = files.into_iter().collect();
        let workbook = std::str::from_utf8(map.get("xl/workbook.xml").ok_or("缺少 workbook")?).map_err(|e| e.to_string())?;
        let rels = std::str::from_utf8(map.get("xl/_rels/workbook.xml.rels").ok_or("缺少关系")?).map_err(|e| e.to_string())?;
        let shared = map.get("xl/sharedStrings.xml").and_then(|bytes| std::str::from_utf8(bytes).ok()).map(shared_strings).unwrap_or_default();
        let mut book = Workbook::new();
        for (name, rid) in workbook_sheets(workbook) {
            let Some(target) = rel_target(rels, &rid) else { continue };
            let path = if target.starts_with('/') { target.trim_start_matches('/').to_string() } else { format!("xl/{target}") };
            let xml = std::str::from_utf8(map.get(&path).ok_or_else(|| format!("缺少 {path}"))?).map_err(|e| e.to_string())?;
            book.sheets.push(Sheet { name, cells: parse_sheet(xml, &shared) });
        }
        if book.sheets.is_empty() {
            return Err("工作簿没有工作表".into());
        }
        Ok(book)
    }
}

fn sanitize_sheet_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|ch| match ch {
            ':' | '\\' | '/' | '?' | '*' | '[' | ']' => '_',
            other => other,
        })
        .take(31)
        .collect();
    if cleaned.is_empty() { "Sheet1".into() } else { cleaned }
}

fn col_letter(mut n: u32) -> String {
    let mut out = String::new();
    while n > 0 {
        let rem = (n - 1) % 26;
        out.insert(0, char::from(b'A' + rem as u8));
        n = (n - 1) / 26;
    }
    out
}

fn col_index(letters: &str) -> Option<u32> {
    if letters.is_empty() || !letters.chars().all(|ch| ch.is_ascii_uppercase()) {
        return None;
    }
    let mut n = 0u32;
    for ch in letters.chars() {
        n = n.checked_mul(26)?.checked_add(ch as u32 - 'A' as u32 + 1)?;
    }
    Some(n)
}

fn sheet_xml(sheet: &Sheet) -> String {
    let mut rows: BTreeMap<u32, Vec<(u32, &Cell)>> = BTreeMap::new();
    for ((row, col), cell) in &sheet.cells {
        rows.entry(*row).or_default().push((*col, cell));
    }
    let mut body = String::from(r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>"#);
    for (row, mut cells) in rows {
        cells.sort_by_key(|(col, _)| *col);
        body.push_str(&format!(r#"<row r="{row}">"#));
        for (col, cell) in cells {
            let addr = format!("{}{row}", col_letter(col));
            match cell {
                Cell::Text(text) => body.push_str(&format!(
                    r#"<c r="{addr}" t="inlineStr"><is><t xml:space="preserve">{}</t></is></c>"#,
                    xml_escape(text)
                )),
                Cell::Int(value) => body.push_str(&format!(r#"<c r="{addr}"><v>{value}</v></c>"#)),
                Cell::Float(value) => body.push_str(&format!(r#"<c r="{addr}"><v>{value}</v></c>"#)),
            }
        }
        body.push_str("</row>");
    }
    body.push_str("</sheetData></worksheet>");
    body
}

fn workbook_sheets(xml: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let mut rest = xml;
    while let Some(start) = rest.find("<sheet ") {
        let Some(end) = rest[start..].find("/>") else { break };
        let tag = &rest[start..start + end];
        let name = attr(tag, "name").unwrap_or_else(|| "Sheet".into());
        let rid = attr(tag, "r:id").or_else(|| attr(tag, "id")).unwrap_or_default();
        out.push((xml_unescape(&name), rid));
        rest = &rest[start + end + 2..];
    }
    out
}

fn rel_target(xml: &str, id: &str) -> Option<String> {
    let mut rest = xml;
    while let Some(start) = rest.find("<Relationship ") {
        let end = rest[start..].find("/>")?;
        let tag = &rest[start..start + end];
        if attr(tag, "Id").as_deref() == Some(id) {
            return attr(tag, "Target");
        }
        rest = &rest[start + end + 2..];
    }
    None
}

fn attr(tag: &str, name: &str) -> Option<String> {
    let key = format!("{name}=\"");
    let start = tag.find(&key)? + key.len();
    let end = tag[start..].find('"')? + start;
    Some(tag[start..end].to_string())
}

fn shared_strings(xml: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut rest = xml;
    while let Some(start) = rest.find("<si") {
        let Some(end) = rest[start..].find("</si>") else { break };
        let block = &rest[start..start + end];
        out.push(texts_in(block));
        rest = &rest[start + end + 5..];
    }
    out
}

fn texts_in(xml: &str) -> String {
    let mut out = String::new();
    let mut rest = xml;
    while let Some(start) = rest.find("<t") {
        let Some(gt) = rest[start..].find('>') else { break };
        let after = start + gt + 1;
        let Some(end) = rest[after..].find("</t>") else { break };
        out.push_str(&xml_unescape(&rest[after..after + end]));
        rest = &rest[after + end + 4..];
    }
    out
}

fn parse_sheet(xml: &str, shared: &[String]) -> BTreeMap<(u32, u32), Cell> {
    let mut cells = BTreeMap::new();
    let mut rest = xml;
    while let Some(start) = rest.find("<c ") {
        let Some(end_rel) = rest[start..].find("</c>") else { break };
        let block = &rest[start..start + end_rel];
        if let Some(cell) = parse_cell(block, shared) {
            cells.insert((cell.0, cell.1), cell.2);
        }
        rest = &rest[start + end_rel + 4..];
    }
    cells
}

fn parse_cell(block: &str, shared: &[String]) -> Option<(u32, u32, Cell)> {
    let header_end = block.find('>')?;
    let header = &block[..header_end];
    let reference = attr(header, "r")?;
    let (letters, digits) = reference.split_at(reference.find(|ch: char| ch.is_ascii_digit())?);
    let col = col_index(letters)?;
    let row: u32 = digits.parse().ok()?;
    let kind = attr(header, "t").unwrap_or_default();
    let value = if kind == "inlineStr" {
        Cell::Text(texts_in(block))
    } else if kind == "s" {
        let index: usize = tag_value(block, "v")?.parse().ok()?;
        Cell::Text(shared.get(index).cloned().unwrap_or_default())
    } else if let Some(raw) = tag_value(block, "v") {
        if let Ok(int) = raw.parse::<i64>() {
            Cell::Int(int)
        } else if let Ok(float) = raw.parse::<f64>() {
            Cell::Float(float)
        } else {
            Cell::Text(raw)
        }
    } else if block.contains("<is>") {
        Cell::Text(texts_in(block))
    } else {
        return None;
    };
    Some((row, col, value))
}

fn tag_value(block: &str, name: &str) -> Option<String> {
    let open = format!("<{name}>");
    let close = format!("</{name}>");
    let start = block.find(&open)? + open.len();
    let end = block[start..].find(&close)? + start;
    Some(xml_unescape(&block[start..end]))
}
