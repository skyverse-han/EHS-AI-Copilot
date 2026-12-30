use std::fs;
use std::path::Path;

use serde_json::{json, Value};

use crate::error::PermitError;
use crate::model::FactoryZone;

#[derive(Debug, Clone, PartialEq)]
pub struct CadParseResult {
    pub zones: Vec<CadZone>,
    pub bounds: Bounds,
}

#[derive(Debug, Clone, PartialEq)]
pub struct CadZone {
    pub id: String,
    pub name: String,
    pub zone_type: String,
    pub points: Vec<Point>,
    pub layer: String,
    pub properties: Value,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Point {
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Bounds {
    pub min_x: f64,
    pub min_y: f64,
    pub max_x: f64,
    pub max_y: f64,
}

impl Default for Bounds {
    fn default() -> Self {
        Self {
            min_x: f64::INFINITY,
            min_y: f64::INFINITY,
            max_x: f64::NEG_INFINITY,
            max_y: f64::NEG_INFINITY,
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct ImageAnnotation {
    pub zones: Vec<Value>,
    pub image_url: String,
    pub image_size: ImageSize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ImageSize {
    pub width: i64,
    pub height: i64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ManualZoneConfig {
    pub name: String,
    pub zone_type: String,
    pub parent_zone_id: Option<String>,
    pub description: Option<String>,
    pub risk_level: i64,
    pub boundary_data: Option<Value>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ZoneDraft {
    pub zone_name: String,
    pub zone_type: String,
    pub parent_zone_id: Option<String>,
    pub boundary_data: Option<Value>,
    pub risk_level: i64,
    pub description: String,
}

/// 先读文件，再按路径后缀选择解析器。`.dxf` 和 `.json` 以外，包括 `.dwg`，都拒绝。
/// 后缀区分大小写，和现有 `endsWith` 一样。
pub fn parse_cad_file(path: &Path) -> Result<CadParseResult, PermitError> {
    let bytes = fs::read(path).map_err(|error| PermitError::new(error.to_string()))?;
    let text = String::from_utf8_lossy(&bytes);
    let path_text = path.to_string_lossy();
    if path_text.ends_with(".dxf") {
        Ok(parse_dxf(&text))
    } else if path_text.ends_with(".json") {
        parse_cad_json(&text)
    } else {
        Err(PermitError::new(
            "不支持的 CAD 文件格式，请使用 .dxf 或 .json 格式",
        ))
    }
}

/// 现有自制 DXF 文本解析。只收集至少三个点的折线，不解析圆，也不换成完整 CAD 库。
pub fn parse_dxf(content: &str) -> CadParseResult {
    let lines: Vec<&str> = content.split('\n').collect();
    let mut zones = Vec::new();
    let mut bounds = Bounds::default();
    let mut current_section = String::new();
    let mut current: Option<Entity> = None;
    let mut id = 0u32;

    for (index, raw) in lines.iter().enumerate() {
        let line = raw.trim();
        if line == "SECTION" {
            if lines.get(index + 1).map(|item| item.trim()) == Some("2") {
                current_section = lines
                    .get(index + 2)
                    .map(|item| item.trim())
                    .unwrap_or("")
                    .to_string();
            }
        }
        if current_section != "ENTITIES" {
            continue;
        }
        if line == "LWPOLYLINE" || line == "POLYLINE" {
            current = Some(Entity::polyline());
            continue;
        }
        if line == "CIRCLE" {
            current = Some(Entity::circle());
            continue;
        }
        if line == "ENDSEC" || line == "0" {
            if let Some(entity) = current.take() {
                if entity.kind == EntityKind::Polyline && entity.points.len() >= 3 {
                    id += 1;
                    zones.push(CadZone {
                        id: format!("zone-{id}"),
                        name: format!("区域 {id}"),
                        zone_type: guess_zone_type(&entity.layer),
                        points: entity.points,
                        layer: entity.layer,
                        properties: json!({}),
                    });
                }
            }
            continue;
        }
        let Some(entity) = current.as_mut() else {
            continue;
        };
        if line == "8" {
            entity.layer = lines
                .get(index + 1)
                .map(|item| item.trim())
                .filter(|item| !item.is_empty())
                .unwrap_or("0")
                .to_string();
        } else if line == "10" && entity.kind == EntityKind::Polyline {
            let x = js_parse_float(lines.get(index + 1).map(|item| item.trim()).unwrap_or(""));
            let y = js_parse_float(lines.get(index + 3).map(|item| item.trim()).unwrap_or(""));
            entity.points.push(Point { x, y });
            bounds.min_x = js_min(bounds.min_x, x);
            bounds.min_y = js_min(bounds.min_y, y);
            bounds.max_x = js_max(bounds.max_x, x);
            bounds.max_y = js_max(bounds.max_y, y);
        }
    }

    CadParseResult { zones, bounds }
}

pub fn parse_cad_json(content: &str) -> Result<CadParseResult, PermitError> {
    let data: Value =
        serde_json::from_str(content).map_err(|error| PermitError::new(error.to_string()))?;
    let Some(zones_value) = data.get("zones").and_then(Value::as_array) else {
        return Err(PermitError::new("无效的 JSON CAD 数据格式"));
    };
    let mut bounds = Bounds::default();
    let mut zones = Vec::new();
    for (index, zone) in zones_value.iter().enumerate() {
        let points = zone
            .get("points")
            .and_then(Value::as_array)
            .map(|points| {
                points
                    .iter()
                    .filter_map(|point| {
                        let x = point.get("x")?.as_f64()?;
                        let y = point.get("y")?.as_f64()?;
                        Some(Point { x, y })
                    })
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        for point in &points {
            bounds.min_x = js_min(bounds.min_x, point.x);
            bounds.min_y = js_min(bounds.min_y, point.y);
            bounds.max_x = js_max(bounds.max_x, point.x);
            bounds.max_y = js_max(bounds.max_y, point.y);
        }
        zones.push(CadZone {
            id: zone
                .get("id")
                .and_then(Value::as_str)
                .map(str::to_string)
                .unwrap_or_else(|| format!("zone-{}", index + 1)),
            name: zone
                .get("name")
                .and_then(Value::as_str)
                .map(str::to_string)
                .unwrap_or_else(|| format!("区域 {}", index + 1)),
            zone_type: zone
                .get("type")
                .and_then(Value::as_str)
                .unwrap_or("unknown")
                .to_string(),
            points,
            layer: zone
                .get("layer")
                .and_then(Value::as_str)
                .unwrap_or("0")
                .to_string(),
            properties: zone.get("properties").cloned().unwrap_or_else(|| json!({})),
        });
    }
    Ok(CadParseResult { zones, bounds })
}

pub fn guess_zone_type(layer: &str) -> String {
    let layer_lower = layer.to_lowercase();
    if layer_lower.contains("production") || layer_lower.contains("生产") {
        "生产区".to_string()
    } else if layer_lower.contains("warehouse")
        || layer_lower.contains("仓储")
        || layer_lower.contains("仓库")
    {
        "仓储区".to_string()
    } else if layer_lower.contains("office") || layer_lower.contains("办公") {
        "办公区".to_string()
    } else if layer_lower.contains("storage") || layer_lower.contains("储罐") {
        "储罐区".to_string()
    } else if layer_lower.contains("utility") || layer_lower.contains("公用") {
        "公用工程区".to_string()
    } else if layer_lower.contains("hazard") || layer_lower.contains("危险") {
        "危险品区".to_string()
    } else {
        "其他".to_string()
    }
}

pub fn risk_level_by_type(zone_type: &str) -> i64 {
    let value = zone_type.to_lowercase();
    if value.contains("危险") || value.contains("hazard") {
        5
    } else if value.contains("生产") || value.contains("production") {
        4
    } else if value.contains("仓储") || value.contains("warehouse") || value.contains("储罐") {
        3
    } else if value.contains("公用") || value.contains("utility") {
        2
    } else if value.contains("办公") || value.contains("office") {
        1
    } else {
        2
    }
}

pub fn convert_cad_to_zones(cad: &CadParseResult, base_zone_id: Option<&str>) -> Vec<ZoneDraft> {
    cad.zones.iter().map(|zone| ZoneDraft {
        zone_name: zone.name.clone(),
        zone_type: zone.zone_type.clone(),
        parent_zone_id: base_zone_id.map(str::to_string),
        boundary_data: Some(json!({
            "type": "polygon",
            "points": zone.points.iter().map(|point| json!({"x": point.x, "y": point.y})).collect::<Vec<_>>(),
            "layer": zone.layer,
            "properties": zone.properties,
        })),
        risk_level: risk_level_by_type(&zone.zone_type),
        description: format!("从 CAD 文件导入 - 图层: {}", zone.layer),
    }).collect()
}

pub fn parse_image_annotation(annotation_json: &str) -> Result<ImageAnnotation, PermitError> {
    let data: Value = serde_json::from_str(annotation_json)
        .map_err(|error| PermitError::new(error.to_string()))?;
    let Some(zones) = data.get("zones").and_then(Value::as_array) else {
        return Err(PermitError::new("无效的图片标注数据格式"));
    };
    let size = data.get("imageSize").cloned().unwrap_or_else(|| json!({}));
    Ok(ImageAnnotation {
        zones: zones.clone(),
        image_url: data
            .get("imageUrl")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        image_size: ImageSize {
            width: size.get("width").and_then(Value::as_i64).unwrap_or(0),
            height: size.get("height").and_then(Value::as_i64).unwrap_or(0),
        },
    })
}

pub fn convert_image_annotation_to_zones(
    annotation: &ImageAnnotation,
    base_zone_id: Option<&str>,
) -> Vec<ZoneDraft> {
    annotation.zones.iter().map(|zone| {
        let zone_type = zone.get("type").and_then(Value::as_str).filter(|value| !value.is_empty()).unwrap_or("其他").to_string();
        let label = zone.get("label").and_then(Value::as_str).unwrap_or("").to_string();
        ZoneDraft {
            zone_name: zone.get("name").and_then(Value::as_str).unwrap_or("").to_string(),
            zone_type: zone_type.clone(),
            parent_zone_id: base_zone_id.map(str::to_string),
            boundary_data: Some(json!({
                "type": "polygon",
                "points": zone.get("points").cloned().unwrap_or_else(|| json!([])),
                "color": zone.get("color").cloned().unwrap_or(Value::Null),
                "label": label,
                "imageUrl": annotation.image_url,
                "imageSize": {"width": annotation.image_size.width, "height": annotation.image_size.height},
            })),
            risk_level: risk_level_by_type(&zone_type),
            description: format!("从图片标注导入 - {label}"),
        }
    }).collect()
}

pub fn create_manual_zone(config: ManualZoneConfig) -> ZoneDraft {
    ZoneDraft {
        zone_name: config.name,
        zone_type: config.zone_type,
        parent_zone_id: config.parent_zone_id.filter(|value| !value.is_empty()),
        boundary_data: config.boundary_data,
        risk_level: config.risk_level,
        description: config
            .description
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| "手动创建的区域".to_string()),
    }
}

pub fn validate_boundary_data(boundary_data: Option<&Value>) -> bool {
    let Some(boundary_data) = boundary_data else {
        return true;
    };
    if boundary_data.is_null() {
        return true;
    }
    let Some(kind) = boundary_data.get("type").and_then(Value::as_str) else {
        return false;
    };
    match kind {
        "polygon" => boundary_data
            .get("points")
            .and_then(Value::as_array)
            .map(|points| points.len() >= 3)
            .unwrap_or(false),
        "rectangle" => {
            number_gt_zero(boundary_data.get("width"))
                && number_gt_zero(boundary_data.get("height"))
        }
        "circle" => number_gt_zero(boundary_data.get("radius")),
        _ => false,
    }
}

pub fn export_factory_map(zones: &[Value], now: i64) -> String {
    let payload = json!({
        "zones": zones,
        "metadata": {
            "source": "manual",
            "importDate": now,
            "version": "1.0.0"
        }
    });
    serde_json::to_string_pretty(&payload).unwrap_or_else(|_| "{}".to_string())
}

pub fn factory_zone_export_value(zone: &FactoryZone) -> Value {
    json!({
        "id": zone.id,
        "zoneName": zone.zone_name,
        "zoneType": zone.zone_type,
        "parentZoneId": zone.parent_zone_id,
        "boundaryData": zone.boundary_data,
        "riskLevel": zone.risk_level,
        "description": zone.description,
        "createdAt": zone.created_at,
        "updatedAt": zone.updated_at,
    })
}

pub fn export_factory_zones(zones: &[FactoryZone], now: i64) -> String {
    let values: Vec<Value> = zones.iter().map(factory_zone_export_value).collect();
    export_factory_map(&values, now)
}

pub fn write_factory_map(path: &Path, zones: &[FactoryZone], now: i64) -> Result<(), PermitError> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).ok();
    }
    fs::write(path, export_factory_zones(zones, now)).map_err(|error| PermitError::new(error.to_string()))
}

pub fn import_factory_map(content: &str) -> Result<Value, PermitError> {
    let data: Value =
        serde_json::from_str(content).map_err(|error| PermitError::new(error.to_string()))?;
    if !data.get("zones").and_then(Value::as_array).is_some() {
        return Err(PermitError::new("无效的工厂地图数据格式"));
    }
    Ok(data)
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum EntityKind {
    Polyline,
    Circle,
}

struct Entity {
    kind: EntityKind,
    points: Vec<Point>,
    layer: String,
}

impl Entity {
    fn polyline() -> Self {
        Self {
            kind: EntityKind::Polyline,
            points: Vec::new(),
            layer: "0".to_string(),
        }
    }

    fn circle() -> Self {
        Self {
            kind: EntityKind::Circle,
            points: Vec::new(),
            layer: "0".to_string(),
        }
    }
}

fn js_parse_float(value: &str) -> f64 {
    let value = value.trim_start();
    if value.is_empty() {
        return f64::NAN;
    }
    let bytes = value.as_bytes();
    let mut index = 0;
    if bytes[0] == b'+' || bytes[0] == b'-' {
        index = 1;
    }
    let mut saw_digit = false;
    let mut saw_dot = false;
    let start_len = bytes.len();
    while index < start_len {
        if bytes[index].is_ascii_digit() {
            saw_digit = true;
            index += 1;
        } else if bytes[index] == b'.' && !saw_dot {
            saw_dot = true;
            index += 1;
        } else {
            break;
        }
    }
    if !saw_digit {
        return f64::NAN;
    }
    value[..index].parse().unwrap_or(f64::NAN)
}

fn js_min(left: f64, right: f64) -> f64 {
    if left.is_nan() || right.is_nan() {
        f64::NAN
    } else {
        left.min(right)
    }
}

fn js_max(left: f64, right: f64) -> f64 {
    if left.is_nan() || right.is_nan() {
        f64::NAN
    } else {
        left.max(right)
    }
}

fn number_gt_zero(value: Option<&Value>) -> bool {
    value
        .and_then(Value::as_f64)
        .map(|number| number > 0.0)
        .unwrap_or(false)
}
