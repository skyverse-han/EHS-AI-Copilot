//! 危险作业许可的应用状态。生命周期只走 `MemoryStore::transition`，不恢复旧审批桥。
//! 打开的是企业目录里的 SQLite 文件；建表由许可库先写原来的许可表，再在旧状态检查上补执行状态。

use std::path::{Path, PathBuf};
use std::process::Command;

use chrono::{Local, NaiveDate, TimeZone};
use vault_permits::{
    convert_cad_to_zones, generate_personnel_excel, get_weather_analysis, import_personnel_excel,
    export_equipment_csv, parse_cad_file, read_equipment_file, sync_equipment,
    sync_external_system, CertificateInput, CompanySession, EquipmentAsset, EquipmentHttp,
    ExternalSystemConfig, ExternalSystemKind, FactoryZone, HttpResponse, LifecycleInput,
    MemoryStore, NewWorkPermit, PermitError, PermitListFilter, PersonnelInput, PersonnelRole,
    WeatherAnalysisResult, WeatherHttp, WorkPermit, WorkPermitAction, WorkPermitStatus, WorkType,
    WorkTypeCategory, PERSONNEL_HEADERS, STANDARD_WORK_TYPES,
};
use vault_session::AppError;

use crate::model::{ShellModel, WorkspaceModule};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum PermitPane {
    Permits,
    Personnel,
    Zones,
    Equipment,
    Weather,
}

pub(crate) struct PermitDesk {
    store: Option<MemoryStore>,
    loaded_for: Option<String>,
    loaded_path: Option<PathBuf>,
    pub pane: PermitPane,
    pub work_types: Vec<WorkType>,
    pub permits: Vec<WorkPermit>,
    pub selected_id: String,
    pub current: Option<WorkPermit>,
    pub work_type_id: String,
    pub work_location: String,
    pub work_start: String,
    pub work_end: String,
    pub work_content: String,
    pub applicant_name: String,
    pub actor: String,
    pub note: String,
    pub person_name: String,
    pub person_employee_id: String,
    pub person_phone: String,
    pub person_role: String,
    pub selected_person: String,
    pub cert_type: String,
    pub cert_number: String,
    pub cert_issue: String,
    pub cert_expiry: String,
    pub cert_authority: String,
    pub excel_path: String,
    pub excel_headers: Vec<String>,
    pub zone_path: String,
    pub zone_name: String,
    pub zones: Vec<FactoryZone>,
    pub equipment_path: String,
    pub equipment_export_path: String,
    pub custom_type_name: String,
    pub sync_kind: String,
    pub sync_endpoint: String,
    pub sync_api_key: String,
    pub sync_file_path: String,
    pub sync_connection: String,
    pub equipment: Vec<EquipmentAsset>,
    pub weather_location: String,
    pub weather_key: String,
    pub weather_line: String,
    pub weather_http: Option<Box<dyn WeatherHttp>>,
    pub error: Option<String>,
    pub notice: Option<String>,
    pub painted: Vec<String>,
}

impl Default for PermitDesk {
    fn default() -> Self {
        Self {
            store: None,
            loaded_for: None,
            loaded_path: None,
            pane: PermitPane::Permits,
            work_types: Vec::new(),
            permits: Vec::new(),
            selected_id: String::new(),
            current: None,
            work_type_id: "wt-hot-work".into(),
            work_location: String::new(),
            work_start: String::new(),
            work_end: String::new(),
            work_content: String::new(),
            applicant_name: String::new(),
            actor: String::new(),
            note: String::new(),
            person_name: String::new(),
            person_employee_id: String::new(),
            person_phone: String::new(),
            person_role: "作业人员".into(),
            selected_person: String::new(),
            cert_type: String::new(),
            cert_number: String::new(),
            cert_issue: String::new(),
            cert_expiry: String::new(),
            cert_authority: String::new(),
            excel_path: String::new(),
            excel_headers: PERSONNEL_HEADERS
                .iter()
                .map(|header| (*header).to_string())
                .collect(),
            zone_path: String::new(),
            zone_name: String::new(),
            zones: Vec::new(),
            equipment_path: String::new(),
            equipment_export_path: String::new(),
            custom_type_name: String::new(),
            sync_kind: "file".into(),
            sync_endpoint: String::new(),
            sync_api_key: String::new(),
            sync_file_path: String::new(),
            sync_connection: String::new(),
            equipment: Vec::new(),
            weather_location: String::new(),
            weather_key: String::new(),
            weather_line: String::new(),
            weather_http: None,
            error: None,
            notice: None,
            painted: Vec::new(),
        }
    }
}

struct CurlEquipmentHttp;

impl EquipmentHttp for CurlEquipmentHttp {
    fn get_json(&self, url: &str, bearer: Option<&str>) -> Result<HttpResponse, PermitError> {
        let mut command = Command::new("curl");
        command.args(["-sS", "-L", "--max-time", "20", "-w", "\n%{http_code}"]);
        if let Some(token) = bearer.filter(|value| !value.is_empty()) {
            command.args(["-H", &format!("Authorization: Bearer {token}")]);
        }
        let output = command
            .arg(url)
            .output()
            .map_err(|error| PermitError::new(format!("设备同步请求失败: {error}")))?;
        let text = String::from_utf8_lossy(&output.stdout);
        let (body, status_text) = text.rsplit_once('\n').unwrap_or((text.as_ref(), "0"));
        let status = status_text.trim().parse::<u16>().unwrap_or(0);
        Ok(HttpResponse {
            status,
            status_text: status_text.trim().to_string(),
            body: body.to_string(),
        })
    }
}

struct CurlHttp;

impl WeatherHttp for CurlHttp {
    fn get(&self, url: &str) -> Result<HttpResponse, PermitError> {
        let output = Command::new("curl")
            .args(["-sS", "-L", "--max-time", "20", "-w", "\n%{http_code}", url])
            .output()
            .map_err(|error| PermitError::new(format!("天气请求失败: {error}")))?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(PermitError::new(format!("天气请求失败: {stderr}")));
        }
        let text = String::from_utf8_lossy(&output.stdout);
        let (body, status_text) = text.rsplit_once('\n').unwrap_or((text.as_ref(), "0"));
        let status = status_text.trim().parse::<u16>().unwrap_or(0);
        Ok(HttpResponse {
            status,
            status_text: status_text.trim().to_string(),
            body: body.to_string(),
        })
    }
}

impl ShellModel {
    pub fn open_permit_module(&mut self) {
        self.module = WorkspaceModule::Permit;
        self.error = None;
        self.permits.error = None;
    }

    pub fn permit_open(&self) -> bool {
        self.module == WorkspaceModule::Permit
    }

    pub fn ensure_permit_loaded(&mut self) {
        let id = self.active_company().map(|company| company.id);
        let path = self.runtime.db_data_path();
        if self.permits.store.is_some()
            && self.permits.loaded_for == id
            && self.permits.loaded_path == path
        {
            return;
        }
        if let Err(error) = self.reload_permits() {
            self.permits.error = Some(error.message);
        }
    }

    pub(crate) fn set_permit_pane(&mut self, pane: PermitPane) {
        self.permits.pane = pane;
    }

    pub fn permit_error(&self) -> Option<&str> {
        self.permits.error.as_deref()
    }

    pub fn permit_notice(&self) -> Option<&str> {
        self.permits.notice.as_deref()
    }

    pub fn painted_permit_lines(&self) -> &[String] {
        &self.permits.painted
    }

    pub fn permit_schema_version(&mut self) -> Result<String, AppError> {
        self.reload_permits()?;
        self.schema_version()
            .ok_or_else(|| AppError::message("读不到 schema_version"))
    }

    pub fn permit_work_type_names(&self) -> Vec<String> {
        self.permits
            .work_types
            .iter()
            .map(|item| item.name.clone())
            .collect()
    }

    pub fn personnel_excel_headers(&self) -> &[String] {
        &self.permits.excel_headers
    }

    pub fn create_permit_from_form(&mut self) -> Result<String, AppError> {
        self.reload_permits()?;
        let company_id = self.company_id_for_permit()?;
        let start = parse_plan_time(&self.permits.work_start)?;
        let end = parse_plan_time(&self.permits.work_end)?;
        let draft = NewWorkPermit {
            work_type_id: self.permits.work_type_id.clone(),
            work_location: self.permits.work_location.clone(),
            work_start_time: start,
            work_end_time: end,
            work_content: self.permits.work_content.clone(),
            work_area_description: None,
            applicant_name: self.permits.applicant_name.clone(),
            applicant_department: None,
            applicant_phone: None,
            company_id,
        };
        let created = {
            let store = self.permit_store_mut()?;
            store.create_work_permit(draft).map_err(lift)?
        };
        self.permits.selected_id = created.id.clone();
        self.refresh_permit_lists()?;
        self.ok_permit("已创建作业申请");
        Ok(created.id)
    }

    pub fn select_permit(&mut self, id: &str) -> Result<(), AppError> {
        self.permits.selected_id = id.to_string();
        self.refresh_permit_lists()
    }

    pub fn add_permit_person(&mut self) -> Result<String, AppError> {
        self.reload_permits()?;
        let company_id = self.company_id_for_permit()?;
        let permit_id = self.require_permit_id()?;
        let role = PersonnelRole::parse(self.permits.person_role.trim())
            .ok_or_else(|| self.note_permit(AppError::message("请选择负责人、监护人或作业人员")))?;
        let input = PersonnelInput {
            name: self.permits.person_name.clone(),
            employee_id: empty_to_none(&self.permits.person_employee_id),
            phone: empty_to_none(&self.permits.person_phone),
            role,
        };
        let person = {
            let store = self.permit_store_mut()?;
            store
                .add_personnel(&permit_id, &company_id, input)
                .map_err(lift)?
        };
        self.permits.selected_person = person.id.clone();
        self.refresh_permit_lists()?;
        self.ok_permit("已添加作业人员");
        Ok(person.id)
    }

    pub fn add_permit_certificate(&mut self) -> Result<(), AppError> {
        self.reload_permits()?;
        let company_id = self.company_id_for_permit()?;
        let person_id = if self.permits.selected_person.is_empty() {
            return Err(self.note_permit(AppError::message("请先选择作业人员")));
        } else {
            self.permits.selected_person.clone()
        };
        let issue = parse_optional_time(&self.permits.cert_issue)?;
        let expiry = parse_optional_time(&self.permits.cert_expiry)?;
        let input = CertificateInput {
            certificate_type: self.permits.cert_type.clone(),
            certificate_number: empty_to_none(&self.permits.cert_number),
            issue_date: issue,
            expiry_date: expiry,
            issuing_authority: empty_to_none(&self.permits.cert_authority),
        };
        {
            let store = self.permit_store_mut()?;
            store
                .add_certificate(&person_id, &company_id, input)
                .map_err(lift)?;
        }
        self.refresh_permit_lists()?;
        self.ok_permit("已添加资质证书");
        Ok(())
    }

    pub fn transition_permit(&mut self, action: WorkPermitAction) -> Result<WorkPermitStatus, AppError> {
        self.reload_permits()?;
        let company_id = self.company_id_for_permit()?;
        let permit = self
            .permits
            .current
            .clone()
            .ok_or_else(|| self.note_permit(AppError::message("请先选择作业申请")))?;
        let input = LifecycleInput {
            id: permit.id,
            expected_revision: permit.revision,
            action,
            actor: self.permits.actor.clone(),
            note: self.permits.note.clone(),
        };
        let updated = {
            let store = self.permit_store_mut()?;
            store.transition(&company_id, input).map_err(lift)?
        };
        self.refresh_permit_lists()?;
        self.ok_permit(format!("已{}", action_label(action)));
        Ok(updated.status)
    }

    pub fn export_personnel_excel(&mut self, path: &Path) -> Result<Vec<String>, AppError> {
        self.reload_permits()?;
        let company_id = self.company_id_for_permit()?;
        let permit_id = self.require_permit_id()?;
        let session = CompanySession {
            company_id: company_id.clone(),
            revision: self.runtime.session().revision,
        };
        let bytes = {
            let store = self.permit_store()?;
            generate_personnel_excel(store, &company_id, &permit_id, &session).map_err(lift)?
        };
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).ok();
        }
        std::fs::write(path, bytes)
            .map_err(|error| self.note_permit(AppError::message(error.to_string())))?;
        self.permits.excel_path = path.to_string_lossy().into_owned();
        self.ok_permit("已导出人员 Excel");
        Ok(self.permits.excel_headers.clone())
    }

    pub fn import_personnel_excel_file(&mut self, path: &Path) -> Result<(), AppError> {
        self.reload_permits()?;
        let company_id = self.company_id_for_permit()?;
        let permit_id = self.require_permit_id()?;
        let revision = self.runtime.session().revision;
        {
            let store = self.permit_store_mut()?;
            import_personnel_excel(
                store,
                &company_id,
                &permit_id,
                path,
                || CompanySession {
                    company_id: company_id.clone(),
                    revision,
                },
                || Ok(()),
            )
            .map_err(lift)?;
        }
        self.refresh_permit_lists()?;
        self.ok_permit("已导入人员 Excel");
        Ok(())
    }

    pub fn import_factory_file(&mut self, path: &Path) -> Result<usize, AppError> {
        self.reload_permits()?;
        let parsed = parse_cad_file(path).map_err(lift)?;
        let drafts = convert_cad_to_zones(&parsed, None);
        let now = {
            let store = self.permit_store()?;
            store.now_millis()
        };
        let count = drafts.len();
        {
            let store = self.permit_store_mut()?;
            for draft in drafts {
                store.create_zone(FactoryZone {
                    id: uuid::Uuid::new_v4().to_string(),
                    zone_name: draft.zone_name,
                    zone_type: Some(draft.zone_type),
                    parent_zone_id: draft.parent_zone_id,
                    boundary_data: draft.boundary_data,
                    risk_level: draft.risk_level,
                    description: Some(draft.description),
                    created_at: now,
                    updated_at: now,
                });
            }
        }
        self.permits.zone_path = path.to_string_lossy().into_owned();
        self.refresh_permit_lists()?;
        self.ok_permit(format!("已导入 {count} 个工厂区域"));
        Ok(count)
    }

    pub fn save_manual_zone(&mut self) -> Result<(), AppError> {
        self.reload_permits()?;
        let name = self.permits.zone_name.trim().to_string();
        if name.is_empty() {
            return Err(self.note_permit(AppError::message("请填写区域名称")));
        }
        let now = self.permit_store()?.now_millis();
        {
            let store = self.permit_store_mut()?;
            store.create_zone(FactoryZone {
                id: uuid::Uuid::new_v4().to_string(),
                zone_name: name,
                zone_type: Some("自定义".into()),
                parent_zone_id: None,
                boundary_data: None,
                risk_level: 1,
                description: None,
                created_at: now,
                updated_at: now,
            });
        }
        self.refresh_permit_lists()?;
        self.ok_permit("已保存工厂区域");
        Ok(())
    }

    pub fn create_custom_work_type(&mut self) -> Result<String, AppError> {
        self.reload_permits()?;
        let name = self.permits.custom_type_name.trim().to_string();
        if name.is_empty() {
            return Err(self.note_permit(AppError::message("请填写自定义作业类型名称")));
        }
        let created = {
            let store = self.permit_store_mut()?;
            store
                .create_work_type(name, WorkTypeCategory::Custom, None, Some(2))
                .map_err(lift)?
        };
        self.permits.custom_type_name.clear();
        self.permits.work_type_id = created.id.clone();
        self.refresh_permit_lists()?;
        self.ok_permit("已新增自定义作业类型");
        Ok(created.id)
    }

    pub fn export_equipment_file(&mut self, path: &Path) -> Result<(), AppError> {
        self.reload_permits()?;
        let csv = export_equipment_csv(&self.permits.equipment);
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).ok();
        }
        std::fs::write(path, csv).map_err(|_| self.note_permit(AppError::message("无法写入设备文件")))?;
        self.permits.equipment_export_path = path.to_string_lossy().into_owned();
        self.ok_permit(format!("已导出设备：{}", path.display()));
        Ok(())
    }

    pub fn sync_equipment_from_config(&mut self) -> Result<u32, AppError> {
        self.reload_permits()?;
        let kind = match self.permits.sync_kind.as_str() {
            "api" => ExternalSystemKind::Api,
            "database" => ExternalSystemKind::Database,
            _ => ExternalSystemKind::File,
        };
        let config = ExternalSystemConfig {
            kind,
            endpoint: empty_to_none(&self.permits.sync_endpoint),
            api_key: empty_to_none(&self.permits.sync_api_key),
            connection_string: empty_to_none(&self.permits.sync_connection),
            file_path: empty_to_none(&self.permits.sync_file_path),
        };
        let http = CurlEquipmentHttp;
        let result = {
            let store = self.permit_store_mut()?;
            sync_external_system(store, &config, Some(&http))
        };
        if !result.success {
            return Err(self.note_permit(AppError::message(
                result
                    .errors
                    .first()
                    .cloned()
                    .unwrap_or_else(|| "同步失败".into()),
            )));
        }
        self.refresh_permit_lists()?;
        self.ok_permit(format!(
            "同步成功：导入 {} 个，更新 {} 个",
            result.imported, result.updated
        ));
        Ok(result.imported)
    }

    pub fn import_equipment_file(&mut self, path: &Path) -> Result<u32, AppError> {
        self.reload_permits()?;
        let items = read_equipment_file(path).map_err(lift)?;
        let imported = {
            let store = self.permit_store_mut()?;
            sync_equipment(store, &items).imported
        };
        self.permits.equipment_path = path.to_string_lossy().into_owned();
        self.refresh_permit_lists()?;
        self.ok_permit(format!("已导入 {imported} 台设备"));
        Ok(imported)
    }

    pub fn query_permit_weather(&mut self) -> Result<WeatherAnalysisResult, AppError> {
        self.reload_permits()?;
        let location = if self.permits.weather_location.trim().is_empty() {
            self.permits
                .current
                .as_ref()
                .map(|permit| permit.work_location.clone())
                .unwrap_or_default()
        } else {
            self.permits.weather_location.clone()
        };
        let key = self.resolved_weather_key();
        let date = self
            .permits
            .current
            .as_ref()
            .and_then(|permit| permit.work_start_time.as_millis())
            .unwrap_or_else(|| self.permit_store().map(|store| store.now_millis()).unwrap_or(0));
        let curl = CurlHttp;
        let http: &dyn WeatherHttp = match self.permits.weather_http.as_deref() {
            Some(http) => http,
            None => &curl,
        };
        match get_weather_analysis(&location, date, &key, http) {
            Ok(result) => {
                self.permits.weather_line = format!(
                    "{} · {} · 影响等级 {}",
                    result.weather.location,
                    result.weather.weather_condition,
                    impact_label(result.work_impact.level)
                );
                self.ok_permit(self.permits.weather_line.clone());
                Ok(result)
            }
            Err(error) => {
                self.permits.weather_line = error.message.clone();
                Err(self.note_permit(lift(error)))
            }
        }
    }

    pub fn set_weather_http(&mut self, http: Box<dyn WeatherHttp>) {
        self.permits.weather_http = Some(http);
    }

    fn reload_permits(&mut self) -> Result<(), AppError> {
        let company = self
            .active_company()
            .ok_or_else(|| self.note_permit(db_not_ready()))?;
        let path = self
            .runtime
            .db_data_path()
            .ok_or_else(|| self.note_permit(db_not_ready()))?;
        let switched = self.permits.loaded_for.as_deref() != Some(company.id.as_str())
            || self.permits.loaded_path.as_deref() != Some(path.as_path());
        if switched || self.permits.store.is_none() {
            let db_file = path.join("compliance-vault.db");
            let store = MemoryStore::open(&db_file).map_err(lift)?;
            self.permits.store = Some(store);
            self.permits.loaded_for = Some(company.id.clone());
            self.permits.loaded_path = Some(path);
            if self.permits.weather_key.trim().is_empty() {
                self.permits.weather_key = self.read_weather_key();
            }
        }
        self.refresh_permit_lists()
    }

    fn refresh_permit_lists(&mut self) -> Result<(), AppError> {
        let company_id = self.company_id_for_permit()?;
        let (types, permits, zones, equipment, current) = {
            let store = self.permit_store()?;
            let types = store.work_types();
            let permits = store.work_permits(&PermitListFilter {
                company_id: Some(company_id.clone()),
                ..PermitListFilter::default()
            });
            let current = if self.permits.selected_id.is_empty() {
                None
            } else {
                store.work_permit(&self.permits.selected_id, &company_id)
            };
            (types, permits, store.zones(), store.equipment(), current)
        };
        if self.permits.work_type_id.is_empty() {
            if let Some(first) = types.first() {
                self.permits.work_type_id = first.id.clone();
            }
        }
        if self.permits.cert_type.is_empty() {
            if let Some(current) = &current {
                self.permits.cert_type = current.work_type_name.clone();
            }
        }
        self.permits.work_types = types;
        self.permits.permits = permits;
        self.permits.zones = zones;
        self.permits.equipment = equipment;
        self.permits.current = current;
        self.permits.excel_headers = PERSONNEL_HEADERS
            .iter()
            .map(|header| (*header).to_string())
            .collect();
        Ok(())
    }

    fn permit_store(&self) -> Result<&MemoryStore, AppError> {
        self.permits.store.as_ref().ok_or_else(db_not_ready)
    }

    fn permit_store_mut(&mut self) -> Result<&mut MemoryStore, AppError> {
        if self.permits.store.is_none() {
            return Err(self.note_permit(db_not_ready()));
        }
        Ok(self.permits.store.as_mut().expect("permit store"))
    }

    fn company_id_for_permit(&self) -> Result<String, AppError> {
        self.active_company()
            .map(|company| company.id)
            .ok_or_else(db_not_ready)
    }

    fn require_permit_id(&self) -> Result<String, AppError> {
        if self.permits.selected_id.is_empty() {
            Err(AppError::message("请先选择作业申请"))
        } else {
            Ok(self.permits.selected_id.clone())
        }
    }

    fn resolved_weather_key(&self) -> String {
        let typed = self.permits.weather_key.trim();
        if !typed.is_empty() && !typed.starts_with("enc:") {
            return typed.to_string();
        }
        self.loaded_weather_secret()
    }

    fn read_weather_key(&self) -> String {
        self.loaded_weather_secret()
    }

    fn ok_permit(&mut self, notice: impl Into<String>) {
        self.permits.notice = Some(notice.into());
        self.permits.error = None;
        self.error = None;
    }

    fn note_permit(&mut self, error: AppError) -> AppError {
        self.permits.error = Some(error.message.clone());
        self.error = Some(error.message.clone());
        error
    }
}

pub(crate) fn status_label(status: WorkPermitStatus) -> &'static str {
    match status {
        WorkPermitStatus::Draft => "草稿",
        WorkPermitStatus::Submitted => "已提交",
        WorkPermitStatus::AiAnalyzing => "分析中",
        WorkPermitStatus::AiCompleted => "分析完成",
        WorkPermitStatus::Approved => "已批准",
        WorkPermitStatus::Rejected => "已驳回",
        WorkPermitStatus::Cancelled => "已取消",
        WorkPermitStatus::Executing => "执行中",
        WorkPermitStatus::Suspended => "已暂停",
        WorkPermitStatus::Closed => "已关闭",
    }
}

pub(crate) fn action_label(action: WorkPermitAction) -> &'static str {
    match action {
        WorkPermitAction::Submit => "提交审核",
        WorkPermitAction::Approve => "批准",
        WorkPermitAction::Reject => "驳回",
        WorkPermitAction::Start => "开始作业",
        WorkPermitAction::Suspend => "暂停",
        WorkPermitAction::Resume => "恢复",
        WorkPermitAction::Close => "完成关闭",
        WorkPermitAction::Cancel => "取消申请",
    }
}

pub(crate) fn available_actions(status: WorkPermitStatus) -> &'static [WorkPermitAction] {
    match status {
        WorkPermitStatus::Draft | WorkPermitStatus::Rejected => {
            &[WorkPermitAction::Submit, WorkPermitAction::Cancel]
        }
        WorkPermitStatus::Submitted | WorkPermitStatus::AiCompleted => &[
            WorkPermitAction::Approve,
            WorkPermitAction::Reject,
            WorkPermitAction::Cancel,
        ],
        WorkPermitStatus::AiAnalyzing => &[WorkPermitAction::Cancel],
        WorkPermitStatus::Approved => &[WorkPermitAction::Start, WorkPermitAction::Cancel],
        WorkPermitStatus::Executing => &[WorkPermitAction::Suspend, WorkPermitAction::Close],
        WorkPermitStatus::Suspended => &[WorkPermitAction::Resume, WorkPermitAction::Close],
        WorkPermitStatus::Cancelled | WorkPermitStatus::Closed => &[],
    }
}

pub(crate) fn standard_type_names() -> Vec<&'static str> {
    STANDARD_WORK_TYPES.iter().map(|item| item.name).collect()
}

fn impact_label(level: vault_permits::ImpactLevel) -> &'static str {
    match level {
        vault_permits::ImpactLevel::Low => "低",
        vault_permits::ImpactLevel::Medium => "中",
        vault_permits::ImpactLevel::High => "高",
    }
}

fn parse_plan_time(text: &str) -> Result<i64, AppError> {
    parse_optional_time(text)?.ok_or_else(|| AppError::message("请填写计划起止时间"))
}

fn parse_optional_time(text: &str) -> Result<Option<i64>, AppError> {
    let text = text.trim();
    if text.is_empty() {
        return Ok(None);
    }
    if let Ok(value) = text.parse::<i64>() {
        return Ok(Some(value));
    }
    if let Some(value) = parse_local_datetime(text) {
        return Ok(Some(value));
    }
    Err(AppError::message("计划起止时间无效"))
}

fn parse_local_datetime(text: &str) -> Option<i64> {
    let text = text.replace('T', " ");
    let (date, time) = match text.split_once(' ') {
        Some((date, time)) => (date, time),
        None => (text.as_str(), "00:00"),
    };
    let mut date_parts = date.split('-');
    let year: i32 = date_parts.next()?.parse().ok()?;
    let month: u32 = date_parts.next()?.parse().ok()?;
    let day: u32 = date_parts.next()?.parse().ok()?;
    if date_parts.next().is_some() {
        return None;
    }
    let mut time_parts = time.split(':');
    let hour: u32 = time_parts.next()?.parse().ok()?;
    let minute: u32 = time_parts.next().unwrap_or("0").parse().ok()?;
    let second: u32 = time_parts.next().unwrap_or("0").parse().ok()?;
    let naive = NaiveDate::from_ymd_opt(year, month, day)?.and_hms_opt(hour, minute, second)?;
    Local
        .from_local_datetime(&naive)
        .earliest()
        .map(|value| value.timestamp_millis())
}

fn empty_to_none(value: &str) -> Option<String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

fn lift(error: PermitError) -> AppError {
    match error.code {
        Some(code) => AppError::with_code(code, error.message),
        None => AppError::message(error.message),
    }
}

fn db_not_ready() -> AppError {
    AppError::with_code("DB_NOT_READY", "数据库路径未设置，请先调用 setDBPath()")
}
