//! 风险分级管控与整改。界面、Electron 和数据库迁移不在这个 crate 里。

mod activity;
mod candidate;
mod catalog;
mod citations;
mod db;
mod error;
mod excel;
mod followup;
mod hashutil;
mod inspection;
mod lec;
mod pdf;
mod profile;
mod prompts;
mod remediation;
mod repo;
mod session;
mod snapshot;
mod types;
mod xlsx;

pub use activity::{
    confirm_activities, delete_activity, list_activities, save_activities, ActivityInput,
};
pub use candidate::{
    parse_adoption, AdoptRiskCandidateInput, GenerateRiskCandidatesResult, RiskCandidateService,
    PROMPT_VERSION as RISK_CANDIDATE_PROMPT_VERSION,
};
pub use catalog::{
    delete_control, delete_inspection_item, list_controls, list_inspection_items, list_risk_items,
    save_controls, save_inspection_items, save_risk_items, update_risk_lec, update_risk_level,
    update_risk_matrix, ControlInput, InspectionInput, RiskItemInput,
};
pub use citations::find_citations;
pub use db::RiskDb;
pub use error::AppError;
pub use excel::{
    build_risk_workbook, generate_inspection_excel, generate_risk_excel, read_exported_xlsx,
    write_inspection_excel, write_risk_excel, Cell, Workbook, INSPECTION_EXCEL_FILENAME,
    INSPECTION_SHEET_NAME, RISK_EXCEL_FILENAME, RISK_SHEET_NAME, SUMMARY_SHEET_NAME,
};
pub use followup::{
    AdoptFollowupResult, FollowupGenerateInput, GenerateFollowupResult, RiskFollowupCandidate,
    RiskFollowupService,
};
pub use inspection::{list_inspection_executions, record_inspection};
pub use lec::{
    apply_lec_change, apply_risk_level, apply_risk_matrix, calculate_risk_candidate_lec, validate_lec,
};
pub use pdf::{extract_pdf_text, generate_risk_pdf, render_risk_report_text, PdfRequest};
pub use profile::{get_risk_company_profile, save_risk_company_profile, seed_company_name};
pub use prompts::{
    build_step1_prompt, build_step2_prompt, build_step3_prompt, build_step4_prompt,
    build_step5_prompt, PromptCompany, PromptControl, STEP1_SYSTEM_PROMPT, STEP2_SYSTEM_PROMPT,
    STEP3_SYSTEM_PROMPT, STEP4_SYSTEM_PROMPT, STEP5_SYSTEM_PROMPT,
};
pub use remediation::{
    add_remediation_evidence, article_compliance, create_remediation, evidence_removed_at,
    get_remediation, is_remediation_overdue, list_due_soon_remediations,
    list_overdue_remediations, list_remediation_order_summaries, list_remediation_queues,
    list_remediations, read_remediation_evidence, remove_remediation_evidence,
    transition_remediation, RemediationQueues,
};
pub use session::{Clock, SessionState};
pub use snapshot::{
    read_risk_export_snapshot, ActiveCompany, SnapshotLimits, MAX_HTML_BYTES, MAX_ROWS, SIZE_ERROR,
};
pub use types::{
    normalize_legal_basis, parse_create_remediation, parse_profile, parse_record_inspection,
    parse_transition, Activity, AddRemediationEvidenceInput, AiSettings, Article, Company,
    CompanySession, ControlMeasure, CreateRemediationInput, InspectionExecution, InspectionItem,
    RecordInspectionInput, RemediationOrder, RemediationOrderSummary, RiskCompanyProfile, RiskItem,
    RiskLevel, SourceSnapshot, TransitionRemediationInput,
};
pub use xlsx::XlsxSheet;
