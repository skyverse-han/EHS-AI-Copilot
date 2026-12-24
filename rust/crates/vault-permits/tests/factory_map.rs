use std::fs;
use std::path::PathBuf;

use vault_permits::{
    convert_cad_to_zones, parse_cad_file, parse_cad_json, parse_image_annotation,
    risk_level_by_type, validate_boundary_data,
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
