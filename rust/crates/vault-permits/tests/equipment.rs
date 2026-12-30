use std::fs;
use std::path::PathBuf;

use vault_permits::{
    export_equipment_csv, export_equipment_json, export_equipment_xlsx, fetch_equipment,
    map_equipment_status, read_equipment_file, sync_equipment, write_equipment_file, write_xlsx,
    EquipmentStatus, EquipmentUpdate, ExternalSystemConfig, ExternalSystemKind, MemoryStore,
    NewEquipment, XlsxOut, XlsxWriteSheet,
};

fn temp_file(name: &str, bytes: &[u8]) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("vault-permits-eq-{}", std::process::id()));
    fs::create_dir_all(&dir).unwrap();
    let path = dir.join(name);
    fs::write(&path, bytes).unwrap();
    path
}

#[test]
fn imports_json_and_csv_and_maps_status_words() {
    assert_eq!(map_equipment_status(" 正常 "), EquipmentStatus::Normal);
    assert_eq!(map_equipment_status("维修中"), EquipmentStatus::Maintenance);
    assert_eq!(map_equipment_status("停用"), EquipmentStatus::OutOfService);
    assert_eq!(map_equipment_status("RUNNING"), EquipmentStatus::Normal);
    assert_eq!(map_equipment_status("不认识"), EquipmentStatus::Normal);

    let json = temp_file("equipment.json", r#"{"equipment":[{"id":"e1","name":"循环泵","code":"P-01","type":"泵","status":"维修中","lastMaintenance":1700000000000}]}"#.as_bytes());
    let rows = read_equipment_file(&json).unwrap();
    assert_eq!(rows[0].name, "循环泵");
    assert_eq!(rows[0].code, "P-01");
    assert_eq!(rows[0].last_maintenance, 1_700_000_000_000);

    let csv = temp_file(
        "equipment.csv",
        "name,code,status,type\n空压机,C-01,正常,压缩机\n".as_bytes(),
    );
    let csv_rows = read_equipment_file(&csv).unwrap();
    assert_eq!(csv_rows[0].status, "正常");

    let mut store = MemoryStore::new();
    store.create_equipment(NewEquipment {
        equipment_name: "旧泵".into(),
        equipment_code: Some("P-01".into()),
        equipment_type: Some("泵".into()),
        location_zone_id: None,
        status: Some(EquipmentStatus::Normal),
        last_maintenance_date: None,
        next_maintenance_date: None,
        description: None,
    });
    let synced = sync_equipment(&mut store, &rows);
    assert!(synced.success);
    assert_eq!(synced.updated, 1);
    assert_eq!(synced.imported, 0);
    let saved = store.equipment();
    assert_eq!(saved[0].equipment_name, "循环泵");
    assert_eq!(saved[0].status, EquipmentStatus::Maintenance);
    assert!(saved[0]
        .description
        .as_deref()
        .unwrap_or("")
        .starts_with("从外部系统同步 - "));

    let bad = temp_file("equipment.txt", b"name\n");
    let error = read_equipment_file(&bad).unwrap_err();
    assert_eq!(error.to_string(), "不支持的文件格式: .txt");
    assert!(fetch_equipment(
        &ExternalSystemConfig {
            kind: ExternalSystemKind::Database,
            endpoint: None,
            api_key: None,
            connection_string: None,
            file_path: None,
        },
        None
    )
    .unwrap_err()
    .to_string()
    .contains("未配置数据库连接字符串"));
    assert!(fetch_equipment(
        &ExternalSystemConfig {
            kind: ExternalSystemKind::Database,
            endpoint: None,
            api_key: None,
            connection_string: Some("postgres://example".into()),
            file_path: None,
        },
        None
    )
    .unwrap()
    .is_empty());
}

#[test]
fn imports_xlsx_equipment_and_keeps_json_csv_xlsx_export() {
    let bytes = write_xlsx(&[XlsxWriteSheet {
        name: "设备台账".into(),
        rows: vec![
            vec![
                XlsxOut::Text("设备名称".into()),
                XlsxOut::Text("设备编号".into()),
                XlsxOut::Text("设备类型".into()),
                XlsxOut::Text("状态".into()),
                XlsxOut::Text("区域".into()),
            ],
            vec![
                XlsxOut::Text("循环泵".into()),
                XlsxOut::Text("P-01".into()),
                XlsxOut::Text("泵".into()),
                XlsxOut::Text("维修中".into()),
                XlsxOut::Text("罐区".into()),
            ],
        ],
    }])
    .unwrap();
    let path = temp_file("equipment.xlsx", &bytes);
    let rows = read_equipment_file(&path).unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].name, "循环泵");
    assert_eq!(rows[0].code, "P-01");
    assert_eq!(rows[0].status, "维修中");
    assert_eq!(rows[0].location, "罐区");

    let mut store = MemoryStore::new();
    let synced = sync_equipment(&mut store, &rows);
    assert!(synced.success);
    assert_eq!(synced.imported, 1);
    assert_eq!(store.equipment()[0].equipment_name, "循环泵");
    assert_eq!(store.equipment()[0].status, EquipmentStatus::Maintenance);

    let exported_xlsx = export_equipment_xlsx(&store.equipment()).unwrap();
    let round_trip = temp_file("equipment-export.xlsx", &exported_xlsx);
    let reread = read_equipment_file(&round_trip).unwrap();
    assert_eq!(reread[0].name, "循环泵");
    assert_eq!(reread[0].code, "P-01");

    let json = export_equipment_json(&store.equipment());
    assert!(json.contains("\"equipment\""));
    assert!(json.contains("循环泵"));
    let csv = export_equipment_csv(&store.equipment());
    assert!(csv.contains("设备名称"));
    assert!(csv.contains("循环泵"));
    let json_path = temp_file("equipment-export.json", b"");
    write_equipment_file(&json_path, &store.equipment()).unwrap();
    let json_rows = read_equipment_file(&json_path).unwrap();
    assert_eq!(json_rows[0].name, "循环泵");
}

#[test]
fn one_equipment_record_can_be_added_updated_and_deleted() {
    let mut store = MemoryStore::new();
    let created = store.create_equipment(NewEquipment {
        equipment_name: "空压机".into(),
        equipment_code: Some("C-01".into()),
        equipment_type: Some("压缩机".into()),
        location_zone_id: None,
        status: Some(EquipmentStatus::Normal),
        last_maintenance_date: None,
        next_maintenance_date: None,
        description: Some("手工添加".into()),
    });
    assert_eq!(store.equipment().len(), 1);
    assert_eq!(created.equipment_name, "空压机");

    let updated = store
        .update_equipment(
            &created.id,
            EquipmentUpdate {
                equipment_name: Some("备用空压机".into()),
                status: Some(EquipmentStatus::OutOfService),
                description: Some("停用待修".into()),
                ..EquipmentUpdate::default()
            },
        )
        .unwrap();
    assert_eq!(updated.equipment_name, "备用空压机");
    assert_eq!(updated.status, EquipmentStatus::OutOfService);
    assert_eq!(store.equipment()[0].description.as_deref(), Some("停用待修"));

    store.delete_equipment(&created.id).unwrap();
    assert!(store.equipment().is_empty());
    assert_eq!(
        store
            .update_equipment(&created.id, EquipmentUpdate::default())
            .unwrap_err()
            .to_string(),
        "设备不存在"
    );
}
