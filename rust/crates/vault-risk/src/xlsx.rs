use std::collections::BTreeMap;
use std::io::{Cursor, Read, Write};

use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

use crate::error::{invalid, AppError};
use crate::excel::Cell;

const MAX_ENTRY_SIZE: u64 = 30 * 1024 * 1024;
const MAX_ARCHIVE_SIZE: u64 = 100 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq)]
pub struct XlsxSheet {
    pub name: String,
    pub rows: Vec<Vec<Cell>>,
}

pub fn write_xlsx(sheets: &[XlsxSheet]) -> Result<Vec<u8>, AppError> {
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
    zip.finish().map_err(|error| invalid(error.to_string()))?;
    Ok(cursor.into_inner())
}

pub fn read_xlsx_workbook(bytes: &[u8]) -> Result<Vec<XlsxSheet>, AppError> {
    let entries = unzip(bytes)?;
    let workbook = entries
        .get("xl/workbook.xml")
        .ok_or_else(|| invalid("无效XLSX ZIP目录"))?;
    let rels = entries
        .get("xl/_rels/workbook.xml.rels")
        .map(Vec::as_slice)
        .unwrap_or_default();
    let relationships = parse_relationships(rels);
    let shared = entries
        .get("xl/sharedStrings.xml")
        .map(|bytes| parse_shared_strings(bytes))
        .unwrap_or_default();
    let mut sheets = Vec::new();
    for (name, rel_id) in workbook_sheets(workbook) {
        let Some(target) = relationships.get(&rel_id) else {
            continue;
        };
        let path = resolve_target(target);
        let Some(xml) = entries.get(&path).or_else(|| entries.get(target)) else {
            continue;
        };
        sheets.push(XlsxSheet {
            name,
            rows: parse_sheet(xml, &shared),
        });
    }
    if sheets.is_empty() {
        return Err(invalid("工作簿没有工作表"));
    }
    Ok(sheets)
}

fn write_entry<W: Write + std::io::Seek>(
    zip: &mut ZipWriter<W>,
    name: &str,
    options: SimpleFileOptions,
    bytes: &[u8],
) -> Result<(), AppError> {
    zip.start_file(name, options)
        .map_err(|error| invalid(error.to_string()))?;
    zip.write_all(bytes)
        .map_err(|error| invalid(error.to_string()))
}

fn unzip(bytes: &[u8]) -> Result<BTreeMap<String, Vec<u8>>, AppError> {
    let mut archive =
        ZipArchive::new(Cursor::new(bytes)).map_err(|_| invalid("无效XLSX ZIP目录"))?;
    let mut entries = BTreeMap::new();
    let mut total = 0u64;
    for index in 0..archive.len() {
        let mut file = archive
            .by_index(index)
            .map_err(|_| invalid("无效ZIP目录"))?;
        let name = file.name().replace('\\', "/");
        let size = file.size();
        total = total.saturating_add(size);
        if size > MAX_ENTRY_SIZE || total > MAX_ARCHIVE_SIZE {
            return Err(invalid("XLSX资源上限或外部引用不受支持"));
        }
        let mut data = Vec::new();
        file.read_to_end(&mut data)
            .map_err(|error| invalid(error.to_string()))?;
        entries.insert(name.trim_start_matches('/').to_string(), data);
    }
    if entries.is_empty() {
        return Err(invalid("无效XLSX ZIP目录"));
    }
    Ok(entries)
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
    )
    .into_bytes()
}

fn workbook_xml(sheets: &[XlsxSheet]) -> Vec<u8> {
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
    )
    .into_bytes()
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
    )
    .into_bytes()
}

fn sheet_xml(sheet: &XlsxSheet) -> Vec<u8> {
    let mut rows = String::new();
    for (row_index, row) in sheet.rows.iter().enumerate() {
        let row_number = row_index as u32 + 1;
        rows.push_str(&format!("<row r=\"{row_number}\">"));
        for (column_index, cell) in row.iter().enumerate() {
            let reference = format!("{}{row_number}", column_name(column_index as u32 + 1));
            match cell {
                Cell::Empty => rows.push_str(&format!(
                    "<c r=\"{reference}\" t=\"inlineStr\"><is><t xml:space=\"preserve\"></t></is></c>"
                )),
                Cell::Text(value) => rows.push_str(&format!(
                    "<c r=\"{reference}\" t=\"inlineStr\"><is><t xml:space=\"preserve\">{}</t></is></c>",
                    xml_escape(value)
                )),
                Cell::Int(value) => {
                    rows.push_str(&format!("<c r=\"{reference}\"><v>{value}</v></c>"))
                }
                Cell::Number(value) => {
                    rows.push_str(&format!("<c r=\"{reference}\"><v>{value}</v></c>"))
                }
            }
        }
        rows.push_str("</row>");
    }
    format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>{rows}</sheetData></worksheet>"#
    )
    .into_bytes()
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

fn xml_unescape(value: &str) -> String {
    value
        .replace("&quot;", "\"")
        .replace("&gt;", ">")
        .replace("&lt;", "<")
        .replace("&amp;", "&")
}

fn workbook_sheets(xml: &[u8]) -> Vec<(String, String)> {
    let text = String::from_utf8_lossy(xml);
    let mut out = Vec::new();
    let mut rest = text.as_ref();
    while let Some(start) = rest.find("<sheet ") {
        let Some(end) = rest[start..].find("/>") else {
            break;
        };
        let tag = &rest[start..start + end];
        let name = attr(tag, "name").unwrap_or_else(|| "Sheet".into());
        let rid = attr(tag, "r:id")
            .or_else(|| attr(tag, "id"))
            .unwrap_or_default();
        out.push((xml_unescape(&name), rid));
        rest = &rest[start + end + 2..];
    }
    out
}

fn parse_relationships(xml: &[u8]) -> BTreeMap<String, String> {
    let text = String::from_utf8_lossy(xml);
    let mut map = BTreeMap::new();
    let mut rest = text.as_ref();
    while let Some(start) = rest.find("<Relationship ") {
        let Some(end) = rest[start..].find("/>") else {
            break;
        };
        let tag = &rest[start..start + end];
        if let (Some(id), Some(target)) = (attr(tag, "Id"), attr(tag, "Target")) {
            map.insert(id, target);
        }
        rest = &rest[start + end + 2..];
    }
    map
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

fn parse_shared_strings(xml: &[u8]) -> Vec<String> {
    let text = String::from_utf8_lossy(xml);
    let mut out = Vec::new();
    let mut rest = text.as_ref();
    while let Some(start) = rest.find("<si") {
        let Some(end) = rest[start..].find("</si>") else {
            break;
        };
        out.push(texts_in(&rest[start..start + end]));
        rest = &rest[start + end + 5..];
    }
    out
}

fn parse_sheet(xml: &[u8], shared: &[String]) -> Vec<Vec<Cell>> {
    let text = String::from_utf8_lossy(xml);
    let mut cells: BTreeMap<(u32, u32), Cell> = BTreeMap::new();
    let mut rest = text.as_ref();
    while let Some(start) = rest.find("<c ") {
        let after = &rest[start..];
        let block_end = after
            .find("</c>")
            .map(|end| end + 4)
            .or_else(|| after.find("/>").map(|end| end + 2));
        let Some(block_end) = block_end else {
            break;
        };
        let block = &after[..block_end];
        if let Some((row, col, cell)) = parse_cell(block, shared) {
            cells.insert((row, col), cell);
        }
        rest = &after[block_end..];
    }
    let max_row = cells.keys().map(|(row, _)| *row).max().unwrap_or(0);
    let max_col = cells.keys().map(|(_, col)| *col).max().unwrap_or(0);
    let mut rows = Vec::new();
    for row in 1..=max_row {
        let mut values = Vec::new();
        for col in 1..=max_col {
            values.push(cells.get(&(row, col)).cloned().unwrap_or(Cell::Empty));
        }
        rows.push(values);
    }
    rows
}

fn parse_cell(block: &str, shared: &[String]) -> Option<(u32, u32, Cell)> {
    let header_end = block.find('>')?;
    let header = &block[..header_end];
    let reference = attr(header, "r")?;
    let split = reference.find(|ch: char| ch.is_ascii_digit())?;
    let (letters, digits) = reference.split_at(split);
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
            Cell::Number(float)
        } else {
            Cell::Text(raw)
        }
    } else if block.contains("<is>") {
        Cell::Text(texts_in(block))
    } else {
        Cell::Empty
    };
    Some((row, col, value))
}

fn texts_in(xml: &str) -> String {
    let mut out = String::new();
    let mut rest = xml;
    while let Some(start) = rest.find("<t") {
        let Some(gt) = rest[start..].find('>') else {
            break;
        };
        if rest[start + 2..start + gt]
            .chars()
            .next()
            .is_some_and(|ch| ch.is_ascii_alphabetic())
        {
            rest = &rest[start + 2..];
            continue;
        }
        let after = start + gt + 1;
        let Some(end) = rest[after..].find("</t>") else {
            break;
        };
        out.push_str(&xml_unescape(&rest[after..after + end]));
        rest = &rest[after + end + 4..];
    }
    out
}

fn tag_value(block: &str, name: &str) -> Option<String> {
    let open = format!("<{name}>");
    let close = format!("</{name}>");
    let start = block.find(&open)? + open.len();
    let end = block[start..].find(&close)? + start;
    Some(xml_unescape(&block[start..end]))
}

fn attr(tag: &str, name: &str) -> Option<String> {
    let key = format!("{name}=\"");
    let start = tag.find(&key)? + key.len();
    let end = tag[start..].find('"')? + start;
    Some(tag[start..end].to_string())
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
