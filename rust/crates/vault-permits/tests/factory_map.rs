use std::fs;
use std::path::PathBuf;

use vault_permits::{
    convert_cad_to_zones, convert_image_annotation_to_zones, import_factory_map, parse_cad_file,
    parse_cad_json, parse_image_annotation, risk_level_by_type, validate_boundary_data,
    FactoryZone, MemoryStore, NewEquipment, ZoneUpdate,
};

const DXF: &str = "\
0
SECTION
2
ENTITIES
0
LWPOLYLINE
8
hazard-area
10
10.5
20
20.5
10
30.5
20
40.5
10
50.5
20
60.5
0
CIRCLE
8
office
10
1.5
20
2.5
40
3.5
0
LWPOLYLINE
8
办公
10
11.5
20
12.5
10
13.5
20
14.5
10
15.5
20
16.5
0
ENDSEC
0
EOF
";

fn temp_file(name: &str, bytes: &[u8]) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("vault-permits-cad-{}", std::process::id()));
    fs::create_dir_all(&dir).unwrap();
    let path = dir.join(name);
    fs::write(&path, bytes).unwrap();
    path
}

#[test]
fn dxf_sample_keeps_the_existing_polyline_parser() {
    let path = temp_file("plant.dxf", DXF.as_bytes());
    let parsed = parse_cad_file(&path).unwrap();
    assert_eq!(parsed.zones.len(), 2);
    assert_eq!(parsed.zones[0].id, "zone-1");
    assert_eq!(parsed.zones[0].name, "区域 1");
    assert_eq!(parsed.zones[0].layer, "hazard-area");
    assert_eq!(parsed.zones[0].zone_type, "危险品区");
    assert_eq!(parsed.zones[0].points.len(), 3);
    assert_eq!(parsed.zones[0].points[0].x, 10.5);
    assert_eq!(parsed.zones[0].points[0].y, 20.5);
    assert_eq!(parsed.zones[1].zone_type, "办公区");
    assert_eq!(parsed.bounds.min_x, 10.5);
    assert_eq!(parsed.bounds.max_y, 60.5);
    let drafts = convert_cad_to_zones(&parsed, Some("parent"));
    assert_eq!(drafts[0].risk_level, 5);
    assert_eq!(drafts[1].risk_level, 1);
    assert_eq!(drafts[0].description, "从 CAD 文件导入 - 图层: hazard-area");
    assert_eq!(drafts[0].parent_zone_id.as_deref(), Some("parent"));
    assert!(drafts[0].boundary_data.as_ref().unwrap()["type"] == "polygon");
}

#[test]
fn cad_rejects_extensions_other_than_dxf_and_json() {
    for name in ["plant.dwg", "plant.DXF", "plant.dxf.bak", "plant.bin"] {
        let path = temp_file(name, b"not a drawing");
        let error = parse_cad_file(&path).unwrap_err();
        assert_eq!(
            error.to_string(),
            "不支持的 CAD 文件格式，请使用 .dxf 或 .json 格式",
            "{name}"
        );
    }
    let json = temp_file("zones.json", r#"{"zones":[{"name":"罐区","type":"储罐区","points":[{"x":1,"y":2},{"x":3,"y":4},{"x":5,"y":6}]}]}"#.as_bytes());
    let parsed = parse_cad_file(&json).unwrap();
    assert_eq!(parsed.zones[0].zone_type, "储罐区");
    assert_eq!(risk_level_by_type(&parsed.zones[0].zone_type), 3);
    assert!(parse_cad_json("{}")
        .unwrap_err()
        .to_string()
        .contains("无效的 JSON CAD 数据格式"));
    assert!(parse_image_annotation("{}")
        .unwrap_err()
        .to_string()
        .contains("无效的图片标注数据格式"));
    assert!(validate_boundary_data(None));
    assert!(!validate_boundary_data(Some(
        &serde_json::json!({"type":"polygon","points":[{"x":1}]})
    )));
}

#[test]
fn image_annotation_json_can_be_imported_updated_deleted_and_exported() {
    let annotation = r##"{
        "imageUrl": "plant.png",
        "imageSize": {"width": 800, "height": 600},
        "zones": [
            {"name": "罐区东", "type": "危险品区", "label": "东侧储罐", "color": "#f00",
             "points": [{"x": 1, "y": 2}, {"x": 3, "y": 4}, {"x": 5, "y": 6}]},
            {"name": "办公楼", "label": "值班室",
             "points": [{"x": 7, "y": 8}, {"x": 9, "y": 10}, {"x": 11, "y": 12}]}
        ]
    }"##;
    let parsed = parse_image_annotation(annotation).unwrap();
    assert_eq!(parsed.image_url, "plant.png");
    assert_eq!(parsed.image_size.width, 800);
    let drafts = convert_image_annotation_to_zones(&parsed, Some("base"));
    assert_eq!(drafts[0].zone_name, "罐区东");
    assert_eq!(drafts[0].risk_level, 5);
    assert_eq!(drafts[0].description, "从图片标注导入 - 东侧储罐");
    assert_eq!(drafts[1].zone_type, "其他");
    assert_eq!(drafts[0].parent_zone_id.as_deref(), Some("base"));
    assert_eq!(
        drafts[0].boundary_data.as_ref().unwrap()["imageUrl"],
        "plant.png"
    );

    let mut store = MemoryStore::new();
    let created = store.import_image_annotation(annotation, None).unwrap();
    assert_eq!(created.len(), 2);
    assert_eq!(store.zones().len(), 2);
    let hazard = store
        .zones()
        .into_iter()
        .find(|zone| zone.zone_name == "罐区东")
        .unwrap();
    let updated = store
        .update_zone(
            &hazard.id,
            ZoneUpdate {
                zone_name: Some("罐区西".into()),
                zone_type: Some("储罐区".into()),
                risk_level: Some(3),
                description: Some("改名后的储罐区".into()),
                ..ZoneUpdate::default()
            },
        )
        .unwrap();
    assert_eq!(updated.zone_name, "罐区西");
    assert_eq!(updated.zone_type.as_deref(), Some("储罐区"));
    assert_eq!(updated.risk_level, 3);
    assert_eq!(store.zone(&hazard.id).unwrap().description.as_deref(), Some("改名后的储罐区"));

    let export_path = temp_file("factory-map.json", b"");
    store.write_factory_map(&export_path).unwrap();
    let exported = std::fs::read_to_string(&export_path).unwrap();
    let imported = import_factory_map(&exported).unwrap();
    let names: Vec<&str> = imported["zones"]
        .as_array()
        .unwrap()
        .iter()
        .map(|zone| zone["zoneName"].as_str().unwrap())
        .collect();
    assert!(names.contains(&"罐区西"));
    assert!(names.contains(&"办公楼"));
    assert_eq!(imported["metadata"]["source"], "manual");
    assert_eq!(imported["metadata"]["version"], "1.0.0");

    store.delete_zone(&hazard.id).unwrap();
    assert!(store.zone(&hazard.id).is_none());
    assert_eq!(store.zones().len(), 1);

    let parent = store.create_zone(FactoryZone {
        id: "parent-zone".into(),
        zone_name: "厂区".into(),
        zone_type: Some("其他".into()),
        parent_zone_id: None,
        boundary_data: None,
        risk_level: 2,
        description: None,
        created_at: 1,
        updated_at: 1,
    });
    store.create_zone(FactoryZone {
        id: "child-zone".into(),
        zone_name: "子区域".into(),
        zone_type: Some("其他".into()),
        parent_zone_id: Some(parent.id.clone()),
        boundary_data: None,
        risk_level: 2,
        description: None,
        created_at: 1,
        updated_at: 1,
    });
    assert_eq!(
        store.delete_zone(&parent.id).unwrap_err().to_string(),
        "请先删除子区域"
    );
    store
        .create_equipment(NewEquipment {
            equipment_name: "循环泵".into(),
            equipment_code: Some("P-01".into()),
            equipment_type: Some("泵".into()),
            location_zone_id: Some(store.zones()[0].id.clone()),
            status: None,
            last_maintenance_date: None,
            next_maintenance_date: None,
            description: None,
        });
    let occupied = store.equipment()[0].location_zone_id.clone().unwrap();
    assert_eq!(
        store.delete_zone(&occupied).unwrap_err().to_string(),
        "该区域下还有设备，请先移除设备"
    );
}
