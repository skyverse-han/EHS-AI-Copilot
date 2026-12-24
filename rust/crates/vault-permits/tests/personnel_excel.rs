use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};

use chrono::{Local, NaiveDate};
use vault_permits::{
    generate_personnel_excel, import_personnel_excel, parse_personnel_workbook, write_xlsx,
    CompanySession, MemoryStore, NewWorkPermit, PersonnelRole, WorkPermitStatus, WorkTypeCategory,
    XlsxCell, XlsxOut, XlsxWriteSheet, PERSONNEL_HEADERS, PERSONNEL_SHEET,
};

fn local_millis(year: i32, month: u32, day: u32) -> i64 {
    let naive = NaiveDate::from_ymd_opt(year, month, day)
        .unwrap()
        .and_hms_opt(0, 0, 0)
        .unwrap();
    naive
        .and_local_timezone(Local)
        .earliest()
        .unwrap()
        .timestamp_millis()
}

fn temp_file(name: &str, bytes: &[u8]) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("vault-permits-xlsx-{}", std::process::id()));
    fs::create_dir_all(&dir).unwrap();
    let path = dir.join(name);
    fs::write(&path, bytes).unwrap();
    path
}

fn draft_store() -> (MemoryStore, String) {
    let mut store = MemoryStore::new();
    let kind = store
        .create_work_type("测试动火", WorkTypeCategory::Custom, None, Some(3))
        .unwrap();
    let permit = store
        .create_work_permit(NewWorkPermit {
            work_type_id: kind.id,
            work_location: "测试车间".into(),
            work_start_time: local_millis(2026, 11, 11),
            work_end_time: local_millis(2026, 11, 11) + 2 * 60 * 60 * 1000,
            work_content: "测试工作内容".into(),
            work_area_description: None,
            applicant_name: "测试申请人".into(),
            applicant_department: None,
            applicant_phone: None,
            company_id: "company-a".into(),
        })
        .unwrap();
    (store, permit.id)
}

fn text_row(values: &[&str]) -> Vec<XlsxOut> {
    values
        .iter()
        .map(|value| XlsxOut::Text((*value).to_string()))
        .collect()
}

#[test]
fn personnel_workbook_uses_the_fixed_headers_and_round_trips() {
    let (mut store, permit_id) = draft_store();
    let header = text_row(&PERSONNEL_HEADERS.map(|item| item));
    let row = text_row(&[
        "测试人员",
        "0001",
        "01234",
        "负责人",
        "测试动火",
        "0007",
        "2024-02-29",
        "2028-02-29",
        "测试机关",
    ]);
    let other = text_row(&[
        "测试人员",
        "0001",
        "01234",
        "负责人",
        "另一资质",
        "0008",
        "2024-02-29",
        "2028-02-29",
        "测试机关",
    ]);
    let bytes = write_xlsx(&[XlsxWriteSheet {
        name: PERSONNEL_SHEET.into(),
        rows: vec![header, row.clone(), other.clone(), row],
    }])
    .unwrap();
    let path = temp_file("people.xlsx", &bytes);
    let session_revision = AtomicU64::new(1);
    let stats = import_personnel_excel(
        &mut store,
        "company-a",
        &permit_id,
        &path,
        || CompanySession {
            company_id: "company-a".into(),
            revision: session_revision.load(Ordering::SeqCst),
        },
        || Ok(()),
    )
    .unwrap();
    assert_eq!(
        (
            stats.added_personnel,
            stats.added_certificates,
            stats.skipped_duplicates
        ),
        (1, 2, 3)
    );
    let permit = store.work_permit(&permit_id, "company-a").unwrap();
    assert!(permit.revision >= 1);
    let person = &permit.personnel[0];
    assert_eq!(person.employee_id.as_deref(), Some("0001"));
    assert_eq!(person.phone.as_deref(), Some("01234"));
    assert_eq!(person.role, PersonnelRole::Leader);
    assert_eq!(person.certificates.len(), 2);
    let issue = person
        .certificates
        .iter()
        .find(|item| item.certificate_number.as_deref() == Some("0007"))
        .unwrap();
    assert_eq!(issue.issue_date, Some(local_millis(2024, 2, 29)));
    assert_eq!(issue.expiry_date, Some(local_millis(2028, 2, 29)));

    let exported = generate_personnel_excel(
        &store,
        "company-a",
        &permit_id,
        &CompanySession {
            company_id: "company-a".into(),
            revision: 1,
        },
    )
    .unwrap();
    let book = vault_permits::read_xlsx_book(&exported).unwrap();
    let sheet = book
        .sheets
        .iter()
        .find(|sheet| sheet.name == PERSONNEL_SHEET)
        .unwrap();
    let headers: Vec<_> = (1..=9)
        .map(|column| match sheet.rows[&1][&column] {
            XlsxCell::Text(ref value) => value.clone(),
            _ => panic!("表头应为文本"),
        })
        .collect();
    assert_eq!(headers, PERSONNEL_HEADERS);
    assert!(matches!(&sheet.rows[&2][&2], XlsxCell::Text(value) if value == "0001"));
    let source = book
        .sheets
        .iter()
        .find(|sheet| sheet.name == "来源")
        .unwrap();
    assert!(
        matches!(source.rows[&4][&2], XlsxCell::Number(value) if value == permit.revision as f64)
    );
}

#[test]
fn personnel_import_rejects_bad_rows_extensions_and_a_missing_sheet() {
    let bad_date = write_xlsx(&[XlsxWriteSheet {
        name: PERSONNEL_SHEET.into(),
        rows: vec![
            text_row(&PERSONNEL_HEADERS.map(|item| item)),
            text_row(&[
                "坏日期",
                "002",
                "",
                "作业人员",
                "动火",
                "007",
                "2025-02-29",
                "2028-01-01",
                "",
            ]),
        ],
    }])
    .unwrap();
    assert!(parse_personnel_workbook(&bad_date)
        .unwrap_err()
        .to_string()
        .contains("第2行 发证日期"));
    let bad_role = write_xlsx(&[XlsxWriteSheet {
        name: PERSONNEL_SHEET.into(),
        rows: vec![
            text_row(&PERSONNEL_HEADERS.map(|item| item)),
            text_row(&["员工", "001", "", "worker", "", "", "", "", ""]),
        ],
    }])
    .unwrap();
    assert!(parse_personnel_workbook(&bad_role)
        .unwrap_err()
        .to_string()
        .contains("第2行 角色"));
    let header = text_row(&PERSONNEL_HEADERS.map(|item| item));
    assert!(parse_personnel_workbook(
        &write_xlsx(&[XlsxWriteSheet {
            name: PERSONNEL_SHEET.into(),
            rows: vec![header.clone()]
        }])
        .unwrap()
    )
    .unwrap_err()
    .to_string()
    .contains("没有有效"));
    let mut wide = header.clone();
    wide.push(XlsxOut::Text("多余".into()));
    assert!(parse_personnel_workbook(
        &write_xlsx(&[XlsxWriteSheet {
            name: PERSONNEL_SHEET.into(),
            rows: vec![
                wide,
                text_row(&["员工", "", "", "监护人", "", "", "", "", ""])
            ]
        }])
        .unwrap()
    )
    .unwrap_err()
    .to_string()
    .contains("仅支持9列、5000数据行"));
    assert!(parse_personnel_workbook(
        &write_xlsx(&[XlsxWriteSheet {
            name: "其他".into(),
            rows: vec![header]
        }])
        .unwrap()
    )
    .unwrap_err()
    .to_string()
    .contains("缺少工作表"));

    let (mut store, permit_id) = draft_store();
    let path = temp_file("people.csv", "姓名".as_bytes());
    assert!(import_personnel_excel(
        &mut store,
        "company-a",
        &permit_id,
        &path,
        || CompanySession {
            company_id: "company-a".into(),
            revision: 1
        },
        || Ok(())
    )
    .unwrap_err()
    .to_string()
    .contains("仅支持xlsx文件"));
    let huge = temp_file("huge.xlsx", &vec![0u8; 20 * 1024 * 1024 + 1]);
    assert!(import_personnel_excel(
        &mut store,
        "company-a",
        &permit_id,
        &huge,
        || CompanySession {
            company_id: "company-a".into(),
            revision: 1
        },
        || Ok(())
    )
    .unwrap_err()
    .to_string()
    .contains("超过20MB"));
}

#[test]
fn personnel_import_checks_session_status_and_cancellation() {
    let (mut store, permit_id) = draft_store();
    let bytes = write_xlsx(&[XlsxWriteSheet {
        name: PERSONNEL_SHEET.into(),
        rows: vec![
            text_row(&PERSONNEL_HEADERS.map(|item| item)),
            text_row(&["员工", "001", "", "监护人", "", "", "", "", ""]),
        ],
    }])
    .unwrap();
    let path = temp_file("one.xlsx", &bytes);
    let calls = AtomicU64::new(0);
    let error = import_personnel_excel(
        &mut store,
        "company-a",
        &permit_id,
        &path,
        || {
            let call = calls.fetch_add(1, Ordering::SeqCst);
            CompanySession {
                company_id: "company-a".into(),
                revision: if call == 0 { 1 } else { 2 },
            }
        },
        || Ok(()),
    )
    .unwrap_err();
    assert!(error.to_string().contains("企业会话已改变"));
    assert_eq!(
        store
            .work_permit(&permit_id, "company-a")
            .unwrap()
            .personnel
            .len(),
        0
    );

    let error = import_personnel_excel(
        &mut store,
        "company-a",
        &permit_id,
        &path,
        || CompanySession {
            company_id: "company-a".into(),
            revision: 1,
        },
        || Err(vault_permits::PermitError::new("请求已撤销")),
    )
    .unwrap_err();
    assert_eq!(error.to_string(), "请求已撤销");

    let permit = store.work_permit(&permit_id, "company-a").unwrap();
    store
        .transition(
            "company-a",
            vault_permits::LifecycleInput {
                id: permit_id.clone(),
                expected_revision: permit.revision,
                action: vault_permits::WorkPermitAction::Cancel,
                actor: "甲".into(),
                note: "取消".into(),
            },
        )
        .unwrap();
    assert_eq!(
        store.work_permit(&permit_id, "company-a").unwrap().status,
        WorkPermitStatus::Cancelled
    );
    let error = import_personnel_excel(
        &mut store,
        "company-a",
        &permit_id,
        &path,
        || CompanySession {
            company_id: "company-a".into(),
            revision: 1,
        },
        || Ok(()),
    )
    .unwrap_err();
    assert!(error.to_string().contains("仅草稿"));
    let error = generate_personnel_excel(
        &store,
        "company-b",
        &permit_id,
        &CompanySession {
            company_id: "company-a".into(),
            revision: 1,
        },
    )
    .unwrap_err();
    assert!(error.to_string().contains("企业会话"));
}
