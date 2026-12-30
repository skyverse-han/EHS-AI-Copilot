use serde_json::Value;

use crate::timeutil::is_permit_time;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WorkTypeCategory {
    Standard,
    Custom,
}

impl WorkTypeCategory {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Standard => "standard",
            Self::Custom => "custom",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorkType {
    pub id: String,
    pub name: String,
    pub category: WorkTypeCategory,
    pub description: Option<String>,
    pub risk_level: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WorkPermitStatus {
    Draft,
    Submitted,
    AiAnalyzing,
    AiCompleted,
    Approved,
    Rejected,
    Cancelled,
    Executing,
    Suspended,
    Closed,
}

impl WorkPermitStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Draft => "draft",
            Self::Submitted => "submitted",
            Self::AiAnalyzing => "ai_analyzing",
            Self::AiCompleted => "ai_completed",
            Self::Approved => "approved",
            Self::Rejected => "rejected",
            Self::Cancelled => "cancelled",
            Self::Executing => "executing",
            Self::Suspended => "suspended",
            Self::Closed => "closed",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        Some(match value {
            "draft" => Self::Draft,
            "submitted" => Self::Submitted,
            "ai_analyzing" => Self::AiAnalyzing,
            "ai_completed" => Self::AiCompleted,
            "approved" => Self::Approved,
            "rejected" => Self::Rejected,
            "cancelled" => Self::Cancelled,
            "executing" => Self::Executing,
            "suspended" => Self::Suspended,
            "closed" => Self::Closed,
            _ => return None,
        })
    }
}

pub const WORK_PERMIT_ACTIONS: [&str; 8] = [
    "submit", "approve", "reject", "start", "suspend", "resume", "close", "cancel",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WorkPermitAction {
    Submit,
    Approve,
    Reject,
    Start,
    Suspend,
    Resume,
    Close,
    Cancel,
}

impl WorkPermitAction {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Submit => "submit",
            Self::Approve => "approve",
            Self::Reject => "reject",
            Self::Start => "start",
            Self::Suspend => "suspend",
            Self::Resume => "resume",
            Self::Close => "close",
            Self::Cancel => "cancel",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        Some(match value {
            "submit" => Self::Submit,
            "approve" => Self::Approve,
            "reject" => Self::Reject,
            "start" => Self::Start,
            "suspend" => Self::Suspend,
            "resume" => Self::Resume,
            "close" => Self::Close,
            "cancel" => Self::Cancel,
            _ => return None,
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EventAction {
    Lifecycle(WorkPermitAction),
    Roster,
}

impl EventAction {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Lifecycle(action) => action.as_str(),
            Self::Roster => "roster",
        }
    }
}

/// 旧库里计划时间可能是 ISO 文本。文本不能开工，也不能通过资质校验。
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub enum PlanTime {
    Millis(i64),
    Legacy(String),
}

impl PlanTime {
    pub fn as_millis(&self) -> Option<i64> {
        match self {
            Self::Millis(value) if is_permit_time(*value) => Some(*value),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PersonnelRole {
    Leader,
    Guardian,
    Worker,
}

impl PersonnelRole {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Leader => "负责人",
            Self::Guardian => "监护人",
            Self::Worker => "作业人员",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        Some(match value {
            "负责人" => Self::Leader,
            "监护人" => Self::Guardian,
            "作业人员" => Self::Worker,
            _ => return None,
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PersonnelCertificate {
    pub id: String,
    pub personnel_id: String,
    pub certificate_type: String,
    pub certificate_number: Option<String>,
    pub issue_date: Option<i64>,
    pub expiry_date: Option<i64>,
    pub issuing_authority: Option<String>,
    pub is_valid: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorkPermitPersonnel {
    pub id: String,
    pub work_permit_id: String,
    pub name: String,
    pub employee_id: Option<String>,
    pub phone: Option<String>,
    pub role: PersonnelRole,
    pub created_at: i64,
    pub certificates: Vec<PersonnelCertificate>,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct WorkPermitQualification {
    pub valid: bool,
    pub issues: Vec<String>,
    pub work_start_time: PlanTime,
    pub work_end_time: PlanTime,
}

#[derive(Debug, Clone, PartialEq)]
pub struct WorkPermitEvent {
    pub id: String,
    pub permit_id: String,
    pub actor: String,
    pub action: EventAction,
    pub from_status: WorkPermitStatus,
    pub to_status: WorkPermitStatus,
    pub note: String,
    pub created_at: i64,
    pub qualification_snapshot: Option<WorkPermitQualification>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct WorkPermit {
    pub revision: i64,
    pub events: Vec<WorkPermitEvent>,
    pub id: String,
    pub permit_number: String,
    pub work_type_id: String,
    pub work_type_name: String,
    pub status: WorkPermitStatus,
    pub work_location: String,
    pub work_start_time: PlanTime,
    pub work_end_time: PlanTime,
    pub work_content: String,
    pub work_area_description: Option<String>,
    pub applicant_name: String,
    pub applicant_department: Option<String>,
    pub applicant_phone: Option<String>,
    pub application_time: i64,
    pub ai_analysis_id: Option<String>,
    pub ai_analysis_time: Option<i64>,
    pub ai_report_id: Option<String>,
    pub reviewer_name: Option<String>,
    pub review_time: Option<i64>,
    pub review_comments: Option<String>,
    pub review_status: Option<String>,
    pub company_id: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub personnel: Vec<WorkPermitPersonnel>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewWorkPermit {
    pub work_type_id: String,
    pub work_location: String,
    pub work_start_time: i64,
    pub work_end_time: i64,
    pub work_content: String,
    pub work_area_description: Option<String>,
    pub applicant_name: String,
    pub applicant_department: Option<String>,
    pub applicant_phone: Option<String>,
    pub company_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct WorkPermitUpdate {
    pub expected_revision: i64,
    pub work_type_id: Option<String>,
    pub work_location: Option<String>,
    pub work_start_time: Option<i64>,
    pub work_end_time: Option<i64>,
    pub work_content: Option<String>,
    pub work_area_description: Option<String>,
    pub applicant_name: Option<String>,
    pub applicant_department: Option<String>,
    pub applicant_phone: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LifecycleInput {
    pub id: String,
    pub expected_revision: i64,
    pub action: WorkPermitAction,
    pub actor: String,
    pub note: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PersonnelInput {
    pub name: String,
    pub employee_id: Option<String>,
    pub phone: Option<String>,
    pub role: PersonnelRole,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Field<T> {
    Keep,
    Set(T),
}

impl<T> Default for Field<T> {
    fn default() -> Self {
        Self::Keep
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PersonnelChanges {
    pub name: Option<String>,
    pub employee_id: Field<String>,
    pub phone: Field<String>,
    pub role: Option<PersonnelRole>,
}

impl Default for PersonnelChanges {
    fn default() -> Self {
        Self {
            name: None,
            employee_id: Field::Keep,
            phone: Field::Keep,
            role: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CertificateChanges {
    pub certificate_type: Option<String>,
    pub certificate_number: Field<String>,
    pub issue_date: Field<Option<i64>>,
    pub expiry_date: Field<Option<i64>>,
    pub issuing_authority: Field<String>,
}

impl Default for CertificateChanges {
    fn default() -> Self {
        Self {
            certificate_type: None,
            certificate_number: Field::Keep,
            issue_date: Field::Keep,
            expiry_date: Field::Keep,
            issuing_authority: Field::Keep,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CertificateInput {
    pub certificate_type: String,
    pub certificate_number: Option<String>,
    pub issue_date: Option<i64>,
    pub expiry_date: Option<i64>,
    pub issuing_authority: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PersonnelImportRow {
    pub name: String,
    pub employee_id: Option<String>,
    pub phone: Option<String>,
    pub role: PersonnelRole,
    pub certificates: Vec<CertificateInput>,
    pub row_number: Option<u32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct PersonnelImportStats {
    pub added_personnel: u32,
    pub added_certificates: u32,
    pub skipped_duplicates: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct PermitListFilter {
    pub status: Option<WorkPermitStatus>,
    pub start_date: Option<i64>,
    pub end_date: Option<i64>,
    pub company_id: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReportType {
    Gsa,
    RiskAssessment,
    ComplianceCheck,
}

impl ReportType {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Gsa => "gsa",
            Self::RiskAssessment => "risk_assessment",
            Self::ComplianceCheck => "compliance_check",
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct AiAnalysisReport {
    pub id: String,
    pub work_permit_id: String,
    pub report_type: ReportType,
    pub weather_analysis: Option<Value>,
    pub cross_work_analysis: Option<Value>,
    pub personnel_analysis: Option<Value>,
    pub equipment_analysis: Option<Value>,
    pub overall_risk_score: f64,
    pub risk_level: String,
    pub report_content: String,
    pub recommendations: Vec<String>,
    pub ai_model_used: Option<String>,
    pub analysis_duration: Option<i64>,
    pub created_at: i64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct NewAiReport {
    pub work_permit_id: String,
    pub report_type: ReportType,
    pub weather_analysis: Option<Value>,
    pub cross_work_analysis: Option<Value>,
    pub personnel_analysis: Option<Value>,
    pub equipment_analysis: Option<Value>,
    pub overall_risk_score: f64,
    pub risk_level: String,
    pub report_content: String,
    pub recommendations: Vec<String>,
    pub ai_model_used: Option<String>,
    pub analysis_duration: Option<i64>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct FactoryZone {
    pub id: String,
    pub zone_name: String,
    pub zone_type: Option<String>,
    pub parent_zone_id: Option<String>,
    pub boundary_data: Option<Value>,
    pub risk_level: i64,
    pub description: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct ZoneUpdate {
    pub zone_name: Option<String>,
    pub zone_type: Option<String>,
    pub parent_zone_id: Option<String>,
    pub boundary_data: Option<Value>,
    pub risk_level: Option<i64>,
    pub description: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EquipmentStatus {
    Normal,
    Maintenance,
    OutOfService,
}

impl EquipmentStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Normal => "normal",
            Self::Maintenance => "maintenance",
            Self::OutOfService => "out_of_service",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EquipmentAsset {
    pub id: String,
    pub equipment_name: String,
    pub equipment_code: Option<String>,
    pub equipment_type: Option<String>,
    pub location_zone_id: Option<String>,
    pub status: EquipmentStatus,
    pub last_maintenance_date: Option<i64>,
    pub next_maintenance_date: Option<i64>,
    pub description: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewEquipment {
    pub equipment_name: String,
    pub equipment_code: Option<String>,
    pub equipment_type: Option<String>,
    pub location_zone_id: Option<String>,
    pub status: Option<EquipmentStatus>,
    pub last_maintenance_date: Option<i64>,
    pub next_maintenance_date: Option<i64>,
    pub description: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct EquipmentUpdate {
    pub equipment_name: Option<String>,
    pub equipment_code: Option<String>,
    pub equipment_type: Option<String>,
    pub location_zone_id: Option<String>,
    pub status: Option<EquipmentStatus>,
    pub last_maintenance_date: Option<i64>,
    pub next_maintenance_date: Option<i64>,
    pub description: Option<String>,
}
