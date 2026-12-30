//! 危险作业许可库。
//!
//! 这里只放作业类型、许可生命周期、人员证书、工厂区域、设备台账和天气影响。
//! 数据打开的是 SQLite：先执行迁移 3 的许可表，再执行生命周期迁移补上执行状态。
//! 不写 `schema_version = 13`，也不包含界面，不恢复已经废弃的 `submitWorkPermit` 审批桥。
//! 状态变更只走 [`MemoryStore::transition`]。

mod clock;
mod equipment;
mod error;
mod factory_map;
mod input;
mod model;
mod personnel_excel;
mod schema;
mod store;
mod timeutil;
mod weather;
mod work_types;
mod xlsx;

pub use clock::{Clock, ManualClock, SystemClock};
pub use equipment::{
    export_equipment_csv, export_equipment_json, export_equipment_xlsx, fetch_equipment,
    map_equipment_status, read_equipment_file, write_equipment_file, sync_equipment,
    sync_external_system, EquipmentHttp, ExternalEquipment, ExternalSystemConfig,
    ExternalSystemKind, SyncResult,
};
pub use error::PermitError;
pub use factory_map::{
    convert_cad_to_zones, convert_image_annotation_to_zones, create_manual_zone,
    export_factory_map, export_factory_zones, factory_zone_export_value, guess_zone_type,
    import_factory_map, parse_cad_file, parse_cad_json, parse_dxf, parse_image_annotation,
    risk_level_by_type, validate_boundary_data, write_factory_map, Bounds, CadParseResult, CadZone,
    ImageAnnotation, ManualZoneConfig, Point, ZoneDraft,
};
pub use input::{parse_create_permit, parse_lifecycle, parse_update_permit};
pub use model::*;
pub use personnel_excel::{
    generate_personnel_excel, import_personnel_excel, parse_personnel_workbook,
    personnel_workbook_bytes, CompanySession, PERSONNEL_HEADERS, PERSONNEL_SHEET,
};
pub use store::{assess_qualifications, MemoryStore};
pub use timeutil::is_permit_time;
pub use weather::{
    assess_weather_impact, get_weather_analysis, get_weather_forecast, HttpResponse, ImpactLevel,
    WeatherAlert, WeatherAnalysisResult, WeatherData, WeatherHttp, WorkImpact,
};
pub use work_types::{standard_work_type, StandardWorkType, STANDARD_WORK_TYPES};
pub use xlsx::{
    read_xlsx_book, write_xlsx, XlsxBook, XlsxCell, XlsxOut, XlsxSheet, XlsxWriteSheet,
};
