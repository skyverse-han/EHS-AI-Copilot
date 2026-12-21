use std::fs;
use std::path::Path;

use crate::error::PermitError;
use crate::model::{
    CertificateInput, PersonnelImportRow, PersonnelImportStats, PersonnelRole, WorkPermit,
};
use crate::store::MemoryStore;
use crate::timeutil::{excel_serial_to_utc_date, local_date_text, parse_local_date};
use crate::xlsx::{range_exceeds, read_xlsx_book, write_xlsx, XlsxCell, XlsxOut, XlsxWriteSheet};

pub const PERSONNEL_HEADERS: [&str; 9] = [
    "姓名",
    "工号",
    "电话",
    "角色",
    "证书类型",
    "证书编号",
    "发证日期",
    "到期日期",
    "发证机关",
];
pub const PERSONNEL_SHEET: &str = "人员与资质";
const MAX_DATA_ROWS: u32 = 5000;
const MAX_XLSX_SIZE: u64 = 20 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CompanySession {
    pub company_id: String,
    pub revision: u64,
}

pub fn import_personnel_excel(
    store: &mut MemoryStore,
    company_id: &str,
    permit_id: &str,
    path: &Path,
    mut session: impl FnMut() -> CompanySession,
    mut assert_current: impl FnMut() -> Result<(), PermitError>,
) -> Result<PersonnelImportStats, PermitError> {
    let started = session();
    if started.company_id != company_id {
        return Err(PermitError::new("企业会话已改变"));
    }
    let permit = store.personnel_snapshot(company_id, permit_id)?;
    if permit.status.as_str() != "draft" && permit.status.as_str() != "rejected" {
        return Err(PermitError::new("仅草稿或驳回状态可导入"));
    }
    let rows = read_personnel_file(path)?;
    let current = session();
    if current.company_id != company_id || current.revision != started.revision {
        return Err(PermitError::new("企业会话已改变，请重新导入"));
    }
    assert_current()?;
    store.import_personnel_rows(company_id, permit_id, permit.revision, &rows)
}

pub fn generate_personnel_excel(
    store: &MemoryStore,
    company_id: &str,
    permit_id: &str,
    session: &CompanySession,
) -> Result<Vec<u8>, PermitError> {
    if session.company_id != company_id {
        return Err(PermitError::new("企业会话已改变"));
    }
    let permit = store.personnel_snapshot(company_id, permit_id)?;
    write_personnel_workbook(company_id, permit_id, &permit, store.now_millis())
}

pub fn personnel_workbook_bytes(
    company_id: &str,
    permit_id: &str,
    permit: &WorkPermit,
    exported_at: i64,
) -> Result<Vec<u8>, PermitError> {
    write_personnel_workbook(company_id, permit_id, permit, exported_at)
}

fn write_personnel_workbook(
    company_id: &str,
    permit_id: &str,
    permit: &WorkPermit,
    exported_at: i64,
) -> Result<Vec<u8>, PermitError> {
    let mut rows = vec![PERSONNEL_HEADERS
        .iter()
        .map(|header| XlsxOut::Text((*header).to_string()))
        .collect()];
    for person in &permit.personnel {
        let certificates = if person.certificates.is_empty() {
            vec![None]
        } else {
            person.certificates.iter().map(Some).collect::<Vec<_>>()
        };
        for certificate in certificates {
            rows.push(vec![
                XlsxOut::Text(person.name.clone()),
                XlsxOut::Text(person.employee_id.clone().unwrap_or_default()),
                XlsxOut::Text(person.phone.clone().unwrap_or_default()),
                XlsxOut::Text(person.role.as_str().to_string()),
                XlsxOut::Text(
                    certificate
                        .map(|item| item.certificate_type.clone())
                        .unwrap_or_default(),
                ),
                XlsxOut::Text(
                    certificate
                        .and_then(|item| item.certificate_number.clone())
                        .unwrap_or_default(),
                ),
                XlsxOut::Text(
                    certificate
                        .and_then(|item| item.issue_date)
                        .map(local_date_text)
                        .unwrap_or_default(),
                ),
                XlsxOut::Text(
                    certificate
                        .and_then(|item| item.expiry_date)
                        .map(local_date_text)
                        .unwrap_or_default(),
                ),
                XlsxOut::Text(
                    certificate
                        .and_then(|item| item.issuing_authority.clone())
                        .unwrap_or_default(),
                ),
            ]);
        }
    }
    let source = vec![
        vec![
            XlsxOut::Text("项目".to_string()),
            XlsxOut::Text("值".to_string()),
        ],
        vec![
            XlsxOut::Text("企业ID".to_string()),
            XlsxOut::Text(company_id.to_string()),
        ],
        vec![
            XlsxOut::Text("作业票ID".to_string()),
            XlsxOut::Text(permit_id.to_string()),
        ],
        vec![
            XlsxOut::Text("版本".to_string()),
            XlsxOut::Number(permit.revision as f64),
        ],
        vec![
            XlsxOut::Text("导出时间".to_string()),
            XlsxOut::Text(crate::timeutil::iso_utc(exported_at)),
        ],
    ];
    write_xlsx(&[
        XlsxWriteSheet {
            name: PERSONNEL_SHEET.to_string(),
            rows,
        },
        XlsxWriteSheet {
            name: "来源".to_string(),
            rows: source,
        },
    ])
}

fn read_personnel_file(path: &Path) -> Result<Vec<PersonnelImportRow>, PermitError> {
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("");
    if !extension.eq_ignore_ascii_case("xlsx") {
        return Err(PermitError::new("仅支持xlsx文件"));
    }
    let metadata = fs::metadata(path).map_err(|error| PermitError::new(error.to_string()))?;
    if !metadata.is_file() {
        return Err(PermitError::new("请选择有效的xlsx文件"));
    }
    if metadata.len() > MAX_XLSX_SIZE {
        return Err(PermitError::new("Excel文件超过20MB"));
    }
    let bytes = fs::read(path).map_err(|error| PermitError::new(error.to_string()))?;
    if bytes.len() as u64 > MAX_XLSX_SIZE {
        return Err(PermitError::new("Excel文件超过20MB"));
    }
    parse_personnel_workbook(&bytes)
}

pub fn parse_personnel_workbook(bytes: &[u8]) -> Result<Vec<PersonnelImportRow>, PermitError> {
    let book = read_xlsx_book(bytes)?;
    for name in &book.defined_names {
        if name.name != "_xlnm._FilterDatabase" {
            return Err(PermitError::new("人员工作簿不支持自定义名称或打印范围"));
        }
        if range_exceeds(&name.refers_to) {
            return Err(PermitError::new("仅支持9列、5000数据行"));
        }
    }
    for sheet in &book.sheets {
        if sheet.has_merge {
            return Err(PermitError::new("人员工作簿不支持合并单元格"));
        }
        if sheet.dimension_exceeds
            || sheet.columns_exceed
            || sheet.max_column > PERSONNEL_HEADERS.len() as u32
            || sheet.max_row > MAX_DATA_ROWS + 1
        {
            return Err(PermitError::new("仅支持9列、5000数据行"));
        }
    }
    let sheet = book
        .sheets
        .iter()
        .find(|sheet| sheet.name == PERSONNEL_SHEET)
        .ok_or_else(|| PermitError::new(format!("缺少工作表：{PERSONNEL_SHEET}")))?;
    let header = sheet.rows.get(&1);
    for (index, expected) in PERSONNEL_HEADERS.iter().enumerate() {
        let actual = header
            .and_then(|row| row.get(&(index as u32 + 1)))
            .map(display_cell)
            .unwrap_or_default();
        if actual != *expected {
            return Err(PermitError::new(format!("第1行 {expected}：表头不匹配")));
        }
    }
    let mut imported = Vec::new();
    for (row_number, row) in &sheet.rows {
        if *row_number == 1 {
            continue;
        }
        let text = |column: u32| -> Result<String, PermitError> {
            let field = PERSONNEL_HEADERS[(column - 1) as usize];
            text_cell(row.get(&column), *row_number, field)
        };
        let name = text(1)?;
        let employee_id = text(2)?;
        let phone = text(3)?;
        let role_text = text(4)?;
        let certificate_type = text(5)?;
        let certificate_number = text(6)?;
        let issue_date = date_cell(row.get(&7), *row_number, PERSONNEL_HEADERS[6])?;
        let expiry_date = date_cell(row.get(&8), *row_number, PERSONNEL_HEADERS[7])?;
        let issuing_authority = text(9)?;
        let has_certificate = !certificate_type.is_empty()
            || !certificate_number.is_empty()
            || !issuing_authority.is_empty()
            || issue_date.is_some()
            || expiry_date.is_some();
        if name.is_empty()
            && employee_id.is_empty()
            && phone.is_empty()
            && role_text.is_empty()
            && !has_certificate
        {
            continue;
        }
        if name.is_empty() {
            return Err(PermitError::new(format!("第{row_number}行 姓名：必填")));
        }
        let Some(role) = PersonnelRole::parse(&role_text) else {
            return Err(PermitError::new(format!(
                "第{row_number}行 角色：请选择负责人、监护人或作业人员"
            )));
        };
        let mut certificates = Vec::new();
        if has_certificate {
            if certificate_type.is_empty() {
                return Err(PermitError::new(format!("第{row_number}行 证书类型：必填")));
            }
            if certificate_number.is_empty() {
                return Err(PermitError::new(format!("第{row_number}行 证书编号：必填")));
            }
            let Some(issue_date) = issue_date else {
                return Err(PermitError::new(format!("第{row_number}行 发证日期：必填")));
            };
            let Some(expiry_date) = expiry_date else {
                return Err(PermitError::new(format!("第{row_number}行 到期日期：必填")));
            };
            if issue_date > expiry_date {
                return Err(PermitError::new(format!(
                    "第{row_number}行 到期日期：不得早于发证日期"
                )));
            }
            certificates.push(CertificateInput {
                certificate_type,
                certificate_number: Some(certificate_number),
                issue_date: Some(issue_date),
                expiry_date: Some(expiry_date),
                issuing_authority: if issuing_authority.is_empty() {
                    None
                } else {
                    Some(issuing_authority)
                },
            });
        }
        imported.push(PersonnelImportRow {
            name,
            employee_id: if employee_id.is_empty() {
                None
            } else {
                Some(employee_id)
            },
            phone: if phone.is_empty() { None } else { Some(phone) },
            role,
            certificates,
            row_number: Some(*row_number),
        });
    }
    if imported.is_empty() {
        return Err(PermitError::new("没有有效人员数据行"));
    }
    Ok(imported)
}

fn display_cell(cell: &XlsxCell) -> String {
    match cell {
        XlsxCell::Text(value) => value.clone(),
        XlsxCell::Number(value) | XlsxCell::DateSerial(value) => number_text(*value),
        _ => String::new(),
    }
}

fn text_cell(cell: Option<&XlsxCell>, row: u32, field: &str) -> Result<String, PermitError> {
    match cell {
        None | Some(XlsxCell::Blank) => Ok(String::new()),
        Some(XlsxCell::Text(value)) => Ok(value.trim().to_string()),
        Some(XlsxCell::Number(value) | XlsxCell::DateSerial(value)) => Ok(number_text(*value)),
        Some(XlsxCell::Formula | XlsxCell::RichText) => Err(PermitError::new(format!(
            "第{row}行 {field}：不支持公式、富文本或非文本数据"
        ))),
    }
}

fn date_cell(cell: Option<&XlsxCell>, row: u32, field: &str) -> Result<Option<i64>, PermitError> {
    let Some(cell) = cell else {
        return Ok(None);
    };
    let date_text = match cell {
        XlsxCell::Blank => return Ok(None),
        XlsxCell::DateSerial(serial) => excel_serial_to_utc_date(*serial).unwrap_or_default(),
        XlsxCell::Text(value) => value.trim().to_string(),
        XlsxCell::Number(value) => number_text(*value),
        XlsxCell::Formula | XlsxCell::RichText => {
            return Err(PermitError::new(format!(
                "第{row}行 {field}：不支持公式、富文本或非文本数据"
            )));
        }
    };
    if date_text.is_empty() {
        return Ok(None);
    }
    parse_local_date(&date_text)
        .map(Some)
        .ok_or_else(|| PermitError::new(format!("第{row}行 {field}：需要有效YYYY-MM-DD日期")))
}

fn number_text(value: f64) -> String {
    if value.fract() == 0.0 && value.abs() < 1e15 {
        format!("{}", value as i64)
    } else {
        value.to_string()
    }
}
