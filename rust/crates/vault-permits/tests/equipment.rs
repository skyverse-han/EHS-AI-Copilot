use std::fs;
use std::path::PathBuf;

use vault_permits::{
    fetch_equipment, map_equipment_status, read_equipment_file, sync_equipment, EquipmentStatus,
    ExternalSystemConfig, ExternalSystemKind, MemoryStore, NewEquipment,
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
