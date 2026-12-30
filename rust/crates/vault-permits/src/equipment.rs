use std::fs;
use std::path::Path;

use serde_json::Value;

use crate::error::PermitError;
use crate::model::{EquipmentAsset, EquipmentStatus, EquipmentUpdate, NewEquipment};
use crate::store::MemoryStore;
use crate::timeutil::parse_js_date_string;
use crate::weather::HttpResponse;
use crate::xlsx::{read_xlsx_sheets, write_xlsx, XlsxCell, XlsxOut, XlsxWriteSheet};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExternalSystemKind {
    Api,
    Database,
    File,
}

#[derive(Debug, Clone)]
pub struct ExternalSystemConfig {
    pub kind: ExternalSystemKind,
    pub endpoint: Option<String>,
    pub api_key: Option<String>,
    pub connection_string: Option<String>,
    pub file_path: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ExternalEquipment {
    pub external_id: String,
    pub name: String,
    pub code: String,
    pub equipment_type: String,
    pub status: String,
    pub location: String,
    pub last_maintenance: i64,
    pub next_maintenance: i64,
    pub metadata: Value,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SyncResult {
    pub success: bool,
    pub imported: u32,
    pub updated: u32,
    pub failed: u32,
    pub errors: Vec<String>,
    pub timestamp: i64,
}

pub trait EquipmentHttp {
    fn get_json(&self, url: &str, bearer: Option<&str>) -> Result<HttpResponse, PermitError>;
}

const STATUS_PAIRS: &[(&str, EquipmentStatus)] = &[
    ("normal", EquipmentStatus::Normal),
    ("running", EquipmentStatus::Normal),
    ("active", EquipmentStatus::Normal),
    ("maintenance", EquipmentStatus::Maintenance),
    ("repair", EquipmentStatus::Maintenance),
    ("under_repair", EquipmentStatus::Maintenance),
    ("out_of_service", EquipmentStatus::OutOfService),
    ("decommissioned", EquipmentStatus::OutOfService),
    ("inactive", EquipmentStatus::OutOfService),
    ("停用", EquipmentStatus::OutOfService),
    ("维修中", EquipmentStatus::Maintenance),
    ("正常", EquipmentStatus::Normal),
    ("运行中", EquipmentStatus::Normal),
];

pub fn map_equipment_status(external_status: &str) -> EquipmentStatus {
    let normalized = external_status.to_lowercase().trim().to_string();
    STATUS_PAIRS
        .iter()
        .find(|(key, _)| *key == normalized)
        .map(|(_, status)| *status)
        .unwrap_or(EquipmentStatus::Normal)
}

pub fn fetch_equipment(
    config: &ExternalSystemConfig,
    http: Option<&dyn EquipmentHttp>,
) -> Result<Vec<ExternalEquipment>, PermitError> {
    match config.kind {
        ExternalSystemKind::Api => fetch_from_api(
            config,
            http.ok_or_else(|| PermitError::new("未配置 API 端点"))?,
        ),
        ExternalSystemKind::Database => fetch_from_database(config),
        ExternalSystemKind::File => fetch_from_file(config),
    }
}

fn fetch_from_api(
    config: &ExternalSystemConfig,
    http: &dyn EquipmentHttp,
) -> Result<Vec<ExternalEquipment>, PermitError> {
    let Some(endpoint) = config.endpoint.as_deref().filter(|value| !value.is_empty()) else {
        return Err(PermitError::new("未配置 API 端点"));
    };
    let response = http.get_json(endpoint, config.api_key.as_deref())?;
    if response.status < 200 || response.status >= 300 {
        return Err(PermitError::new(format!(
            "API 请求失败: {} {}",
            response.status, response.status_text
        )));
    }
    let data: Value = serde_json::from_str(&response.body)
        .map_err(|error| PermitError::new(error.to_string()))?;
    Ok(equipment_list(&data)
        .into_iter()
        .map(external_from_api_item)
        .collect())
}

fn fetch_from_database(
    config: &ExternalSystemConfig,
) -> Result<Vec<ExternalEquipment>, PermitError> {
    if config
        .connection_string
        .as_deref()
        .map(str::trim)
        .unwrap_or("")
        .is_empty()
    {
        return Err(PermitError::new("未配置数据库连接字符串"));
    }
    Ok(Vec::new())
}

pub fn fetch_from_file(
    config: &ExternalSystemConfig,
) -> Result<Vec<ExternalEquipment>, PermitError> {
    let Some(file_path) = config
        .file_path
        .as_deref()
        .filter(|value| !value.is_empty())
    else {
        return Err(PermitError::new("未配置文件路径"));
    };
    read_equipment_file(Path::new(file_path))
}

pub fn read_equipment_file(path: &Path) -> Result<Vec<ExternalEquipment>, PermitError> {
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_lowercase();
    let dotted = format!(".{extension}");
    match extension.as_str() {
        "json" => read_json_file(path),
        "csv" => read_csv_file(path),
        "xlsx" | "xls" => read_excel_file(path),
        _ => Err(PermitError::new(format!("不支持的文件格式: {dotted}"))),
    }
}

fn read_json_file(path: &Path) -> Result<Vec<ExternalEquipment>, PermitError> {
    let text = fs::read_to_string(path).map_err(|error| PermitError::new(error.to_string()))?;
    let data: Value =
        serde_json::from_str(&text).map_err(|error| PermitError::new(error.to_string()))?;
    Ok(equipment_list(&data)
        .into_iter()
        .map(|item| ExternalEquipment {
            external_id: first_string(&item, &["id", "externalId"]),
            name: string_field(&item, "name"),
            code: string_field(&item, "code"),
            equipment_type: string_field(&item, "type"),
            status: string_field(&item, "status").if_empty("normal"),
            location: string_field(&item, "location"),
            last_maintenance: parse_date_value(item.get("lastMaintenance")),
            next_maintenance: parse_date_value(item.get("nextMaintenance")),
            metadata: item,
        })
        .collect())
}

fn read_csv_file(path: &Path) -> Result<Vec<ExternalEquipment>, PermitError> {
    let content = fs::read_to_string(path).map_err(|error| PermitError::new(error.to_string()))?;
    let lines: Vec<&str> = content
        .split('\n')
        .filter(|line| !line.trim().is_empty())
        .collect();
    if lines.len() < 2 {
        return Ok(Vec::new());
    }
    let headers: Vec<String> = lines[0]
        .split(',')
        .map(|header| header.trim().replace('"', ""))
        .collect();
    let mut result = Vec::new();
    for (offset, line) in lines.iter().enumerate().skip(1) {
        let values = parse_csv_line(line);
        let mut item = serde_json::Map::new();
        for (index, header) in headers.iter().enumerate() {
            item.insert(
                header.clone(),
                Value::String(values.get(index).cloned().unwrap_or_default()),
            );
        }
        let item = Value::Object(item);
        let index = offset;
        result.push(ExternalEquipment {
            external_id: first_non_empty(&item, &["id", "externalId"])
                .unwrap_or_else(|| format!("row-{index}")),
            name: first_non_empty(&item, &["name", "equipment_name", "设备名称"]).unwrap_or_default(),
            code: first_non_empty(&item, &["code", "equipment_code", "设备编号"]).unwrap_or_default(),
            equipment_type: first_non_empty(&item, &["type", "equipment_type", "设备类型"]).unwrap_or_default(),
            status: first_non_empty(&item, &["status", "状态"]).unwrap_or_else(|| "normal".to_string()),
            location: first_non_empty(&item, &["location", "区域"]).unwrap_or_default(),
            last_maintenance: parse_date_value(
                item.get("lastMaintenance")
                    .or_else(|| item.get("last_maintenance"))
                    .or_else(|| item.get("上次维护")),
            ),
            next_maintenance: parse_date_value(
                item.get("nextMaintenance")
                    .or_else(|| item.get("next_maintenance"))
                    .or_else(|| item.get("下次维护")),
            ),
            metadata: item,
        });
    }
    Ok(result)
}

fn read_excel_file(path: &Path) -> Result<Vec<ExternalEquipment>, PermitError> {
    let bytes = fs::read(path).map_err(|error| PermitError::new(error.to_string()))?;
    let sheets = read_xlsx_sheets(&bytes)?;
    let Some(sheet) = sheets.first() else {
        return Ok(Vec::new());
    };
    let mut headers = Vec::new();
    if let Some(header_row) = sheet.rows.get(&1) {
        let max_col = header_row.keys().copied().max().unwrap_or(0);
        for column in 1..=max_col {
            headers.push(header_row.get(&column).map(cell_string).unwrap_or_default());
        }
    }
    let mut result = Vec::new();
    let row_numbers: Vec<u32> = sheet.rows.keys().copied().filter(|row| *row > 1).collect();
    for row_number in row_numbers {
        let row = &sheet.rows[&row_number];
        let mut item = serde_json::Map::new();
        for (index, header) in headers.iter().enumerate() {
            if header.is_empty() {
                continue;
            }
            let value = row
                .get(&(index as u32 + 1))
                .map(cell_string)
                .unwrap_or_default();
            item.insert(header.clone(), Value::String(value));
        }
        let item = Value::Object(item);
        result.push(ExternalEquipment {
            external_id: first_non_empty(&item, &["id", "externalId"])
                .unwrap_or_else(|| format!("row-{row_number}")),
            name: first_non_empty(&item, &["name", "equipment_name", "设备名称"]).unwrap_or_default(),
            code: first_non_empty(&item, &["code", "equipment_code", "设备编号"]).unwrap_or_default(),
            equipment_type: first_non_empty(&item, &["type", "equipment_type", "设备类型"]).unwrap_or_default(),
            status: first_non_empty(&item, &["status", "状态"]).unwrap_or_else(|| "normal".to_string()),
            location: first_non_empty(&item, &["location", "区域"]).unwrap_or_default(),
            last_maintenance: parse_date_value(
                item.get("lastMaintenance")
                    .or_else(|| item.get("last_maintenance"))
                    .or_else(|| item.get("上次维护")),
            ),
            next_maintenance: parse_date_value(
                item.get("nextMaintenance")
                    .or_else(|| item.get("next_maintenance"))
                    .or_else(|| item.get("下次维护")),
            ),
            metadata: item,
        });
    }
    Ok(result)
}

pub fn sync_equipment(store: &mut MemoryStore, items: &[ExternalEquipment]) -> SyncResult {
    let mut result = SyncResult {
        success: true,
        imported: 0,
        updated: 0,
        failed: 0,
        errors: Vec::new(),
        timestamp: store.now_millis(),
    };
    let existing = store.equipment();
    for item in items {
        let found = existing.iter().find(|asset| {
            asset.equipment_code.as_deref() == Some(item.code.as_str()) && !item.code.is_empty()
        });
        let outcome = if let Some(asset) = found {
            store
                .update_equipment(
                    &asset.id,
                    EquipmentUpdate {
                        equipment_name: Some(item.name.clone()),
                        equipment_type: Some(item.equipment_type.clone()),
                        status: Some(map_equipment_status(&item.status)),
                        description: Some(format!("从外部系统同步 - {}", item.metadata)),
                        ..EquipmentUpdate::default()
                    },
                )
                .map(|_| false)
        } else {
            store.create_equipment(NewEquipment {
                equipment_name: item.name.clone(),
                equipment_code: Some(item.code.clone()),
                equipment_type: Some(item.equipment_type.clone()),
                location_zone_id: None,
                status: Some(map_equipment_status(&item.status)),
                last_maintenance_date: Some(item.last_maintenance),
                next_maintenance_date: Some(item.next_maintenance),
                description: Some(format!("从外部系统同步 - {}", item.metadata)),
            });
            Ok(true)
        };
        match outcome {
            Ok(true) => result.imported += 1,
            Ok(false) => result.updated += 1,
            Err(error) => {
                result.failed += 1;
                result
                    .errors
                    .push(format!("设备 {}: {}", item.name, error.message));
            }
        }
    }
    result.success = result.failed == 0;
    result
}

fn current_sync_time(store: &MemoryStore) -> i64 {
    store
        .equipment()
        .iter()
        .map(|item| item.updated_at)
        .max()
        .unwrap_or(0)
}

pub fn sync_external_system(
    store: &mut MemoryStore,
    config: &ExternalSystemConfig,
    http: Option<&dyn EquipmentHttp>,
) -> SyncResult {
    let timestamp = current_sync_time(store);
    match fetch_equipment(config, http) {
        Ok(items) => sync_equipment(store, &items),
        Err(error) => SyncResult {
            success: false,
            imported: 0,
            updated: 0,
            failed: 0,
            errors: vec![format!("同步失败: {}", error.message)],
            timestamp,
        },
    }
}

fn equipment_list(data: &Value) -> Vec<Value> {
    if let Some(items) = data.as_array() {
        return items.clone();
    }
    data.get("equipment")
        .and_then(Value::as_array)
        .or_else(|| data.get("data").and_then(Value::as_array))
        .cloned()
        .unwrap_or_default()
}

fn external_from_api_item(item: Value) -> ExternalEquipment {
    ExternalEquipment {
        external_id: first_string(&item, &["id", "externalId", "equipment_id"]),
        name: first_non_empty(&item, &["name", "equipment_name"]).unwrap_or_default(),
        code: first_non_empty(&item, &["code", "equipment_code"]).unwrap_or_default(),
        equipment_type: first_non_empty(&item, &["type", "equipment_type"]).unwrap_or_default(),
        status: first_non_empty(&item, &["status"]).unwrap_or_else(|| "normal".to_string()),
        location: first_non_empty(&item, &["location", "location_name"]).unwrap_or_default(),
        last_maintenance: parse_date_value(
            item.get("last_maintenance")
                .or_else(|| item.get("lastMaintenanceDate")),
        ),
        next_maintenance: parse_date_value(
            item.get("next_maintenance")
                .or_else(|| item.get("nextMaintenanceDate")),
        ),
        metadata: item,
    }
}

fn first_string(item: &Value, keys: &[&str]) -> String {
    first_non_empty(item, keys).unwrap_or_default()
}

fn first_non_empty(item: &Value, keys: &[&str]) -> Option<String> {
    keys.iter().find_map(|key| {
        let text = string_field(item, key);
        if text.is_empty() {
            None
        } else {
            Some(text)
        }
    })
}

fn string_field(item: &Value, key: &str) -> String {
    match item.get(key) {
        Some(Value::String(value)) => value.trim().to_string(),
        Some(Value::Number(value)) => value.to_string(),
        Some(Value::Bool(value)) => value.to_string(),
        _ => String::new(),
    }
}

fn parse_date_value(value: Option<&Value>) -> i64 {
    match value {
        Some(Value::Number(number)) => number
            .as_i64()
            .or_else(|| number.as_f64().map(|value| value as i64))
            .unwrap_or(0),
        Some(Value::String(text)) => parse_js_date_string(text),
        _ => 0,
    }
}

fn cell_string(cell: &XlsxCell) -> String {
    match cell {
        XlsxCell::Text(value) => value.trim().to_string(),
        XlsxCell::Number(value) | XlsxCell::DateSerial(value) => {
            if value.fract() == 0.0 {
                format!("{}", *value as i64)
            } else {
                value.to_string()
            }
        }
        XlsxCell::Blank | XlsxCell::Formula | XlsxCell::RichText => String::new(),
    }
}

fn parse_csv_line(line: &str) -> Vec<String> {
    let mut result = Vec::new();
    let mut current = String::new();
    let mut in_quotes = false;
    for ch in line.chars() {
        if ch == '"' {
            in_quotes = !in_quotes;
        } else if ch == ',' && !in_quotes {
            result.push(current.trim().to_string());
            current.clear();
        } else {
            current.push(ch);
        }
    }
    result.push(current.trim().to_string());
    result
}

trait IfEmpty {
    fn if_empty(self, fallback: &str) -> String;
}

impl IfEmpty for String {
    fn if_empty(self, fallback: &str) -> String {
        if self.is_empty() {
            fallback.to_string()
        } else {
            self
        }
    }
}

pub fn export_equipment_csv(equipment: &[EquipmentAsset]) -> String {
    let headers = [
        "ID",
        "设备名称",
        "设备编号",
        "设备类型",
        "状态",
        "区域",
        "上次维护",
        "下次维护",
        "描述",
        "创建时间",
        "更新时间",
    ];
    let mut rows = vec![headers.join(",")];
    for item in equipment {
        let values = [
            item.id.clone(),
            item.equipment_name.clone(),
            item.equipment_code.clone().unwrap_or_default(),
            item.equipment_type.clone().unwrap_or_default(),
            item.status.as_str().to_string(),
            item.location_zone_id.clone().unwrap_or_default(),
            item.last_maintenance_date
                .map(|value| crate::timeutil::iso_utc(value))
                .unwrap_or_default(),
            item.next_maintenance_date
                .map(|value| crate::timeutil::iso_utc(value))
                .unwrap_or_default(),
            item.description.clone().unwrap_or_default(),
            crate::timeutil::iso_utc(item.created_at),
            crate::timeutil::iso_utc(item.updated_at),
        ];
        rows.push(
            values
                .into_iter()
                .map(|value| format!("\"{}\"", value.replace('"', "\"\"")))
                .collect::<Vec<_>>()
                .join(","),
        );
    }
    rows.join("\n")
}

fn equipment_headers() -> [&'static str; 11] {
    [
        "ID",
        "设备名称",
        "设备编号",
        "设备类型",
        "状态",
        "区域",
        "上次维护",
        "下次维护",
        "描述",
        "创建时间",
        "更新时间",
    ]
}

fn equipment_row(item: &EquipmentAsset) -> [String; 11] {
    [
        item.id.clone(),
        item.equipment_name.clone(),
        item.equipment_code.clone().unwrap_or_default(),
        item.equipment_type.clone().unwrap_or_default(),
        item.status.as_str().to_string(),
        item.location_zone_id.clone().unwrap_or_default(),
        item.last_maintenance_date
            .map(crate::timeutil::iso_utc)
            .unwrap_or_default(),
        item.next_maintenance_date
            .map(crate::timeutil::iso_utc)
            .unwrap_or_default(),
        item.description.clone().unwrap_or_default(),
        crate::timeutil::iso_utc(item.created_at),
        crate::timeutil::iso_utc(item.updated_at),
    ]
}

pub fn export_equipment_json(equipment: &[EquipmentAsset]) -> String {
    let rows: Vec<Value> = equipment
        .iter()
        .map(|item| {
            serde_json::json!({
                "id": item.id,
                "name": item.equipment_name,
                "code": item.equipment_code.clone().unwrap_or_default(),
                "type": item.equipment_type.clone().unwrap_or_default(),
                "status": item.status.as_str(),
                "location": item.location_zone_id.clone().unwrap_or_default(),
                "lastMaintenance": item.last_maintenance_date,
                "nextMaintenance": item.next_maintenance_date,
                "description": item.description.clone().unwrap_or_default(),
                "createdAt": item.created_at,
                "updatedAt": item.updated_at,
                "equipmentName": item.equipment_name,
                "equipmentCode": item.equipment_code,
                "equipmentType": item.equipment_type,
                "locationZoneId": item.location_zone_id,
            })
        })
        .collect();
    serde_json::to_string_pretty(&serde_json::json!({ "equipment": rows })).unwrap_or_else(|_| "[]".into())
}

pub fn export_equipment_xlsx(equipment: &[EquipmentAsset]) -> Result<Vec<u8>, PermitError> {
    let mut rows = vec![equipment_headers()
        .into_iter()
        .map(|header| XlsxOut::Text(header.to_string()))
        .collect::<Vec<_>>()];
    for item in equipment {
        rows.push(
            equipment_row(item)
                .into_iter()
                .map(XlsxOut::Text)
                .collect(),
        );
    }
    write_xlsx(&[XlsxWriteSheet {
        name: "设备台账".into(),
        rows,
    }])
}

pub fn write_equipment_file(path: &Path, equipment: &[EquipmentAsset]) -> Result<(), PermitError> {
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_lowercase();
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).ok();
    }
    match extension.as_str() {
        "json" => fs::write(path, export_equipment_json(equipment))
            .map_err(|error| PermitError::new(error.to_string())),
        "csv" | "" => fs::write(path, export_equipment_csv(equipment))
            .map_err(|error| PermitError::new(error.to_string())),
        "xlsx" | "xls" => {
            let bytes = export_equipment_xlsx(equipment)?;
            fs::write(path, bytes).map_err(|error| PermitError::new(error.to_string()))
        }
        other => Err(PermitError::new(format!("不支持的文件格式: .{other}"))),
    }
}
