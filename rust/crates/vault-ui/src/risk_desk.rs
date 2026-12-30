//! 风险分级与整改的应用状态。画像、LEC、排查、候选和整改都调用 `vault-risk`。
//! 数据库只打开 vault-db 已经迁到 schema 13 的企业库。

use std::path::{Path, PathBuf};

use serde_json::json;
use vault_risk::{
    add_remediation_evidence, build_step1_prompt, build_step2_prompt, build_step3_prompt,
    build_step4_prompt, build_step5_prompt, calculate_risk_candidate_lec, confirm_activities,
    create_remediation, delete_activity, delete_control, delete_inspection_item, generate_risk_pdf,
    get_risk_company_profile, list_activities, list_controls, list_due_soon_remediations,
    list_inspection_executions, list_inspection_items, list_overdue_remediations, list_remediations,
    list_risk_items, parse_create_remediation, parse_profile, parse_record_inspection,
    parse_transition, read_exported_xlsx, record_inspection, save_activities, save_controls,
    save_inspection_items, save_risk_company_profile, save_risk_items, transition_remediation,
    update_risk_lec, update_risk_level, update_risk_matrix, validate_lec, write_inspection_excel,
    write_risk_excel, ActiveCompany, ActivityInput, AddRemediationEvidenceInput,
    AdoptRiskCandidateInput, AiSettings, Cell, ControlInput, FollowupGenerateInput, InspectionInput,
    PdfRequest, PromptCompany, PromptControl, RemediationOrderSummary, RiskCandidateService, RiskDb,
    RiskFollowupCandidate, RiskFollowupService, RiskItemInput, SessionState,
    INSPECTION_EXCEL_FILENAME, RISK_EXCEL_FILENAME,
};
use vault_session::AppError;

use crate::model::{ShellModel, WorkspaceModule};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RiskStep {
    Profile,
    Activities,
    Evaluation,
    Controls,
    Inspections,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct CandidateLine {
    pub id: String,
    pub hazard_source: String,
    pub accident_type: String,
    pub verification: String,
    pub citations: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct FollowupLine {
    pub id: String,
    pub kind: String,
    pub summary: String,
    pub citations: Vec<String>,
}

pub(crate) struct RiskDesk {
    db: Option<RiskDb>,
    candidates: RiskCandidateService,
    followup: RiskFollowupService,
    loaded_for: Option<String>,
    loaded_path: Option<PathBuf>,
    pub step: RiskStep,
    pub remediation_open: bool,
    pub scale: String,
    pub process_desc: String,
    pub equipment: String,
    pub chemicals: String,
    pub tags: String,
    pub profile_line: String,
    pub activity_name: String,
    pub activity_type: String,
    pub activities: Vec<vault_risk::Activity>,
    pub selected_activity: Option<i64>,
    pub hazard_source: String,
    pub hazard_category: String,
    pub accident_type: String,
    pub lec_l: String,
    pub lec_e: String,
    pub lec_c: String,
    pub risks: Vec<vault_risk::RiskItem>,
    pub selected_risk: Option<i64>,
    pub eval_method: String,
    pub matrix_likelihood: String,
    pub matrix_severity: String,
    pub matrix_level: String,
    pub risk_level_edit: String,
    pub adjust_reason: String,
    pub adopt_l: String,
    pub adopt_e: String,
    pub adopt_c: String,
    pub selected_candidate: String,
    pub candidates_shown: Vec<CandidateLine>,
    pub model_reply: String,
    pub api_enabled: bool,
    pub api_base_url: String,
    pub api_model: String,
    pub credential: String,
    pub control_content: String,
    pub hierarchy: String,
    pub control_level: String,
    pub responsible_role: String,
    pub controls: Vec<vault_risk::ControlMeasure>,
    pub selected_control: Option<i64>,
    pub followups_shown: Vec<FollowupLine>,
    pub selected_followup: String,
    pub inspection_content: String,
    pub inspection_standard: String,
    pub frequency: String,
    pub inspection_level: String,
    pub inspections: Vec<vault_risk::InspectionItem>,
    pub selected_inspection: Option<i64>,
    pub inspector: String,
    pub inspection_note: String,
    pub inspection_result: String,
    pub executions: Vec<vault_risk::InspectionExecution>,
    pub selected_execution: String,
    pub orders: Vec<vault_risk::RemediationOrder>,
    pub overdue_orders: Vec<RemediationOrderSummary>,
    pub due_soon_orders: Vec<RemediationOrderSummary>,
    pub selected_order: String,
    pub rem_title: String,
    pub rem_description: String,
    pub rem_person: String,
    pub rem_deadline: String,
    pub rem_plan: String,
    pub rem_actor: String,
    pub rem_note: String,
    pub evidence_name: String,
    evidence_bytes: Vec<u8>,
    pub evidence_note: String,
    pub pdf_path: String,
    pub excel_path: String,
    pub inspection_excel_path: String,
    pub excel_headers: Vec<String>,
    pub error: Option<String>,
    pub notice: Option<String>,
    pub painted: Vec<String>,
}

impl Default for RiskDesk {
    fn default() -> Self {
        Self {
            db: None,
            candidates: RiskCandidateService::default(),
            followup: RiskFollowupService::default(),
            loaded_for: None,
            loaded_path: None,
            step: RiskStep::Profile,
            remediation_open: false,
            scale: String::new(),
            process_desc: String::new(),
            equipment: String::new(),
            chemicals: String::new(),
            tags: String::new(),
            profile_line: String::new(),
            activity_name: String::new(),
            activity_type: "regular".to_string(),
            activities: Vec::new(),
            selected_activity: None,
            hazard_source: String::new(),
            hazard_category: "energy".to_string(),
            accident_type: String::new(),
            lec_l: String::new(),
            lec_e: String::new(),
            lec_c: String::new(),
            risks: Vec::new(),
            selected_risk: None,
            eval_method: "lec".to_string(),
            matrix_likelihood: String::new(),
            matrix_severity: String::new(),
            matrix_level: String::new(),
            risk_level_edit: "blue".to_string(),
            adjust_reason: String::new(),
            adopt_l: String::new(),
            adopt_e: String::new(),
            adopt_c: String::new(),
            selected_candidate: String::new(),
            candidates_shown: Vec::new(),
            model_reply: String::new(),
            api_enabled: false,
            api_base_url: String::new(),
            api_model: String::new(),
            credential: String::new(),
            control_content: String::new(),
            hierarchy: "engineering".to_string(),
            control_level: "workshop".to_string(),
            responsible_role: String::new(),
            controls: Vec::new(),
            selected_control: None,
            followups_shown: Vec::new(),
            selected_followup: String::new(),
            inspection_content: String::new(),
            inspection_standard: String::new(),
            frequency: "daily".to_string(),
            inspection_level: "post".to_string(),
            inspections: Vec::new(),
            selected_inspection: None,
            inspector: String::new(),
            inspection_note: String::new(),
            inspection_result: "passed".to_string(),
            executions: Vec::new(),
            selected_execution: String::new(),
            orders: Vec::new(),
            overdue_orders: Vec::new(),
            due_soon_orders: Vec::new(),
            selected_order: String::new(),
            rem_title: String::new(),
            rem_description: String::new(),
            rem_person: String::new(),
            rem_deadline: String::new(),
            rem_plan: String::new(),
            rem_actor: String::new(),
            rem_note: String::new(),
            evidence_name: String::new(),
            evidence_bytes: Vec::new(),
            evidence_note: String::new(),
            pdf_path: String::new(),
            excel_path: String::new(),
            inspection_excel_path: String::new(),
            excel_headers: Vec::new(),
            error: None,
            notice: None,
            painted: Vec::new(),
        }
    }
}

impl ShellModel {
    pub fn open_risk_module(&mut self) {
        self.module = WorkspaceModule::Risk;
        self.error = None;
    }

    pub fn open_compliance_module(&mut self) {
        self.module = WorkspaceModule::Compliance;
    }

    pub fn risk_open(&self) -> bool {
        self.module == WorkspaceModule::Risk
    }

    pub fn ensure_risk_loaded(&mut self) {
        let id = self.active_company().map(|company| company.id);
        let path = self.runtime.db_data_path();
        if self.risk.db.is_some() && self.risk.loaded_for == id && self.risk.loaded_path == path {
            return;
        }
        if let Err(error) = self.reload_risk() {
            self.risk.error = Some(error.message);
        }
    }

    pub(crate) fn set_risk_step(&mut self, step: RiskStep) {
        self.risk.step = step;
    }

    pub fn open_remediation_dialog(&mut self) {
        self.risk.remediation_open = true;
        let _ = self.refresh_orders();
    }

    pub fn close_remediation_dialog(&mut self) {
        self.risk.remediation_open = false;
    }

    pub fn risk_error(&self) -> Option<&str> {
        self.risk.error.as_deref()
    }

    pub fn risk_notice(&self) -> Option<&str> {
        self.risk.notice.as_deref()
    }

    pub fn painted_risk_lines(&self) -> &[String] {
        &self.risk.painted
    }

    pub fn risk_schema_version(&mut self) -> Result<String, AppError> {
        self.reload_risk()?;
        let version = {
            let RiskDesk { db, .. } = &mut self.risk;
            match db.as_ref() {
                Some(db) => db.with_conn(|conn| {
                    conn.query_row(
                        "SELECT value FROM settings WHERE key = 'schema_version'",
                        [],
                        |row| row.get(0),
                    )
                    .map_err(|error| vault_risk::AppError::invalid(error.to_string()))
                }),
                None => Err(missing_db()),
            }
        };
        version.map_err(|error| self.note_err(error))
    }

    pub fn save_risk_profile(&mut self) -> Result<(), AppError> {
        let company = self.company_for_risk()?;
        self.reload_risk()?;
        let profile = parse_profile(&json!({
            "id": company.id,
            "name": company.name,
            "industry": company.industry,
            "scale": self.risk.scale,
            "processDesc": self.risk.process_desc,
            "specialEquipment": split_list(&self.risk.equipment),
            "chemicals": split_list(&self.risk.chemicals),
            "riskTags": split_list(&self.risk.tags),
        }))
        .map_err(|error| self.note_err(error))?;
        let saved = {
            let db = self.db()?;
            save_risk_company_profile(db, &company.id, profile).map_err(|error| lift(error))
        }
        .map_err(|error| self.note_app(error))?;
        self.risk.profile_line = format!(
            "{} · {} · {}",
            saved.name,
            if saved.scale.is_empty() {
                "未填规模"
            } else {
                saved.scale.as_str()
            },
            saved.risk_tags.join("、")
        );
        self.risk.scale = saved.scale;
        self.risk.process_desc = saved.process_desc;
        self.risk.equipment = saved.special_equipment.join("，");
        self.risk.chemicals = saved.chemicals.join("，");
        self.risk.tags = saved.risk_tags.join("，");
        self.ok("已保存企业风险画像");
        Ok(())
    }

    pub fn save_activity_form(&mut self) -> Result<i64, AppError> {
        let company_id = self.company_id()?;
        self.reload_risk()?;
        let sort_order = self.risk.activities.len() as i64 + 1;
        let saved = {
            let db = self.db()?;
            save_activities(
                db,
                &company_id,
                &[ActivityInput {
                    id: None,
                    company_id: company_id.clone(),
                    name: self.risk.activity_name.clone(),
                    activity_type: self.risk.activity_type.clone(),
                    sort_order,
                    status: "draft".to_string(),
                    source: "manual".to_string(),
                }],
            )
            .map_err(lift)
        }
        .map_err(|error| self.note_app(error))?;
        let id = saved[0].id;
        self.risk.selected_activity = Some(id);
        self.risk.activity_name.clear();
        self.refresh_lists()?;
        self.ok("已保存作业活动");
        Ok(id)
    }

    pub fn update_selected_activity(&mut self) -> Result<i64, AppError> {
        let company_id = self.company_id()?;
        let Some(id) = self.risk.selected_activity else {
            return Err(self.note_app(AppError::message("请先选择作业活动")));
        };
        self.reload_risk()?;
        let existing = self
            .risk
            .activities
            .iter()
            .find(|activity| activity.id == id)
            .cloned()
            .ok_or_else(|| self.note_app(AppError::message("请先选择作业活动")))?;
        let saved = {
            let db = self.db()?;
            save_activities(
                db,
                &company_id,
                &[ActivityInput {
                    id: Some(id),
                    company_id: company_id.clone(),
                    name: self.risk.activity_name.clone(),
                    activity_type: self.risk.activity_type.clone(),
                    sort_order: existing.sort_order,
                    status: existing.status,
                    source: existing.source,
                }],
            )
            .map_err(lift)
        }
        .map_err(|error| self.note_app(error))?;
        self.refresh_lists()?;
        self.ok("已更新作业活动");
        Ok(saved[0].id)
    }

    pub fn start_new_activity(&mut self) {
        self.risk.selected_activity = None;
        self.risk.selected_risk = None;
        self.risk.selected_control = None;
        self.risk.selected_inspection = None;
        self.risk.activity_name.clear();
        self.risk.activity_type = "regular".to_string();
        let _ = self.refresh_lists();
    }

    pub fn confirm_risk_activities(&mut self) -> Result<(), AppError> {
        let company_id = self.company_id()?;
        self.reload_risk()?;
        {
            let db = self.db()?;
            confirm_activities(db, &company_id).map_err(|error| self.note_err(error))?;
        }
        self.refresh_lists()?;
        self.ok("作业活动已确认");
        Ok(())
    }

    pub fn delete_selected_activity(&mut self) -> Result<(), AppError> {
        let company_id = self.company_id()?;
        let Some(id) = self.risk.selected_activity else {
            return Err(self.note_app(AppError::message("请先选择作业活动")));
        };
        self.reload_risk()?;
        {
            let db = self.db()?;
            delete_activity(db, &company_id, id).map_err(|error| self.note_err(error))?;
        }
        self.risk.selected_activity = None;
        self.risk.activity_name.clear();
        self.refresh_lists()?;
        self.ok("已删除作业活动");
        Ok(())
    }

    pub fn select_activity(&mut self, id: i64) {
        self.risk.selected_activity = Some(id);
        self.risk.selected_risk = None;
        self.risk.selected_control = None;
        self.risk.selected_inspection = None;
        if let Some(activity) = self.risk.activities.iter().find(|activity| activity.id == id) {
            self.risk.activity_name = activity.name.clone();
            self.risk.activity_type = activity.activity_type.clone();
        }
        let _ = self.refresh_lists();
        if let Some(activity) = self
            .risk
            .activities
            .iter()
            .find(|activity| activity.id == id)
        {
            self.risk.activity_name = activity.name.clone();
            self.risk.activity_type = activity.activity_type.clone();
        }
    }

    pub fn save_lec_risk(&mut self) -> Result<i64, AppError> {
        let company_id = self.company_id()?;
        let Some(activity_id) = self.risk.selected_activity else {
            return Err(self.note_app(AppError::message("请先选择作业活动")));
        };
        let (l, e, c) = self.parse_form_lec()?;
        let (lec_d, level) = calculate_risk_candidate_lec(l, e, c);
        self.reload_risk()?;
        let saved = {
            let db = self.db()?;
            save_risk_items(
                db,
                &company_id,
                &[RiskItemInput {
                    id: None,
                    activity_id,
                    company_id: company_id.clone(),
                    hazard_source: self.risk.hazard_source.clone(),
                    hazard_category: self.risk.hazard_category.clone(),
                    accident_type: self.risk.accident_type.clone(),
                    eval_method: "lec".to_string(),
                    lec_l: Some(l),
                    lec_e: Some(e),
                    lec_c: Some(c),
                    lec_d: Some(lec_d),
                    matrix_likelihood: None,
                    matrix_severity: None,
                    matrix_level: None,
                    risk_level: level.as_str().to_string(),
                    legal_basis: None,
                    ai_adjusted: 0,
                    adjust_reason: None,
                }],
            )
            .map_err(lift)
        }
        .map_err(|error| self.note_app(error))?;
        let id = saved[0].id;
        self.risk.selected_risk = Some(id);
        self.refresh_lists()?;
        self.ok(format!(
            "已保存风险，D = {}，{}",
            format_d(lec_d),
            level_label(level.as_str())
        ));
        Ok(id)
    }

    pub fn update_selected_lec(&mut self) -> Result<(), AppError> {
        let company_id = self.company_id()?;
        let Some(id) = self.risk.selected_risk else {
            return Err(self.note_app(AppError::message("请先选择风险条目")));
        };
        let (l, e, c) = self.parse_form_lec()?;
        self.reload_risk()?;
        let updated = {
            let db = self.db()?;
            update_risk_lec(db, &company_id, id, "lecL", l, Some("人工调整LEC参数"))
                .map_err(lift)?;
            update_risk_lec(db, &company_id, id, "lecE", e, Some("人工调整LEC参数"))
                .map_err(lift)?;
            update_risk_lec(db, &company_id, id, "lecC", c, Some("人工调整LEC参数")).map_err(lift)
        }
        .map_err(|error| self.note_app(error))?;
        self.refresh_lists()?;
        self.ok(format!(
            "已更新 LEC，D = {}，{}",
            updated
                .lec_d
                .map(format_d)
                .unwrap_or_else(|| "—".to_string()),
            level_label(&updated.risk_level)
        ));
        Ok(())
    }

    pub fn save_matrix_risk(&mut self) -> Result<i64, AppError> {
        let company_id = self.company_id()?;
        let Some(activity_id) = self.risk.selected_activity else {
            return Err(self.note_app(AppError::message("请先选择作业活动")));
        };
        if !matches!(
            self.risk.risk_level_edit.as_str(),
            "red" | "orange" | "yellow" | "blue"
        ) {
            return Err(self.note_app(AppError::message("请求参数无效")));
        }
        self.reload_risk()?;
        let saved = {
            let db = self.db()?;
            save_risk_items(
                db,
                &company_id,
                &[RiskItemInput {
                    id: None,
                    activity_id,
                    company_id: company_id.clone(),
                    hazard_source: self.risk.hazard_source.clone(),
                    hazard_category: self.risk.hazard_category.clone(),
                    accident_type: self.risk.accident_type.clone(),
                    eval_method: "matrix".to_string(),
                    lec_l: None,
                    lec_e: None,
                    lec_c: None,
                    lec_d: None,
                    matrix_likelihood: empty_to_none(&self.risk.matrix_likelihood),
                    matrix_severity: empty_to_none(&self.risk.matrix_severity),
                    matrix_level: empty_to_none(&self.risk.matrix_level),
                    risk_level: self.risk.risk_level_edit.clone(),
                    legal_basis: None,
                    ai_adjusted: 0,
                    adjust_reason: empty_to_none(&self.risk.adjust_reason),
                }],
            )
            .map_err(lift)
        }
        .map_err(|error| self.note_app(error))?;
        let id = saved[0].id;
        self.risk.selected_risk = Some(id);
        self.risk.eval_method = "matrix".to_string();
        self.refresh_lists()?;
        self.fill_risk_form(id);
        self.ok("已保存矩阵风险");
        Ok(id)
    }

    pub fn update_selected_risk_level(&mut self) -> Result<(), AppError> {
        let company_id = self.company_id()?;
        let Some(id) = self.risk.selected_risk else {
            return Err(self.note_app(AppError::message("请先选择风险条目")));
        };
        let reason = self.risk.adjust_reason.trim();
        if reason.is_empty() {
            return Err(self.note_app(AppError::message("请填写调整理由")));
        }
        let reason = reason.to_string();
        let level = self.risk.risk_level_edit.clone();
        self.reload_risk()?;
        let updated = {
            let db = self.db()?;
            update_risk_level(db, &company_id, id, &level, Some(&reason)).map_err(lift)
        }
        .map_err(|error| self.note_app(error))?;
        self.refresh_lists()?;
        self.fill_risk_form(id);
        self.ok(format!(
            "已更新风险等级，{}",
            level_label(&updated.risk_level)
        ));
        Ok(())
    }

    pub fn update_selected_matrix(&mut self) -> Result<(), AppError> {
        let company_id = self.company_id()?;
        let Some(id) = self.risk.selected_risk else {
            return Err(self.note_app(AppError::message("请先选择风险条目")));
        };
        let Some(risk) = self.risk.risks.iter().find(|risk| risk.id == id) else {
            return Err(self.note_app(AppError::message("请先选择风险条目")));
        };
        if risk.eval_method != "matrix" {
            return Err(self.note_app(AppError::message("当前风险条目不是风险矩阵评价")));
        }
        let likelihood = self.risk.matrix_likelihood.clone();
        let severity = self.risk.matrix_severity.clone();
        let matrix_level = self.risk.matrix_level.clone();
        let risk_level = self.risk.risk_level_edit.clone();
        let reason = empty_to_none(&self.risk.adjust_reason);
        self.reload_risk()?;
        let updated = {
            let db = self.db()?;
            update_risk_matrix(
                db,
                &company_id,
                id,
                &likelihood,
                &severity,
                &matrix_level,
                Some(&risk_level),
                reason.as_deref(),
            )
            .map_err(lift)
        }
        .map_err(|error| self.note_app(error))?;
        self.refresh_lists()?;
        self.fill_risk_form(id);
        self.ok(format!(
            "已更新风险矩阵，{}",
            level_label(&updated.risk_level)
        ));
        Ok(())
    }

    pub fn select_risk(&mut self, id: i64) {
        self.risk.selected_risk = Some(id);
        self.risk.selected_control = None;
        self.risk.selected_inspection = None;
        self.fill_risk_form(id);
        let _ = self.refresh_lists();
        self.fill_risk_form(id);
    }

    fn fill_risk_form(&mut self, id: i64) {
        if let Some(risk) = self.risk.risks.iter().find(|risk| risk.id == id) {
            self.risk.hazard_source = risk.hazard_source.clone();
            self.risk.hazard_category = risk.hazard_category.clone();
            self.risk.accident_type = risk.accident_type.clone();
            self.risk.eval_method = risk.eval_method.clone();
            self.risk.lec_l = risk.lec_l.map(format_d).unwrap_or_default();
            self.risk.lec_e = risk.lec_e.map(format_d).unwrap_or_default();
            self.risk.lec_c = risk.lec_c.map(format_d).unwrap_or_default();
            self.risk.matrix_likelihood = risk.matrix_likelihood.clone().unwrap_or_default();
            self.risk.matrix_severity = risk.matrix_severity.clone().unwrap_or_default();
            self.risk.matrix_level = risk.matrix_level.clone().unwrap_or_default();
            self.risk.risk_level_edit = risk.risk_level.clone();
            self.risk.adjust_reason = risk.adjust_reason.clone().unwrap_or_default();
        }
    }

    pub fn selected_risk_level(&self) -> Option<&str> {
        self.risk
            .selected_risk
            .and_then(|id| self.risk.risks.iter().find(|risk| risk.id == id))
            .map(|risk| risk.risk_level.as_str())
    }

    pub fn set_model_reply(&mut self, reply: &str) {
        self.risk.model_reply = reply.to_string();
    }

    pub fn set_ai_credentials(&mut self, base_url: &str, model: &str, credential: &str) {
        self.risk.api_enabled = true;
        self.risk.api_base_url = base_url.to_string();
        self.risk.api_model = model.to_string();
        self.risk.credential = credential.to_string();
    }

    pub fn generate_shown_candidates(&mut self) -> Result<usize, AppError> {
        let company_id = self.company_id()?;
        let Some(activity_id) = self.risk.selected_activity else {
            return Err(self.note_app(AppError::message("请先选择已确认的作业活动")));
        };
        self.reload_risk()?;
        let (state, received) = session_pair(&company_id, self.runtime.session().revision);
        let reply = self.candidate_reply_source()?;
        let settings = self.ai_settings();
        let generated = {
            let RiskDesk { db, candidates, .. } = &mut self.risk;
            match db.as_ref() {
                Some(db) => candidates.generate(
                    db,
                    &state,
                    &received,
                    &settings,
                    activity_id,
                    None,
                    &mut |_| unreachable!("未传法规范围"),
                    &mut |_settings, prompt| reply.complete(prompt),
                ),
                None => Err(missing_db()),
            }
        }
        .map_err(|error| self.note_err(error))?;
        self.risk.candidates_shown = generated
            .items
            .iter()
            .map(|item| CandidateLine {
                id: item.id.clone(),
                hazard_source: item.hazard_source.clone(),
                accident_type: item.accident_type.clone(),
                verification: item.verification.clone(),
                citations: numbered_citations(item.citations.iter().map(|citation| {
                    (
                        citation.regulation_name.clone(),
                        citation.article_number.clone(),
                    )
                })),
            })
            .collect();
        self.risk.selected_candidate = self
            .risk
            .candidates_shown
            .first()
            .map(|item| item.id.clone())
            .unwrap_or_default();
        let count = self.risk.candidates_shown.len();
        self.ok(format!("已生成 {count} 条候选"));
        Ok(count)
    }

    pub fn select_candidate(&mut self, id: &str) {
        self.risk.selected_candidate = id.to_string();
    }

    pub fn adopt_selected_candidate(&mut self) -> Result<i64, AppError> {
        let company_id = self.company_id()?;
        if self.risk.selected_candidate.is_empty() {
            return Err(self.note_app(AppError::message("请先选择候选")));
        }
        let (l, e, c) = parse_lec(&self.risk.adopt_l, &self.risk.adopt_e, &self.risk.adopt_c)
            .map_err(|error| self.note_err(error))?;
        self.reload_risk()?;
        let (state, received) = session_pair(&company_id, self.runtime.session().revision);
        let candidate_id = self.risk.selected_candidate.clone();
        let adopted = {
            let RiskDesk { db, candidates, .. } = &mut self.risk;
            match db.as_ref() {
                Some(db) => candidates.adopt(
                    db,
                    &state,
                    &received,
                    AdoptRiskCandidateInput {
                        candidate_id,
                        l,
                        e,
                        c,
                    },
                ),
                None => Err(missing_db()),
            }
        }
        .map_err(|error| self.note_err(error))?;
        self.risk.selected_risk = Some(adopted.risk_id);
        self.risk
            .candidates_shown
            .retain(|item| item.id != self.risk.selected_candidate);
        self.risk.selected_candidate.clear();
        self.refresh_lists()?;
        self.ok(format!(
            "已采纳候选，D = {}，{}",
            format_d(adopted.lec_d),
            level_label(&adopted.risk_level)
        ));
        Ok(adopted.risk_id)
    }

    pub fn save_control_form(&mut self) -> Result<i64, AppError> {
        let company_id = self.company_id()?;
        let Some(risk_item_id) = self.risk.selected_risk else {
            return Err(self.note_app(AppError::message("请先选择风险条目")));
        };
        self.reload_risk()?;
        let saved = {
            let db = self.db()?;
            save_controls(
                db,
                &company_id,
                &[ControlInput {
                    id: None,
                    risk_item_id,
                    hierarchy: self.risk.hierarchy.clone(),
                    control_level: self.risk.control_level.clone(),
                    content: self.risk.control_content.clone(),
                    responsible_role: empty_to_none(&self.risk.responsible_role),
                }],
            )
            .map_err(lift)
        }
        .map_err(|error| self.note_app(error))?;
        let id = saved[0].id;
        self.risk.selected_control = Some(id);
        self.refresh_lists()?;
        self.ok("已保存管控措施");
        Ok(id)
    }

    pub fn update_selected_control(&mut self) -> Result<i64, AppError> {
        let company_id = self.company_id()?;
        let Some(id) = self.risk.selected_control else {
            return Err(self.note_app(AppError::message("请先选择管控措施")));
        };
        let Some(risk_item_id) = self.risk.selected_risk else {
            return Err(self.note_app(AppError::message("请先选择风险条目")));
        };
        self.reload_risk()?;
        let saved = {
            let db = self.db()?;
            save_controls(
                db,
                &company_id,
                &[ControlInput {
                    id: Some(id),
                    risk_item_id,
                    hierarchy: self.risk.hierarchy.clone(),
                    control_level: self.risk.control_level.clone(),
                    content: self.risk.control_content.clone(),
                    responsible_role: empty_to_none(&self.risk.responsible_role),
                }],
            )
            .map_err(lift)
        }
        .map_err(|error| self.note_app(error))?;
        self.refresh_lists()?;
        self.ok("已更新管控措施");
        Ok(saved[0].id)
    }

    pub fn start_new_control(&mut self) {
        self.risk.selected_control = None;
        self.risk.control_content.clear();
        self.risk.hierarchy = "engineering".to_string();
        self.risk.control_level = "workshop".to_string();
        self.risk.responsible_role.clear();
    }

    pub fn delete_selected_control(&mut self) -> Result<(), AppError> {
        let company_id = self.company_id()?;
        let Some(id) = self.risk.selected_control else {
            return Err(self.note_app(AppError::message("请先选择管控措施")));
        };
        self.reload_risk()?;
        {
            let db = self.db()?;
            delete_control(db, &company_id, id).map_err(|error| self.note_err(error))?;
        }
        self.risk.selected_control = None;
        self.risk.control_content.clear();
        self.refresh_lists()?;
        self.ok("已删除管控措施");
        Ok(())
    }

    pub fn select_control(&mut self, id: i64) {
        self.risk.selected_control = Some(id);
        if let Some(control) = self.risk.controls.iter().find(|control| control.id == id) {
            self.risk.control_content = control.content.clone();
            self.risk.hierarchy = control.hierarchy.clone();
            self.risk.control_level = control.control_level.clone();
            self.risk.responsible_role = control.responsible_role.clone().unwrap_or_default();
        }
    }

    pub fn generate_shown_followups(&mut self) -> Result<usize, AppError> {
        let company_id = self.company_id()?;
        let Some(risk_id) = self.risk.selected_risk else {
            return Err(self.note_app(AppError::message("请先选择风险条目")));
        };
        let input = if self.risk.step == RiskStep::Inspections {
            let Some(control_measure_id) = self.risk.selected_control else {
                return Err(self.note_app(AppError::message("请先选择管控措施")));
            };
            FollowupGenerateInput::Inspection {
                risk_id,
                control_measure_id,
            }
        } else {
            FollowupGenerateInput::Control { risk_id }
        };
        self.reload_risk()?;
        let (state, received) = session_pair(&company_id, self.runtime.session().revision);
        let reply = self.candidate_reply_source()?;
        let settings = self.ai_settings();
        let generated = {
            let RiskDesk { db, followup, .. } = &mut self.risk;
            match db.as_ref() {
                Some(db) => followup.generate(
                    db,
                    &state,
                    &received,
                    &settings,
                    &input,
                    None,
                    &mut |_| unreachable!("未传法规范围"),
                    &mut |_settings, prompt| reply.complete(prompt),
                ),
                None => Err(missing_db()),
            }
        }
        .map_err(|error| self.note_err(error))?;
        self.risk.followups_shown = generated.items.iter().map(followup_line).collect();
        self.risk.selected_followup = self
            .risk
            .followups_shown
            .first()
            .map(|item| item.id.clone())
            .unwrap_or_default();
        let count = self.risk.followups_shown.len();
        self.ok(format!("已生成 {count} 条后续候选"));
        Ok(count)
    }

    pub fn select_followup(&mut self, id: &str) {
        self.risk.selected_followup = id.to_string();
    }

    pub fn adopt_selected_followup(&mut self) -> Result<i64, AppError> {
        let company_id = self.company_id()?;
        if self.risk.selected_followup.is_empty() {
            return Err(self.note_app(AppError::message("请先选择后续候选")));
        }
        self.reload_risk()?;
        let (state, received) = session_pair(&company_id, self.runtime.session().revision);
        let candidate_id = self.risk.selected_followup.clone();
        let adopted = {
            let RiskDesk { db, followup, .. } = &mut self.risk;
            match db.as_ref() {
                Some(db) => followup.adopt(db, &state, &received, &candidate_id),
                None => Err(missing_db()),
            }
        }
        .map_err(|error| self.note_err(error))?;
        self.risk
            .followups_shown
            .retain(|item| item.id != candidate_id);
        self.risk.selected_followup.clear();
        if adopted.kind == "control" {
            self.risk.selected_control = Some(adopted.item_id);
        } else {
            self.risk.selected_inspection = Some(adopted.item_id);
        }
        self.refresh_lists()?;
        self.ok("已采纳后续候选");
        Ok(adopted.item_id)
    }

    pub fn save_inspection_form(&mut self) -> Result<i64, AppError> {
        let company_id = self.company_id()?;
        let Some(risk_item_id) = self.risk.selected_risk else {
            return Err(self.note_app(AppError::message("请先选择风险条目")));
        };
        self.reload_risk()?;
        let saved = {
            let db = self.db()?;
            save_inspection_items(
                db,
                &company_id,
                &[InspectionInput {
                    id: None,
                    risk_item_id,
                    company_id: company_id.clone(),
                    frequency: self.risk.frequency.clone(),
                    control_level: self.risk.inspection_level.clone(),
                    content: self.risk.inspection_content.clone(),
                    standard: self.risk.inspection_standard.clone(),
                    method: None,
                    responsible_role: empty_to_none(&self.risk.responsible_role),
                }],
            )
            .map_err(lift)
        }
        .map_err(|error| self.note_app(error))?;
        let id = saved[0].id;
        self.risk.selected_inspection = Some(id);
        self.refresh_lists()?;
        self.ok("已保存排查项");
        Ok(id)
    }

    pub fn update_selected_inspection(&mut self) -> Result<i64, AppError> {
        let company_id = self.company_id()?;
        let Some(id) = self.risk.selected_inspection else {
            return Err(self.note_app(AppError::message("请先选择排查项")));
        };
        let Some(risk_item_id) = self.risk.selected_risk else {
            return Err(self.note_app(AppError::message("请先选择风险条目")));
        };
        self.reload_risk()?;
        let existing = self
            .risk
            .inspections
            .iter()
            .find(|item| item.id == id)
            .cloned()
            .ok_or_else(|| self.note_app(AppError::message("请先选择排查项")))?;
        let saved = {
            let db = self.db()?;
            save_inspection_items(
                db,
                &company_id,
                &[InspectionInput {
                    id: Some(id),
                    risk_item_id,
                    company_id: company_id.clone(),
                    frequency: self.risk.frequency.clone(),
                    control_level: self.risk.inspection_level.clone(),
                    content: self.risk.inspection_content.clone(),
                    standard: self.risk.inspection_standard.clone(),
                    method: existing.method,
                    responsible_role: empty_to_none(&self.risk.responsible_role)
                        .or(existing.responsible_role),
                }],
            )
            .map_err(lift)
        }
        .map_err(|error| self.note_app(error))?;
        self.refresh_lists()?;
        self.ok("已更新排查项");
        Ok(saved[0].id)
    }

    pub fn delete_selected_inspection(&mut self) -> Result<(), AppError> {
        let company_id = self.company_id()?;
        let Some(id) = self.risk.selected_inspection else {
            return Err(self.note_app(AppError::message("请先选择排查项")));
        };
        self.reload_risk()?;
        {
            let db = self.db()?;
            delete_inspection_item(db, &company_id, id).map_err(|error| self.note_err(error))?;
        }
        self.risk.selected_inspection = None;
        self.risk.inspection_content.clear();
        self.risk.inspection_standard.clear();
        self.refresh_lists()?;
        self.ok("已删除排查项");
        Ok(())
    }

    pub fn start_new_inspection(&mut self) {
        self.risk.selected_inspection = None;
        self.risk.inspection_content.clear();
        self.risk.inspection_standard.clear();
        self.risk.frequency = "daily".to_string();
        self.risk.inspection_level = "post".to_string();
    }

    pub fn select_inspection(&mut self, id: i64) {
        self.risk.selected_inspection = Some(id);
        if let Some(item) = self.risk.inspections.iter().find(|item| item.id == id) {
            self.risk.inspection_content = item.content.clone();
            self.risk.inspection_standard = item.standard.clone();
            self.risk.frequency = item.frequency.clone();
            self.risk.inspection_level = item.control_level.clone();
            if let Some(role) = &item.responsible_role {
                self.risk.responsible_role = role.clone();
            }
        }
    }

    pub fn record_risk_inspection(&mut self) -> Result<String, AppError> {
        let company_id = self.company_id()?;
        let Some(inspection_item_id) = self.risk.selected_inspection else {
            return Err(self.note_app(AppError::message("请先选择排查项")));
        };
        let input = parse_record_inspection(&json!({
            "inspectionItemId": inspection_item_id,
            "result": self.risk.inspection_result,
            "inspector": self.risk.inspector,
            "note": self.risk.inspection_note,
        }))
        .map_err(|error| self.note_err(error))?;
        self.reload_risk()?;
        let execution = {
            let db = self.db()?;
            record_inspection(db, &company_id, input, now_ms()).map_err(lift)
        }
        .map_err(|error| self.note_app(error))?;
        self.risk.selected_execution = execution.id.clone();
        self.refresh_lists()?;
        self.ok(if execution.result == "issue" {
            "已记录发现问题"
        } else {
            "已记录排查通过"
        });
        Ok(execution.id)
    }

    pub fn select_execution(&mut self, id: &str) {
        self.risk.selected_execution = id.to_string();
    }

    pub fn create_inspection_remediation(&mut self) -> Result<String, AppError> {
        let company_id = self.company_id()?;
        if self.risk.selected_execution.is_empty() {
            return Err(self.note_app(AppError::message("请先选择发现问题的排查记录")));
        }
        let input = parse_create_remediation(&json!({
            "requestId": uuid::Uuid::new_v4().to_string(),
            "sourceKind": "inspection",
            "sourceId": self.risk.selected_execution,
            "title": self.risk.rem_title,
            "description": self.risk.rem_description,
            "responsiblePerson": self.risk.rem_person,
            "deadline": self.risk.rem_deadline,
            "plan": self.risk.rem_plan,
            "actor": self.risk.rem_actor,
        }))
        .map_err(|error| self.note_err(error))?;
        self.reload_risk()?;
        let order = {
            let db = self.db()?;
            create_remediation(db, &company_id, input, now_ms()).map_err(lift)
        }
        .map_err(|error| self.note_app(error))?;
        self.risk.selected_order = order.id.clone();
        self.refresh_orders()?;
        self.ok("已建立整改单");
        Ok(order.id)
    }

    pub fn select_order(&mut self, id: &str) {
        self.risk.selected_order = id.to_string();
    }

    pub fn selected_order_status(&self) -> Option<&str> {
        self.risk
            .orders
            .iter()
            .find(|order| order.id == self.risk.selected_order)
            .map(|order| order.status.as_str())
    }

    pub fn transition_selected_order(&mut self, action: &str) -> Result<(), AppError> {
        let company_id = self.company_id()?;
        let Some(order) = self
            .risk
            .orders
            .iter()
            .find(|order| order.id == self.risk.selected_order)
        else {
            return Err(self.note_app(AppError::message("请先选择整改单")));
        };
        let input = parse_transition(&json!({
            "id": order.id,
            "expectedRevision": order.revision,
            "action": action,
            "actor": self.risk.rem_actor,
            "note": self.risk.rem_note,
        }))
        .map_err(|error| self.note_err(error))?;
        self.reload_risk()?;
        let updated = {
            let db = self.db()?;
            transition_remediation(db, &company_id, input, now_ms()).map_err(lift)
        }
        .map_err(|error| self.note_app(error))?;
        self.risk.selected_order = updated.id.clone();
        self.refresh_orders()?;
        self.ok(format!("整改状态：{}", order_status_label(&updated.status)));
        Ok(())
    }

    pub fn stage_evidence(&mut self, name: &str, bytes: &[u8]) {
        self.risk.evidence_name = name.to_string();
        self.risk.evidence_bytes = bytes.to_vec();
    }

    pub fn stage_evidence_file(&mut self, path: &Path) -> Result<(), AppError> {
        let name = path
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("附件")
            .to_string();
        let bytes = std::fs::read(path)
            .map_err(|error| self.note_app(AppError::message(error.to_string())))?;
        self.stage_evidence(&name, &bytes);
        Ok(())
    }

    pub fn add_staged_evidence(&mut self) -> Result<(), AppError> {
        let company_id = self.company_id()?;
        let Some(order) = self
            .risk
            .orders
            .iter()
            .find(|order| order.id == self.risk.selected_order)
        else {
            return Err(self.note_app(AppError::message("请先选择整改单")));
        };
        let input = AddRemediationEvidenceInput {
            order_id: order.id.clone(),
            expected_revision: order.revision,
            file_name: self.risk.evidence_name.clone(),
            bytes: self.risk.evidence_bytes.clone(),
            note: self.risk.evidence_note.clone(),
        };
        self.reload_risk()?;
        let updated = {
            let db = self.db()?;
            add_remediation_evidence(db, &company_id, input, now_ms()).map_err(lift)
        }
        .map_err(|error| self.note_app(error))?;
        self.risk.selected_order = updated.id.clone();
        self.refresh_orders()?;
        self.ok("已添加整改附件");
        Ok(())
    }

    pub fn export_risk_pdf(&mut self, path: &Path) -> Result<(), AppError> {
        let company = self.company_for_risk()?;
        self.reload_risk()?;
        let bytes = {
            let db = self.db()?;
            generate_risk_pdf(
                db,
                PdfRequest {
                    company_id: &company.id,
                    session_company_id: &company.id,
                    active_company: Some(ActiveCompany {
                        id: &company.id,
                        name: &company.name,
                    }),
                    now_ms: now_ms(),
                    cancel_reason: None,
                },
            )
            .map_err(lift)
        }
        .map_err(|error| self.note_app(error))?;
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).ok();
        }
        std::fs::write(path, &bytes)
            .map_err(|error| self.note_app(AppError::message(error.to_string())))?;
        self.ok("已导出风险 PDF");
        Ok(())
    }

    pub fn export_risk_excel(&mut self, path: &Path) -> Result<(), AppError> {
        self.export_risk_excel_choice(Some(path))
    }

    pub fn export_inspection_excel(&mut self, path: &Path) -> Result<(), AppError> {
        self.export_inspection_excel_choice(Some(path))
    }

    pub fn export_risk_excel_choice(&mut self, path: Option<&Path>) -> Result<(), AppError> {
        let Some(path) = path else {
            return Ok(());
        };
        let company = self.company_for_risk()?;
        self.reload_risk()?;
        {
            let db = self.db()?;
            write_risk_excel(
                db,
                &company.id,
                &company.id,
                Some(&ActiveCompany {
                    id: &company.id,
                    name: &company.name,
                }),
                "界面导出".to_string(),
                path,
            )
            .map_err(lift)
        }
        .map_err(|error| self.note_app(error))?;
        self.refresh_excel_headers(path, true)?;
        self.ok("已导出风险清单");
        Ok(())
    }

    pub fn export_inspection_excel_choice(&mut self, path: Option<&Path>) -> Result<(), AppError> {
        let Some(path) = path else {
            return Ok(());
        };
        let company = self.company_for_risk()?;
        self.reload_risk()?;
        {
            let db = self.db()?;
            write_inspection_excel(
                db,
                &company.id,
                &company.id,
                Some(&ActiveCompany {
                    id: &company.id,
                    name: &company.name,
                }),
                "界面导出".to_string(),
                path,
            )
            .map_err(lift)
        }
        .map_err(|error| self.note_app(error))?;
        self.refresh_excel_headers(path, false)?;
        self.ok("已导出隐患排查表");
        Ok(())
    }

    pub fn default_risk_excel_name() -> &'static str {
        RISK_EXCEL_FILENAME
    }

    pub fn default_inspection_excel_name() -> &'static str {
        INSPECTION_EXCEL_FILENAME
    }

    fn refresh_excel_headers(&mut self, path: &Path, risk_sheet: bool) -> Result<(), AppError> {
        let book = read_exported_xlsx(path)
            .map_err(lift)
            .map_err(|error| self.note_app(error))?;
        let sheet_name = if risk_sheet {
            vault_risk::RISK_SHEET_NAME
        } else {
            vault_risk::INSPECTION_SHEET_NAME
        };
        self.risk.excel_headers = book
            .iter()
            .find(|sheet| sheet.name == sheet_name)
            .and_then(|sheet| sheet.rows.first())
            .map(|row| row.iter().map(cell_text).collect())
            .unwrap_or_default();
        Ok(())
    }

    pub fn excel_headers(&self) -> &[String] {
        &self.risk.excel_headers
    }

    fn reload_risk(&mut self) -> Result<(), AppError> {
        let company = self.company_for_risk()?;
        let path = self.runtime.db_data_path().ok_or_else(db_not_ready)?;
        let switched = self.risk.loaded_for.as_deref() != Some(company.id.as_str())
            || self.risk.loaded_path.as_deref() != Some(path.as_path());
        if switched || self.risk.db.is_none() {
            let db = match RiskDb::open(&path) {
                Ok(db) => db,
                Err(error) => return Err(self.note_err(error)),
            };
            self.risk.db = Some(db);
            self.risk.candidates = RiskCandidateService::default();
            self.risk.followup = RiskFollowupService::default();
            self.risk.candidates_shown.clear();
            self.risk.followups_shown.clear();
            self.risk.loaded_for = Some(company.id.clone());
            self.risk.loaded_path = Some(path);
            self.load_profile_form(&company.id)?;
        }
        self.refresh_lists()?;
        Ok(())
    }

    fn load_profile_form(&mut self, company_id: &str) -> Result<(), AppError> {
        let profile = {
            let db = self.db()?;
            get_risk_company_profile(db, company_id).map_err(lift)
        }
        .map_err(|error| self.note_app(error))?;
        self.risk.scale = profile.scale.clone();
        self.risk.process_desc = profile.process_desc.clone();
        self.risk.equipment = profile.special_equipment.join("，");
        self.risk.chemicals = profile.chemicals.join("，");
        self.risk.tags = profile.risk_tags.join("，");
        self.risk.profile_line = format!("{} · {}", profile.name, profile.industry);
        Ok(())
    }

    fn refresh_lists(&mut self) -> Result<(), AppError> {
        let company_id = self.company_id()?;
        let activities = self.with_risk_db(|db| list_activities(db, &company_id))?;
        if self
            .risk
            .selected_activity
            .is_some_and(|id| !activities.iter().any(|activity| activity.id == id))
        {
            self.risk.selected_activity = None;
        }
        self.risk.activities = activities;
        let risks = if let Some(activity_id) = self.risk.selected_activity {
            self.with_risk_db(|db| list_risk_items(db, &company_id, activity_id))?
        } else {
            Vec::new()
        };
        if self
            .risk
            .selected_risk
            .is_some_and(|id| !risks.iter().any(|risk| risk.id == id))
        {
            self.risk.selected_risk = None;
        }
        self.risk.risks = risks;
        let controls = if let Some(risk_id) = self.risk.selected_risk {
            self.with_risk_db(|db| list_controls(db, &company_id, risk_id))?
        } else {
            Vec::new()
        };
        if self
            .risk
            .selected_control
            .is_some_and(|id| !controls.iter().any(|control| control.id == id))
        {
            self.risk.selected_control = None;
        }
        self.risk.controls = controls;
        let inspections = if let Some(risk_id) = self.risk.selected_risk {
            self.with_risk_db(|db| list_inspection_items(db, &company_id, risk_id))?
        } else {
            Vec::new()
        };
        if self
            .risk
            .selected_inspection
            .is_some_and(|id| !inspections.iter().any(|item| item.id == id))
        {
            self.risk.selected_inspection = None;
        }
        self.risk.inspections = inspections;
        let executions = {
            let db = self.db()?;
            list_inspection_executions(db, &company_id).map_err(lift)
        }
        .map_err(|error| self.note_app(error))?;
        self.risk.executions = executions;
        self.refresh_orders()?;
        Ok(())
    }

    fn refresh_orders(&mut self) -> Result<(), AppError> {
        let company_id = match self.company_id() {
            Ok(id) => id,
            Err(_) => return Ok(()),
        };
        if self.risk.db.is_none() {
            return Ok(());
        }
        let orders = {
            let db = self.db()?;
            list_remediations(db, &company_id).map_err(lift)
        }
        .map_err(|error| self.note_app(error))?;
        if !self.risk.selected_order.is_empty()
            && !orders
                .iter()
                .any(|order| order.id == self.risk.selected_order)
        {
            self.risk.selected_order.clear();
        }
        self.risk.orders = orders;
        let today = today_local();
        let overdue = {
            let db = self.db()?;
            list_overdue_remediations(db, &company_id, &today).map_err(lift)
        }
        .map_err(|error| self.note_app(error))?;
        let due_soon = {
            let db = self.db()?;
            list_due_soon_remediations(db, &company_id, &today).map_err(lift)
        }
        .map_err(|error| self.note_app(error))?;
        self.risk.overdue_orders = overdue;
        self.risk.due_soon_orders = due_soon;
        Ok(())
    }

    fn parse_form_lec(&mut self) -> Result<(f64, f64, f64), AppError> {
        parse_lec(&self.risk.lec_l, &self.risk.lec_e, &self.risk.lec_c)
            .map_err(|error| self.note_err(error))
    }

    fn ai_settings(&self) -> AiSettings {
        AiSettings {
            api_enabled: self.risk.api_enabled,
            api_base_url: self.risk.api_base_url.clone(),
            api_model: self.risk.api_model.clone(),
            credential: self.risk.credential.clone(),
        }
    }

    fn candidate_reply_source(&mut self) -> Result<CandidateReply, AppError> {
        let pasted = self.risk.model_reply.clone();
        if !pasted.trim().is_empty() {
            return Ok(CandidateReply::Paste(pasted));
        }
        self.ensure_model_settings()
            .map_err(|error| self.note_app(error))?;
        self.apply_saved_ai_to_risk();
        if !self.settings.draft.api_enabled && !self.risk.api_enabled {
            return Err(self.note_app(AppError::message("请先在设置中启用 AI API")));
        }
        Ok(CandidateReply::Http {
            settings: self.settings.draft.clone(),
            transport: self.settings.transport.clone(),
        })
    }

    pub fn generate_risk_step_from_model(&mut self, step: RiskStep) -> Result<(), AppError> {
        let company = self.company_for_risk()?;
        self.reload_risk()?;
        let prompt_company = PromptCompany {
            industry: company.industry.clone(),
            scale: self.risk.scale.clone(),
            process_desc: self.risk.process_desc.clone(),
            special_equipment: split_list(&self.risk.equipment),
            chemicals: split_list(&self.risk.chemicals),
            risk_tags: split_list(&self.risk.tags),
        };
        match step {
            RiskStep::Profile => {
                let prompt = build_step1_prompt(&prompt_company);
                let text = self
                    .complete_configured_model(&prompt)
                    .map_err(|error| self.note_app(error))?;
                let tags = parse_json_array(&text).map_err(|error| self.note_app(error))?;
                let labels: Vec<String> = tags
                    .iter()
                    .filter_map(|item| item.as_str().map(str::to_string))
                    .collect();
                if labels.is_empty() {
                    return Err(self.note_app(AppError::message("模型没有返回风险标签")));
                }
                self.risk.tags = labels.join("，");
                self.save_risk_profile()?;
                self.ok("已用模型生成风险标签");
            }
            RiskStep::Activities => {
                let prompt = build_step2_prompt(&prompt_company);
                let text = self
                    .complete_configured_model(&prompt)
                    .map_err(|error| self.note_app(error))?;
                let items = parse_json_array(&text).map_err(|error| self.note_app(error))?;
                let company_id = company.id.clone();
                let mut inputs = Vec::new();
                for (index, item) in items.iter().enumerate() {
                    let name = item
                        .get("name")
                        .and_then(|value| value.as_str())
                        .unwrap_or("")
                        .trim();
                    if name.is_empty() {
                        continue;
                    }
                    let activity_type = item
                        .get("activityType")
                        .and_then(|value| value.as_str())
                        .unwrap_or("regular");
                    inputs.push(ActivityInput {
                        id: None,
                        company_id: company_id.clone(),
                        name: name.to_string(),
                        activity_type: activity_type.to_string(),
                        sort_order: (self.risk.activities.len() + index + 1) as i64,
                        status: "draft".into(),
                        source: "ai".into(),
                    });
                }
                if inputs.is_empty() {
                    return Err(self.note_app(AppError::message("模型没有返回作业活动")));
                }
                {
                    let db = self.db()?;
                    save_activities(db, &company_id, &inputs)
                        .map_err(|error| self.note_err(error))?;
                }
                self.refresh_lists()?;
                self.ok("已用模型生成作业活动");
            }
            RiskStep::Evaluation => {
                let Some(activity_id) = self.risk.selected_activity else {
                    return Err(self.note_app(AppError::message("请先选择作业活动")));
                };
                let activity = self
                    .risk
                    .activities
                    .iter()
                    .find(|item| item.id == activity_id)
                    .cloned()
                    .ok_or_else(|| self.note_app(AppError::message("请先选择作业活动")))?;
                let prompt =
                    build_step3_prompt(&prompt_company, &activity.name, &activity.activity_type);
                let text = self
                    .complete_configured_model(&prompt)
                    .map_err(|error| self.note_app(error))?;
                let items = parse_json_array(&text).map_err(|error| self.note_app(error))?;
                let company_id = company.id.clone();
                let mut inputs = Vec::new();
                for item in items {
                    let l = item
                        .get("lecL")
                        .and_then(|value| value.as_f64())
                        .unwrap_or(1.0);
                    let e = item
                        .get("lecE")
                        .and_then(|value| value.as_f64())
                        .unwrap_or(1.0);
                    let c = item
                        .get("lecC")
                        .and_then(|value| value.as_f64())
                        .unwrap_or(1.0);
                    let (lec_d, level) = calculate_risk_candidate_lec(l, e, c);
                    inputs.push(RiskItemInput {
                        id: None,
                        activity_id,
                        company_id: company_id.clone(),
                        hazard_source: item
                            .get("hazardSource")
                            .and_then(|value| value.as_str())
                            .unwrap_or("未命名危险源")
                            .to_string(),
                        hazard_category: item
                            .get("hazardCategory")
                            .and_then(|value| value.as_str())
                            .unwrap_or("behavior")
                            .to_string(),
                        accident_type: item
                            .get("accidentType")
                            .and_then(|value| value.as_str())
                            .unwrap_or("其他伤害")
                            .to_string(),
                        eval_method: "lec".into(),
                        lec_l: Some(l),
                        lec_e: Some(e),
                        lec_c: Some(c),
                        lec_d: Some(lec_d),
                        matrix_likelihood: None,
                        matrix_severity: None,
                        matrix_level: None,
                        risk_level: level.as_str().to_string(),
                        legal_basis: item.get("legalBasis").map(|value| value.to_string()),
                        ai_adjusted: 1,
                        adjust_reason: None,
                    });
                }
                if inputs.is_empty() {
                    return Err(self.note_app(AppError::message("模型没有返回风险条目")));
                }
                {
                    let db = self.db()?;
                    save_risk_items(db, &company_id, &inputs)
                        .map_err(|error| self.note_err(error))?;
                }
                self.refresh_lists()?;
                self.ok("已用模型生成风险条目");
            }
            RiskStep::Controls => {
                let Some(risk_id) = self.risk.selected_risk else {
                    return Err(self.note_app(AppError::message("请先选择风险条目")));
                };
                let risk = self
                    .risk
                    .risks
                    .iter()
                    .find(|item| item.id == risk_id)
                    .cloned()
                    .ok_or_else(|| self.note_app(AppError::message("请先选择风险条目")))?;
                let prompt = build_step4_prompt(
                    &prompt_company,
                    &risk.hazard_source,
                    &risk.accident_type,
                    &risk.risk_level,
                    risk.lec_l,
                    risk.lec_e,
                    risk.lec_c,
                    risk.lec_d,
                    &vault_risk::normalize_legal_basis(risk.legal_basis.as_deref()),
                );
                let text = self
                    .complete_configured_model(&prompt)
                    .map_err(|error| self.note_app(error))?;
                let items = parse_json_array(&text).map_err(|error| self.note_app(error))?;
                let company_id = company.id.clone();
                let inputs: Vec<ControlInput> = items
                    .iter()
                    .filter_map(|item| {
                        let content = item.get("content")?.as_str()?.trim();
                        if content.is_empty() {
                            return None;
                        }
                        Some(ControlInput {
                            id: None,
                            risk_item_id: risk_id,
                            hierarchy: item
                                .get("hierarchy")
                                .and_then(|value| value.as_str())
                                .unwrap_or("engineering")
                                .to_string(),
                            control_level: item
                                .get("controlLevel")
                                .and_then(|value| value.as_str())
                                .unwrap_or("workshop")
                                .to_string(),
                            content: content.to_string(),
                            responsible_role: item
                                .get("responsibleRole")
                                .and_then(|value| value.as_str())
                                .map(str::to_string),
                        })
                    })
                    .collect();
                if inputs.is_empty() {
                    return Err(self.note_app(AppError::message("模型没有返回管控措施")));
                }
                {
                    let db = self.db()?;
                    save_controls(db, &company_id, &inputs)
                        .map_err(|error| self.note_err(error))?;
                }
                self.refresh_lists()?;
                self.ok("已用模型生成管控措施");
            }
            RiskStep::Inspections => {
                let Some(risk_id) = self.risk.selected_risk else {
                    return Err(self.note_app(AppError::message("请先选择风险条目")));
                };
                let risk = self
                    .risk
                    .risks
                    .iter()
                    .find(|item| item.id == risk_id)
                    .cloned()
                    .ok_or_else(|| self.note_app(AppError::message("请先选择风险条目")))?;
                let control_rows: Vec<(String, String)> = self
                    .risk
                    .controls
                    .iter()
                    .map(|item| (item.control_level.clone(), item.content.clone()))
                    .collect();
                let controls: Vec<PromptControl> = control_rows
                    .iter()
                    .map(|(level, content)| PromptControl {
                        control_level: level.as_str(),
                        content: content.as_str(),
                    })
                    .collect();
                let prompt = build_step5_prompt(
                    &prompt_company,
                    &risk.hazard_source,
                    &risk.accident_type,
                    &risk.risk_level,
                    &controls,
                );
                let text = self
                    .complete_configured_model(&prompt)
                    .map_err(|error| self.note_app(error))?;
                let items = parse_json_array(&text).map_err(|error| self.note_app(error))?;
                let company_id = company.id.clone();
                let inputs: Vec<InspectionInput> = items
                    .iter()
                    .filter_map(|item| {
                        let content = item.get("content")?.as_str()?.trim();
                        if content.is_empty() {
                            return None;
                        }
                        Some(InspectionInput {
                            id: None,
                            risk_item_id: risk_id,
                            company_id: company_id.clone(),
                            frequency: item
                                .get("frequency")
                                .and_then(|value| value.as_str())
                                .unwrap_or("monthly")
                                .to_string(),
                            control_level: item
                                .get("controlLevel")
                                .and_then(|value| value.as_str())
                                .unwrap_or("workshop")
                                .to_string(),
                            content: content.to_string(),
                            standard: item
                                .get("standard")
                                .and_then(|value| value.as_str())
                                .unwrap_or("符合要求")
                                .to_string(),
                            method: item
                                .get("method")
                                .and_then(|value| value.as_str())
                                .map(str::to_string),
                            responsible_role: item
                                .get("responsibleRole")
                                .and_then(|value| value.as_str())
                                .map(str::to_string),
                        })
                    })
                    .collect();
                if inputs.is_empty() {
                    return Err(self.note_app(AppError::message("模型没有返回排查项")));
                }
                {
                    let db = self.db()?;
                    save_inspection_items(db, &company_id, &inputs)
                        .map_err(|error| self.note_err(error))?;
                }
                self.refresh_lists()?;
                self.ok("已用模型生成排查项");
            }
        }
        Ok(())
    }

    fn company_for_risk(&self) -> Result<vault_session::CompanyInfo, AppError> {
        self.active_company().ok_or_else(db_not_ready)
    }

    fn company_id(&self) -> Result<String, AppError> {
        Ok(self.company_for_risk()?.id)
    }

    fn db(&self) -> Result<&RiskDb, AppError> {
        self.risk.db.as_ref().ok_or_else(db_not_ready)
    }

    fn with_risk_db<T>(
        &mut self,
        work: impl FnOnce(&RiskDb) -> Result<T, vault_risk::AppError>,
    ) -> Result<T, AppError> {
        let result = match self.risk.db.as_ref() {
            Some(db) => work(db),
            None => return Err(self.note_app(db_not_ready())),
        };
        result.map_err(|error| self.note_err(error))
    }

    fn note_err(&mut self, error: vault_risk::AppError) -> AppError {
        self.note_app(lift(error))
    }

    fn note_app(&mut self, error: AppError) -> AppError {
        self.risk.error = Some(error.message.clone());
        self.risk.notice = None;
        error
    }

    fn ok(&mut self, text: impl Into<String>) {
        self.risk.notice = Some(text.into());
        self.risk.error = None;
    }
}

fn db_not_ready() -> AppError {
    AppError::with_code("DB_NOT_READY", "数据库路径未设置，请先调用 setDBPath()")
}

fn missing_db() -> vault_risk::AppError {
    vault_risk::AppError::new("DB_NOT_READY", "数据库路径未设置，请先调用 setDBPath()")
}

fn lift(error: vault_risk::AppError) -> AppError {
    AppError::with_code(error.code, error.message)
}

fn session_pair(company_id: &str, revision: u64) -> (SessionState, vault_risk::CompanySession) {
    let state = SessionState::new(company_id, revision);
    let received = state.current();
    (state, received)
}

fn split_list(value: &str) -> Vec<String> {
    value
        .split(|ch| ch == ',' || ch == '，' || ch == '\n' || ch == '、')
        .map(str::trim)
        .filter(|item| !item.is_empty())
        .map(str::to_string)
        .collect()
}

fn empty_to_none(value: &str) -> Option<String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

fn parse_lec(l: &str, e: &str, c: &str) -> Result<(f64, f64, f64), vault_risk::AppError> {
    let parse = |text: &str| {
        text.trim()
            .parse::<f64>()
            .ok()
            .filter(|number| number.is_finite())
    };
    match (parse(l), parse(e), parse(c)) {
        (Some(l), Some(e), Some(c)) => {
            validate_lec(l, e, c)?;
            Ok((l, e, c))
        }
        _ => validate_lec(f64::NAN, f64::NAN, f64::NAN).map(|_| (0.0, 0.0, 0.0)),
    }
}

pub(crate) fn format_d(number: f64) -> String {
    if number.fract() == 0.0 && number.abs() < 1e15 {
        format!("{}", number as i64)
    } else {
        number.to_string()
    }
}

pub(crate) fn level_label(value: &str) -> &'static str {
    match value {
        "red" => "重大风险",
        "orange" => "较大风险",
        "yellow" => "一般风险",
        "blue" => "低风险",
        _ => "未分级",
    }
}

pub(crate) fn order_status_label(value: &str) -> &'static str {
    match value {
        "open" => "待整改",
        "in_progress" => "整改中",
        "pending_review" => "待复查",
        "closed" => "已关闭",
        _ => "未知状态",
    }
}

pub(crate) fn activity_type_label(value: &str) -> &'static str {
    match value {
        "regular" => "常规作业",
        "unusual" => "非常规作业",
        "emergency" => "紧急作业",
        _ => "作业",
    }
}

pub(crate) fn activity_status_label(value: &str) -> &'static str {
    match value {
        "confirmed" => "已确认",
        _ => "草稿",
    }
}

enum CandidateReply {
    Paste(String),
    Http {
        settings: vault_ai::AppSettings,
        transport: Option<std::sync::Arc<dyn vault_ai::HttpTransport>>,
    },
}

impl CandidateReply {
    fn complete(&self, prompt: &str) -> Result<String, vault_risk::AppError> {
        match self {
            Self::Paste(reply) => Ok(reply.clone()),
            Self::Http {
                settings,
                transport,
            } => crate::model_http::complete_blocking(settings, prompt, transport.clone())
                .map_err(|error| vault_risk::AppError::invalid(error.message)),
        }
    }
}

fn parse_json_array(text: &str) -> Result<Vec<serde_json::Value>, AppError> {
    let trimmed = strip_fence(text);
    let value: serde_json::Value = serde_json::from_str(&trimmed)
        .map_err(|_| AppError::message("模型返回的内容不是有效 JSON"))?;
    value
        .as_array()
        .cloned()
        .ok_or_else(|| AppError::message("模型返回的内容不是 JSON 数组"))
}

fn strip_fence(text: &str) -> String {
    let trimmed = text.trim();
    if let Some(rest) = trimmed.strip_prefix("```") {
        let rest = rest.trim_start_matches("json").trim();
        rest.strip_suffix("```").unwrap_or(rest).trim().to_string()
    } else {
        trimmed.to_string()
    }
}

fn numbered_citations(names: impl IntoIterator<Item = (String, String)>) -> Vec<String> {
    names
        .into_iter()
        .enumerate()
        .map(|(index, (regulation, article))| format!("R{} {regulation} {article}", index + 1))
        .collect()
}

fn followup_line(item: &RiskFollowupCandidate) -> FollowupLine {
    match item {
        RiskFollowupCandidate::Control(item) => FollowupLine {
            id: item.id.clone(),
            kind: "管控措施".to_string(),
            summary: item.content.clone(),
            citations: numbered_citations(item.citations.iter().map(|citation| {
                (
                    citation.regulation_name.clone(),
                    citation.article_number.clone(),
                )
            })),
        },
        RiskFollowupCandidate::Inspection(item) => FollowupLine {
            id: item.id.clone(),
            kind: "排查项".to_string(),
            summary: item.content.clone(),
            citations: numbered_citations(item.citations.iter().map(|citation| {
                (
                    citation.regulation_name.clone(),
                    citation.article_number.clone(),
                )
            })),
        },
    }
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(1_700_000_000_000)
}

fn today_local() -> String {
    chrono::Local::now().format("%Y-%m-%d").to_string()
}

fn cell_text(cell: &Cell) -> String {
    match cell {
        Cell::Empty => String::new(),
        Cell::Text(text) => text.clone(),
        Cell::Int(value) => value.to_string(),
        Cell::Number(value) => format_d(*value),
    }
}
