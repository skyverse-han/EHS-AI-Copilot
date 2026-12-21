use std::collections::BTreeMap;
use std::io::{Cursor, Read, Write};

use quick_xml::events::Event;
use quick_xml::Reader;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

use crate::error::PermitError;

const MAX_ENTRY_SIZE: u64 = 30 * 1024 * 1024;
const MAX_ARCHIVE_SIZE: u64 = 100 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq)]
pub enum XlsxCell {
    Blank,
    Text(String),
    Number(f64),
    DateSerial(f64),
    Formula,
    RichText,
}

#[derive(Debug, Clone, PartialEq)]
pub struct XlsxSheet {
    pub name: String,
    pub rows: BTreeMap<u32, BTreeMap<u32, XlsxCell>>,
    pub max_row: u32,
    pub max_column: u32,
    pub dimension_exceeds: bool,
    pub columns_exceed: bool,
    pub has_merge: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DefinedName {
    pub name: String,
    pub refers_to: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct XlsxBook {
    pub sheets: Vec<XlsxSheet>,
    pub defined_names: Vec<DefinedName>,
}

#[derive(Debug, Clone)]
pub struct XlsxWriteSheet {
    pub name: String,
    pub rows: Vec<Vec<XlsxOut>>,
}

#[derive(Debug, Clone)]
pub enum XlsxOut {
    Text(String),
    Number(f64),
    Empty,
}

pub fn read_xlsx_sheets(bytes: &[u8]) -> Result<Vec<XlsxSheet>, PermitError> {
    Ok(read_xlsx_book(bytes)?.sheets)
}

pub fn read_xlsx_book(bytes: &[u8]) -> Result<XlsxBook, PermitError> {
    let entries = unzip(bytes)?;
    if entries
        .keys()
        .any(|name| name.to_ascii_lowercase().ends_with(".rels") && rels_external(&entries[name]))
    {
        return Err(PermitError::new("不支持外部引用"));
    }
    let workbook = entries
        .get("xl/workbook.xml")
        .ok_or_else(|| PermitError::new("无效XLSX ZIP目录"))?;
    let rels = entries
        .get("xl/_rels/workbook.xml.rels")
        .map(Vec::as_slice)
        .unwrap_or_default();
    let relationships = parse_relationships(rels);
    let (sheet_refs, defined_names) = parse_workbook(workbook)?;
    let styles = entries
        .get("xl/styles.xml")
        .map(|bytes| parse_date_styles(bytes))
        .unwrap_or_default();
    let shared = entries
        .get("xl/sharedStrings.xml")
        .map(|bytes| parse_shared_strings(bytes))
        .unwrap_or_default();
    let mut sheets = Vec::new();
    for (name, rel_id) in sheet_refs {
        let Some(target) = relationships.get(&rel_id) else {
            continue;
        };
        let path = resolve_target(target);
        let Some(xml) = entries.get(&path).or_else(|| entries.get(target)) else {
            continue;
        };
        sheets.push(parse_sheet(&name, xml, &shared, &styles)?);
    }
    Ok(XlsxBook {
        sheets,
        defined_names,
    })
}

pub fn write_xlsx(sheets: &[XlsxWriteSheet]) -> Result<Vec<u8>, PermitError> {
    let mut cursor = Cursor::new(Vec::new());
    let mut zip = ZipWriter::new(&mut cursor);
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    write_entry(
        &mut zip,
        "[Content_Types].xml",
        options,
        &content_types(sheets.len()),
    )?;
    write_entry(&mut zip, "_rels/.rels", options, ROOT_RELS.as_bytes())?;
    write_entry(&mut zip, "xl/workbook.xml", options, &workbook_xml(sheets))?;
    write_entry(
        &mut zip,
        "xl/_rels/workbook.xml.rels",
        options,
        &workbook_rels(sheets.len()),
    )?;
    write_entry(&mut zip, "xl/styles.xml", options, STYLES.as_bytes())?;
    for (index, sheet) in sheets.iter().enumerate() {
        write_entry(
            &mut zip,
            &format!("xl/worksheets/sheet{}.xml", index + 1),
            options,
            &sheet_xml(sheet),
        )?;
    }
    zip.finish()
        .map_err(|error| PermitError::new(error.to_string()))?;
    Ok(cursor.into_inner())
}

fn unzip(bytes: &[u8]) -> Result<BTreeMap<String, Vec<u8>>, PermitError> {
    let mut archive =
        ZipArchive::new(Cursor::new(bytes)).map_err(|_| PermitError::new("无效XLSX ZIP目录"))?;
    let mut entries = BTreeMap::new();
    let mut total = 0u64;
    for index in 0..archive.len() {
        let mut file = archive
            .by_index(index)
            .map_err(|_| PermitError::new("无效ZIP目录"))?;
        let name = file.name().replace('\\', "/");
        let lower = name.to_ascii_lowercase();
        if file.encrypted()
            || lower.contains("externallinks")
            || lower.contains("..")
            || lower.starts_with('/')
            || lower.contains("//")
        {
            return Err(PermitError::new("不支持外部引用"));
        }
        let size = file.size();
        total = total.saturating_add(size);
        if size > MAX_ENTRY_SIZE || total > MAX_ARCHIVE_SIZE {
            return Err(PermitError::new("XLSX资源上限或外部引用不受支持"));
        }
        let mut data = Vec::new();
        file.read_to_end(&mut data)
            .map_err(|error| PermitError::new(error.to_string()))?;
        if data.len() as u64 != size && size != 0 {
            return Err(PermitError::new("ZIP解压规模不一致"));
        }
        entries.insert(name.trim_start_matches('/').to_string(), data);
    }
    if entries.is_empty() {
        return Err(PermitError::new("无效XLSX ZIP目录"));
    }
    Ok(entries)
}

fn rels_external(bytes: &[u8]) -> bool {
    let text = String::from_utf8_lossy(bytes);
    let lower = text.to_ascii_lowercase();
    lower.contains("targetmode=\"external\"") || lower.contains("targetmode='external'")
}

fn parse_relationships(bytes: &[u8]) -> BTreeMap<String, String> {
    let mut map = BTreeMap::new();
    let _ = scan(bytes, |event, text, current| {
        if let Tag::Start { name, attrs, .. } = event {
            if name == "Relationship" {
                if let (Some(id), Some(target)) =
                    (attrs.get("Id").cloned(), attrs.get("Target").cloned())
                {
                    map.insert(id, target);
                }
            }
        }
        let _ = (text, current);
    });
    map
}

fn parse_workbook(bytes: &[u8]) -> Result<(Vec<(String, String)>, Vec<DefinedName>), PermitError> {
    let mut sheets = Vec::new();
    let mut names = Vec::new();
    let mut current_name: Option<String> = None;
    scan(bytes, |event, text, _| match event {
        Tag::Start { name, attrs, empty } => {
            if name == "sheet" {
                if let (Some(sheet_name), Some(id)) =
                    (attrs.get("name").cloned(), attrs.get("id").cloned())
                {
                    sheets.push((sheet_name, id));
                }
            }
            if name == "definedName" {
                current_name = attrs.get("name").cloned();
                if empty {
                    names.push(DefinedName {
                        name: current_name.take().unwrap_or_default(),
                        refers_to: String::new(),
                    });
                }
            }
        }
        Tag::Text(value) => {
            if current_name.is_some() {
                text_buf(text).push_str(&value);
            }
        }
        Tag::End(name) => {
            if name == "definedName" {
                names.push(DefinedName {
                    name: current_name.take().unwrap_or_default(),
                    refers_to: std::mem::take(text),
                });
            }
        }
    })?;
    Ok((sheets, names))
}

fn parse_date_styles(bytes: &[u8]) -> Vec<bool> {
    let mut custom = BTreeMap::<u32, bool>::new();
    let mut result = Vec::new();
    let mut in_xfs = false;
    let mut capture_format: Option<(u32, String)> = None;
    let _ = scan(bytes, |event, text, _| match event {
        Tag::Start { name, attrs, empty } => {
            if name == "cellXfs" {
                in_xfs = true;
            }
            if name == "numFmt" {
                if let Some(id) = attrs.get("numFmtId").and_then(|value| value.parse().ok()) {
                    let code = attrs.get("formatCode").cloned().unwrap_or_default();
                    custom.insert(id, is_date_format(&code));
                }
            }
            if in_xfs && name == "xf" {
                let id = attrs
                    .get("numFmtId")
                    .and_then(|value| value.parse().ok())
                    .unwrap_or(0);
                result.push(is_builtin_date(id) || custom.get(&id).copied().unwrap_or(false));
            }
            if name == "formatCode" && !empty {
                capture_format = Some((0, String::new()));
            }
            let _ = text;
        }
        Tag::Text(_) | Tag::End(_) => {}
    });
    let _ = capture_format;
    result
}

fn parse_shared_strings(bytes: &[u8]) -> Vec<SharedString> {
    let mut items = Vec::new();
    let mut current: Option<SharedString> = None;
    let mut in_text = false;
    let _ = scan(bytes, |event, _, _| match event {
        Tag::Start { name, empty, .. } => {
            if name == "si" {
                current = Some(SharedString::Text(String::new()));
            }
            if name == "r" {
                if let Some(item) = current.as_mut() {
                    *item = SharedString::Rich;
                }
            }
            in_text = name == "t" && !empty;
        }
        Tag::Text(value) => {
            if in_text {
                if let Some(SharedString::Text(text)) = current.as_mut() {
                    text.push_str(&value);
                }
            }
        }
        Tag::End(name) => {
            if name == "t" {
                in_text = false;
            }
            if name == "si" {
                items.push(current.take().unwrap_or(SharedString::Text(String::new())));
            }
        }
    });
    items
}

fn parse_sheet(
    name: &str,
    bytes: &[u8],
    shared: &[SharedString],
    date_styles: &[bool],
) -> Result<XlsxSheet, PermitError> {
    let mut sheet = XlsxSheet {
        name: name.to_string(),
        rows: BTreeMap::new(),
        max_row: 0,
        max_column: 0,
        dimension_exceeds: false,
        columns_exceed: false,
        has_merge: false,
    };
    let mut cell: Option<CellBuild> = None;
    let mut in_value = false;
    scan(bytes, |event, _, _| match event {
        Tag::Start { name, attrs, empty } => {
            if name == "mergeCell" || name == "mergeCells" {
                sheet.has_merge = true;
            }
            if name == "dimension" {
                if attrs
                    .get("ref")
                    .map(|value| range_exceeds(value))
                    .unwrap_or(false)
                {
                    sheet.dimension_exceeds = true;
                }
            }
            if name == "col" {
                let min = attrs
                    .get("min")
                    .and_then(|value| value.parse::<u32>().ok())
                    .unwrap_or(1);
                let max = attrs
                    .get("max")
                    .and_then(|value| value.parse::<u32>().ok())
                    .unwrap_or(min);
                if min > 9 || max > 9 {
                    sheet.columns_exceed = true;
                }
            }
            if name == "c" {
                let (column, row) = attrs
                    .get("r")
                    .and_then(|value| split_cell_ref(value))
                    .unwrap_or((1, 1));
                let style = attrs
                    .get("s")
                    .and_then(|value| value.parse::<usize>().ok())
                    .unwrap_or(0);
                cell = Some(CellBuild {
                    column,
                    row,
                    kind: attrs.get("t").cloned().unwrap_or_default(),
                    date: date_styles.get(style).copied().unwrap_or(false),
                    formula: false,
                    rich: false,
                    text: String::new(),
                });
                sheet.max_row = sheet.max_row.max(row);
                sheet.max_column = sheet.max_column.max(column);
                if empty {
                    finish_cell(&mut sheet, cell.take(), shared);
                }
            }
            if name == "f" && cell.is_some() {
                if let Some(build) = cell.as_mut() {
                    build.formula = true;
                }
            }
            if name == "r" && cell.is_some() {
                if let Some(build) = cell.as_mut() {
                    build.rich = true;
                }
            }
            in_value = matches!(name.as_str(), "v" | "t") && !empty;
        }
        Tag::Text(value) => {
            if in_value {
                if let Some(build) = cell.as_mut() {
                    build.text.push_str(&value);
                }
            }
        }
        Tag::End(name) => {
            if name == "v" || name == "t" {
                in_value = false;
            }
            if name == "c" {
                finish_cell(&mut sheet, cell.take(), shared);
            }
        }
    })?;
    Ok(sheet)
}

fn finish_cell(sheet: &mut XlsxSheet, cell: Option<CellBuild>, shared: &[SharedString]) {
    let Some(cell) = cell else {
        return;
    };
    let value = if cell.formula {
        XlsxCell::Formula
    } else if cell.rich {
        XlsxCell::RichText
    } else if cell.kind == "s" {
        match shared.get(cell.text.trim().parse::<usize>().unwrap_or(usize::MAX)) {
            Some(SharedString::Rich) => XlsxCell::RichText,
            Some(SharedString::Text(text)) => XlsxCell::Text(text.clone()),
            None => XlsxCell::Text(String::new()),
        }
    } else if cell.kind == "inlineStr" || cell.kind == "str" {
        XlsxCell::Text(cell.text)
    } else if let Ok(number) = cell.text.trim().parse::<f64>() {
        if cell.date {
            XlsxCell::DateSerial(number)
        } else {
            XlsxCell::Number(number)
        }
    } else if cell.text.is_empty() {
        XlsxCell::Blank
    } else {
        XlsxCell::Text(cell.text)
    };
    sheet
        .rows
        .entry(cell.row)
        .or_default()
        .insert(cell.column, value);
}

struct CellBuild {
    column: u32,
    row: u32,
    kind: String,
    date: bool,
    formula: bool,
    rich: bool,
    text: String,
}

#[derive(Clone)]
enum SharedString {
    Text(String),
    Rich,
}

enum Tag {
    Start {
        name: String,
        attrs: BTreeMap<String, String>,
        empty: bool,
    },
    Text(String),
    End(String),
}

fn scan(bytes: &[u8], mut visit: impl FnMut(Tag, &mut String, ())) -> Result<(), PermitError> {
    let mut reader = Reader::from_reader(bytes);
    reader.trim_text(false);
    let mut carry = String::new();
    loop {
        match reader.read_event() {
            Ok(Event::Start(event)) => visit(
                Tag::Start {
                    name: qname(event.name()),
                    attrs: attributes(&event),
                    empty: false,
                },
                &mut carry,
                (),
            ),
            Ok(Event::Empty(event)) => visit(
                Tag::Start {
                    name: qname(event.name()),
                    attrs: attributes(&event),
                    empty: true,
                },
                &mut carry,
                (),
            ),
            Ok(Event::Text(event)) => {
                let text = event.unescape().unwrap_or_default().into_owned();
                visit(Tag::Text(text), &mut carry, ());
            }
            Ok(Event::CData(event)) => {
                let text = String::from_utf8_lossy(event.as_ref()).into_owned();
                visit(Tag::Text(text), &mut carry, ());
            }
            Ok(Event::End(event)) => visit(Tag::End(qname(event.name())), &mut carry, ()),
            Ok(Event::Eof) => break,
            Err(_) => return Err(PermitError::new("无效的XLSX工作表结构")),
            _ => {}
        }
    }
    Ok(())
}

fn attributes(event: &quick_xml::events::BytesStart<'_>) -> BTreeMap<String, String> {
    let mut map = BTreeMap::new();
    for attr in event.attributes().flatten() {
        let key = qname(attr.key);
        let value = attr.unescape_value().unwrap_or_default().into_owned();
        map.insert(key, value);
    }
    map
}

fn qname(name: quick_xml::name::QName<'_>) -> String {
    String::from_utf8_lossy(name.local_name().as_ref()).into_owned()
}

fn text_buf(text: &mut String) -> &mut String {
    text
}

fn resolve_target(target: &str) -> String {
    let target = target.replace('\\', "/");
    if let Some(stripped) = target.strip_prefix('/') {
        stripped.to_string()
    } else if target.starts_with("xl/") {
        target
    } else {
        format!("xl/{target}")
    }
}

pub fn range_exceeds(reference: &str) -> bool {
    let reference = reference.split('!').last().unwrap_or(reference);
    for part in reference.split(':') {
        if let Some((column, row)) = split_cell_ref(part) {
            if column > 9 || row > 5001 || row == 0 {
                return true;
            }
        }
    }
    false
}

fn split_cell_ref(reference: &str) -> Option<(u32, u32)> {
    let cleaned: String = reference.chars().filter(|ch| *ch != '$').collect();
    let letters: String = cleaned
        .chars()
        .take_while(|ch| ch.is_ascii_alphabetic())
        .collect();
    let digits: String = cleaned
        .chars()
        .skip(letters.len())
        .take_while(|ch| ch.is_ascii_digit())
        .collect();
    if letters.is_empty() || digits.is_empty() {
        return None;
    }
    let mut column = 0u32;
    for ch in letters.chars() {
        column = column
            .saturating_mul(26)
            .saturating_add(ch.to_ascii_uppercase() as u32 - 'A' as u32 + 1);
    }
    Some((column, digits.parse().ok()?))
}

fn is_builtin_date(id: u32) -> bool {
    (14..=22).contains(&id)
}

fn is_date_format(code: &str) -> bool {
    let lower = code.to_ascii_lowercase();
    lower.contains('y') || lower.contains('d')
}

fn content_types(sheet_count: usize) -> Vec<u8> {
    let mut sheets = String::new();
    for index in 1..=sheet_count {
        sheets.push_str(&format!(
            "<Override PartName=\"/xl/worksheets/sheet{index}.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml\"/>"
        ));
    }
    format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
{sheets}
</Types>"#
    ).into_bytes()
}

fn workbook_xml(sheets: &[XlsxWriteSheet]) -> Vec<u8> {
    let mut body = String::new();
    for (index, sheet) in sheets.iter().enumerate() {
        body.push_str(&format!(
            "<sheet name=\"{}\" sheetId=\"{}\" r:id=\"rId{}\"/>",
            xml_escape(&sheet.name),
            index + 1,
            index + 1
        ));
    }
    format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets>{body}</sheets>
</workbook>"#
    ).into_bytes()
}

fn workbook_rels(sheet_count: usize) -> Vec<u8> {
    let mut body = String::new();
    for index in 1..=sheet_count {
        body.push_str(&format!(
            "<Relationship Id=\"rId{index}\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet\" Target=\"worksheets/sheet{index}.xml\"/>"
        ));
    }
    body.push_str(&format!(
        "<Relationship Id=\"rId{}\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles\" Target=\"styles.xml\"/>",
        sheet_count + 1
    ));
    format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">{body}</Relationships>"#
    ).into_bytes()
}

fn sheet_xml(sheet: &XlsxWriteSheet) -> Vec<u8> {
    let mut rows = String::new();
    for (row_index, row) in sheet.rows.iter().enumerate() {
        let row_number = row_index as u32 + 1;
        rows.push_str(&format!("<row r=\"{row_number}\">"));
        for (column_index, cell) in row.iter().enumerate() {
            let reference = format!("{}{row_number}", column_name(column_index as u32 + 1));
            match cell {
                XlsxOut::Empty => {}
                XlsxOut::Text(value) => rows.push_str(&format!(
                    "<c r=\"{reference}\" t=\"inlineStr\"><is><t>{}</t></is></c>",
                    xml_escape(value)
                )),
                XlsxOut::Number(value) => {
                    rows.push_str(&format!("<c r=\"{reference}\"><v>{value}</v></c>"))
                }
            }
        }
        rows.push_str("</row>");
    }
    format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>{rows}</sheetData></worksheet>"#
    ).into_bytes()
}

fn column_name(mut index: u32) -> String {
    let mut chars = Vec::new();
    while index > 0 {
        index -= 1;
        chars.push((b'A' + (index % 26) as u8) as char);
        index /= 26;
    }
    chars.reverse();
    chars.into_iter().collect()
}

fn xml_escape(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

fn write_entry<W: Write + std::io::Seek>(
    zip: &mut ZipWriter<W>,
    name: &str,
    options: SimpleFileOptions,
    bytes: &[u8],
) -> Result<(), PermitError> {
    zip.start_file(name, options)
        .map_err(|error| PermitError::new(error.to_string()))?;
    zip.write_all(bytes)
        .map_err(|error| PermitError::new(error.to_string()))
}

const ROOT_RELS: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>"#;

const STYLES: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>
<fills count="1"><fill><patternFill patternType="none"/></fill></fills>
<borders count="1"><border/></borders>
<cellStyleXfs count="1"><xf numFmtId="0"/></cellStyleXfs>
<cellXfs count="1"><xf numFmtId="0"/></cellXfs>
</styleSheet>"#;
