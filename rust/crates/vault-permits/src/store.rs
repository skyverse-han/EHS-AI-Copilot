use std::path::Path;
use std::sync::Arc;

use rusqlite::types::{Value, ValueRef};
use rusqlite::{params, params_from_iter, Connection, OptionalExtension, Row};
use uuid::Uuid;

use crate::clock::{Clock, SystemClock};
use crate::error::PermitError;
use crate::model::*;
use crate::schema::ensure_schema;
use crate::timeutil::{
    local_day_end, local_day_start, local_parts, require_permit_time, require_update_time,
};

/// 作业许可仓储。打开的是 SQLite 连接，失败时用保存点整笔回滚。
/// 建表先跑迁移 3，再跑生命周期迁移；不把 `schema_version` 写成 13。
pub struct MemoryStore {
    conn: Connection,
    clock: Arc<dyn Clock>,
    fail_next_event: bool,
    tx_depth: u32,
}

impl MemoryStore {
    pub fn new() -> Self {
        Self::with_clock(Arc::new(SystemClock))
    }

    pub fn with_clock(clock: Arc<dyn Clock>) -> Self {
        Self::open_in_memory_with_clock(clock).expect("打开 SQLite 失败")
    }

    pub fn open(path: &Path) -> Result<Self, PermitError> {
        Self::open_with_clock(path, Arc::new(SystemClock))
    }

    pub fn open_with_clock(path: &Path, clock: Arc<dyn Clock>) -> Result<Self, PermitError> {
        let conn = Connection::open(path).map_err(sql_err)?;
        Self::from_connection(conn, clock)
    }

    pub fn open_in_memory_with_clock(clock: Arc<dyn Clock>) -> Result<Self, PermitError> {
        let conn = Connection::open_in_memory().map_err(sql_err)?;
        Self::from_connection(conn, clock)
    }

    fn from_connection(conn: Connection, clock: Arc<dyn Clock>) -> Result<Self, PermitError> {
        ensure_schema(&conn, clock.now_millis())?;
        Ok(Self {
            conn,
            clock,
            fail_next_event: false,
            tx_depth: 0,
        })
    }

    pub fn set_fail_next_event(&mut self, fail: bool) {
        self.fail_next_event = fail;
    }

    pub fn event_count(&self) -> usize {
        self.conn
            .query_row("SELECT COUNT(*) FROM work_permit_events", [], |row| {
                row.get::<_, i64>(0)
            })
            .unwrap_or(0) as usize
    }

    pub fn now_millis(&self) -> i64 {
        self.clock.now_millis()
    }

    fn now(&self) -> i64 {
        self.now_millis()
    }

    fn transaction<T>(
        &mut self,
        f: impl FnOnce(&mut Self) -> Result<T, PermitError>,
    ) -> Result<T, PermitError> {
        self.tx_depth += 1;
        let name = format!("permit_tx_{}", self.tx_depth);
        if let Err(error) = self.conn.execute_batch(&format!("SAVEPOINT {name}")) {
            self.tx_depth -= 1;
            return Err(sql_err(error));
        }
        let result = f(self);
        let released = match &result {
            Ok(_) => self.conn.execute_batch(&format!("RELEASE {name}")),
            Err(_) => self
                .conn
                .execute_batch(&format!("ROLLBACK TO {name}; RELEASE {name}")),
        };
        self.tx_depth -= 1;
        match (result, released) {
            (Ok(value), Ok(())) => Ok(value),
            (Ok(_), Err(error)) => Err(sql_err(error)),
            (Err(error), _) => Err(error),
        }
    }

    pub fn work_types(&self) -> Vec<WorkType> {
        self.query_types("SELECT * FROM work_types ORDER BY category, risk_level DESC, name")
    }

    pub fn work_type(&self, id: &str) -> Option<WorkType> {
        self.conn
            .query_row(
                "SELECT * FROM work_types WHERE id = ?1",
                params![id],
                map_work_type,
            )
            .optional()
            .ok()
            .flatten()
    }

    pub fn create_work_type(
        &mut self,
        name: impl Into<String>,
        category: WorkTypeCategory,
        description: Option<String>,
        risk_level: Option<i64>,
    ) -> Result<WorkType, PermitError> {
        let risk_level = check_risk(risk_level.unwrap_or(1))?;
        let now = self.now();
        let created = WorkType {
            id: new_id(),
            name: name.into(),
            category,
            description: empty_to_none(description),
            risk_level,
            created_at: now,
            updated_at: now,
        };
        self.conn.execute(
            "INSERT INTO work_types (id, name, category, description, risk_level, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![created.id, created.name, created.category.as_str(), created.description, created.risk_level, created.created_at, created.updated_at],
        ).map_err(sql_err)?;
        Ok(created)
    }

    pub fn delete_work_type(&mut self, id: &str) -> Result<(), PermitError> {
        if let Some(existing) = self.work_type(id) {
            if existing.category == WorkTypeCategory::Standard {
                return Err(PermitError::new("不能删除标准作业类型"));
            }
            self.conn
                .execute("DELETE FROM work_types WHERE id = ?1", params![id])
                .map_err(sql_err)?;
        }
        Ok(())
    }

    pub fn create_work_permit(&mut self, data: NewWorkPermit) -> Result<WorkPermit, PermitError> {
        require_permit_time(data.work_start_time)?;
        require_permit_time(data.work_end_time)?;
        let work_type = self
            .work_type(&data.work_type_id)
            .ok_or_else(|| PermitError::new("作业类型不存在"))?;
        let now = self.now();
        let permit = WorkPermit {
            revision: 0,
            events: Vec::new(),
            id: new_id(),
            permit_number: permit_number(now),
            work_type_id: data.work_type_id,
            work_type_name: work_type.name,
            status: WorkPermitStatus::Draft,
            work_location: data.work_location,
            work_start_time: PlanTime::Millis(data.work_start_time),
            work_end_time: PlanTime::Millis(data.work_end_time),
            work_content: data.work_content,
            work_area_description: empty_to_none(data.work_area_description),
            applicant_name: data.applicant_name,
            applicant_department: empty_to_none(data.applicant_department),
            applicant_phone: empty_to_none(data.applicant_phone),
            application_time: now,
            ai_analysis_id: None,
            ai_analysis_time: None,
            ai_report_id: None,
            reviewer_name: None,
            review_time: None,
            review_comments: None,
            review_status: None,
            company_id: data.company_id,
            created_at: now,
            updated_at: now,
            personnel: Vec::new(),
        };
        self.insert_permit(&permit)?;
        Ok(permit)
    }

    pub fn work_permits(&self, filter: &PermitListFilter) -> Vec<WorkPermit> {
        let mut permits = self.load_permits().unwrap_or_default();
        permits.retain(|permit| {
            if let Some(status) = filter.status {
                if permit.status != status {
                    return false;
                }
            }
            if let Some(company) = &filter.company_id {
                if &permit.company_id != company {
                    return false;
                }
            }
            if let Some(start) = filter.start_date {
                match permit.work_start_time.as_millis() {
                    Some(value) if value >= start => {}
                    _ => return false,
                }
            }
            if let Some(end) = filter.end_date {
                match permit.work_end_time.as_millis() {
                    Some(value) if value <= end => {}
                    _ => return false,
                }
            }
            true
        });
        permits.sort_by(|left, right| right.created_at.cmp(&left.created_at));
        permits
    }

    pub fn work_permit(&self, id: &str, company_id: &str) -> Option<WorkPermit> {
        self.load_permit(id, company_id).ok().flatten()
    }

    pub fn update_work_permit(
        &mut self,
        id: &str,
        company_id: &str,
        updates: WorkPermitUpdate,
    ) -> Result<WorkPermit, PermitError> {
        self.transaction(|store| {
            let current = store.require_editable(id, company_id)?;
            store.assert_revision(&current, updates.expected_revision)?;
            let mut clauses: Vec<PermitPatch> = Vec::new();
            if let Some(value) = updates.work_type_id {
                if value != current.work_type_id {
                    let work_type = store
                        .work_type(&value)
                        .ok_or_else(|| PermitError::new("作业类型不存在"))?;
                    clauses.push(PermitPatch::Type {
                        id: value,
                        name: work_type.name,
                    });
                }
            }
            if let Some(value) = updates.work_location {
                if value != current.work_location {
                    clauses.push(PermitPatch::Location(value));
                }
            }
            if let Some(value) = updates.work_start_time {
                let value = require_update_time(value)?;
                if PlanTime::Millis(value) != current.work_start_time {
                    clauses.push(PermitPatch::Start(value));
                }
            }
            if let Some(value) = updates.work_end_time {
                let value = require_update_time(value)?;
                if PlanTime::Millis(value) != current.work_end_time {
                    clauses.push(PermitPatch::End(value));
                }
            }
            if let Some(value) = updates.work_content {
                if value != current.work_content {
                    clauses.push(PermitPatch::Content(value));
                }
            }
            if let Some(value) = updates.work_area_description {
                if current.work_area_description.as_deref() != Some(value.as_str()) {
                    clauses.push(PermitPatch::Area(Some(value)));
                }
            }
            if let Some(value) = updates.applicant_name {
                if value != current.applicant_name {
                    clauses.push(PermitPatch::Applicant(value));
                }
            }
            if let Some(value) = updates.applicant_department {
                if current.applicant_department.as_deref() != Some(value.as_str()) {
                    clauses.push(PermitPatch::Department(Some(value)));
                }
            }
            if let Some(value) = updates.applicant_phone {
                if current.applicant_phone.as_deref() != Some(value.as_str()) {
                    clauses.push(PermitPatch::Phone(Some(value)));
                }
            }
            if clauses.is_empty() {
                return Ok(current);
            }
            let now = store.now();
            store.apply_permit_patches(id, company_id, updates.expected_revision, now, &clauses)?;
            store.require_permit(id, company_id)
        })
    }

    /// 模拟旧库把计划时间写成文本。不提升版本，正式流转时会因时间无效被拒绝。
    pub fn overwrite_plan_times(
        &mut self,
        id: &str,
        company_id: &str,
        start: PlanTime,
        end: PlanTime,
    ) -> Result<(), PermitError> {
        let changed = self.conn.execute(
            "UPDATE work_permits SET work_start_time = ?1, work_end_time = ?2 WHERE id = ?3 AND company_id = ?4",
            params![time_value(&start), time_value(&end), id, company_id],
        ).map_err(sql_err)?;
        if changed != 1 {
            return Err(PermitError::new("当前企业作业申请不存在"));
        }
        Ok(())
    }

    pub fn delete_work_permit(&mut self, id: &str, company_id: &str) -> Result<(), PermitError> {
        self.transaction(|store| {
            let permit = store.require_permit(id, company_id)?;
            if permit.status != WorkPermitStatus::Draft
                || permit
                    .events
                    .iter()
                    .any(|event| event.action != EventAction::Roster)
            {
                return Err(PermitError::new("只能删除从未正式流转的草稿"));
            }
            store
                .conn
                .execute(
                    "DELETE FROM work_permit_events WHERE permit_id = ?1",
                    params![id],
                )
                .map_err(sql_err)?;
            store
                .conn
                .execute(
                    "DELETE FROM work_permits WHERE id = ?1 AND company_id = ?2",
                    params![id, company_id],
                )
                .map_err(sql_err)?;
            Ok(())
        })
    }

    pub fn add_personnel(
        &mut self,
        permit_id: &str,
        company_id: &str,
        data: PersonnelInput,
    ) -> Result<WorkPermitPersonnel, PermitError> {
        self.transaction(|store| {
            let permit = store.require_editable(permit_id, company_id)?;
            let person = store.insert_personnel(permit_id, &data)?;
            store.touch_roster(&permit, "新增人员")?;
            Ok(person)
        })
    }

    pub fn update_personnel(
        &mut self,
        id: &str,
        company_id: &str,
        updates: PersonnelChanges,
    ) -> Result<WorkPermitPersonnel, PermitError> {
        self.transaction(|store| {
            let permit = store.require_editable_person(id, company_id)?;
            let current = store.person(id).expect("person exists");
            let name = updates.name.unwrap_or_else(|| current.name.clone());
            let employee_id = match updates.employee_id {
                Field::Keep => current.employee_id.clone(),
                Field::Set(value) => empty_to_none(Some(value)),
            };
            let phone = match updates.phone {
                Field::Keep => current.phone.clone(),
                Field::Set(value) => empty_to_none(Some(value)),
            };
            let role = updates.role.unwrap_or(current.role);
            if name == current.name
                && employee_id == current.employee_id
                && phone == current.phone
                && role == current.role
            {
                return Ok(current);
            }
            let updated = WorkPermitPersonnel {
                name,
                employee_id,
                phone,
                role,
                ..current
            };
            store.save_person(&updated)?;
            store.touch_roster(&permit, "修改人员")?;
            Ok(updated)
        })
    }

    pub fn delete_personnel(&mut self, id: &str, company_id: &str) -> Result<(), PermitError> {
        self.transaction(|store| {
            let permit = store.require_editable_person(id, company_id)?;
            store
                .conn
                .execute(
                    "DELETE FROM work_permit_personnel WHERE id = ?1",
                    params![id],
                )
                .map_err(sql_err)?;
            store.touch_roster(&permit, "删除人员")?;
            Ok(())
        })
    }

    pub fn add_certificate(
        &mut self,
        personnel_id: &str,
        company_id: &str,
        data: CertificateInput,
    ) -> Result<PersonnelCertificate, PermitError> {
        self.transaction(|store| {
            let permit = store.require_editable_person(personnel_id, company_id)?;
            let certificate = store.insert_certificate(personnel_id, &data)?;
            store.touch_roster(&permit, "新增资质证书")?;
            Ok(certificate)
        })
    }

    pub fn update_certificate(
        &mut self,
        id: &str,
        company_id: &str,
        updates: CertificateChanges,
    ) -> Result<PersonnelCertificate, PermitError> {
        self.transaction(|store| {
            let permit = store.require_editable_certificate(id, company_id)?;
            let current = store.certificate(id).expect("certificate");
            let certificate_type = updates
                .certificate_type
                .unwrap_or_else(|| current.certificate_type.clone());
            let certificate_number = match updates.certificate_number {
                Field::Keep => current.certificate_number.clone(),
                Field::Set(value) => empty_to_none(Some(value)),
            };
            let issue_date = match updates.issue_date {
                Field::Keep => current.issue_date,
                Field::Set(value) => value,
            };
            let expiry_date = match updates.expiry_date {
                Field::Keep => current.expiry_date,
                Field::Set(value) => value,
            };
            let issuing_authority = match updates.issuing_authority {
                Field::Keep => current.issuing_authority.clone(),
                Field::Set(value) => empty_to_none(Some(value)),
            };
            if certificate_type == current.certificate_type
                && certificate_number == current.certificate_number
                && issue_date == current.issue_date
                && expiry_date == current.expiry_date
                && issuing_authority == current.issuing_authority
            {
                return Ok(current);
            }
            let now = store.now();
            let mut updated = current;
            updated.certificate_type = certificate_type;
            updated.certificate_number = certificate_number;
            updated.issue_date = issue_date;
            updated.expiry_date = expiry_date;
            updated.issuing_authority = issuing_authority;
            updated.is_valid = certificate_is_current(updated.issue_date, updated.expiry_date, now);
            updated.updated_at = now;
            store.save_certificate(&updated)?;
            store.touch_roster(&permit, "修改资质证书")?;
            Ok(updated)
        })
    }

    pub fn delete_certificate(&mut self, id: &str, company_id: &str) -> Result<(), PermitError> {
        self.transaction(|store| {
            let permit = store.require_editable_certificate(id, company_id)?;
            store
                .conn
                .execute(
                    "DELETE FROM personnel_certificates WHERE id = ?1",
                    params![id],
                )
                .map_err(sql_err)?;
            store.touch_roster(&permit, "删除资质证书")?;
            Ok(())
        })
    }

    /// 模拟直接改库里的发证日和到期日，用来确认已提交的许可仍会重新校验。
    pub fn force_certificate_dates_for_test(
        &mut self,
        id: &str,
        issue_date: Option<i64>,
        expiry_date: Option<i64>,
    ) {
        let _ = self.conn.execute(
            "UPDATE personnel_certificates SET issue_date = ?1, expiry_date = ?2 WHERE id = ?3",
            params![issue_date, expiry_date, id],
        );
    }

    /// 直接改有效标志，用来确认资质判断不看这个历史列。
    pub fn force_certificate_valid_flag(
        &mut self,
        id: &str,
        is_valid: bool,
    ) -> Result<(), PermitError> {
        let changed = self
            .conn
            .execute(
                "UPDATE personnel_certificates SET is_valid = ?1 WHERE id = ?2",
                params![i64::from(is_valid), id],
            )
            .map_err(sql_err)?;
        if changed != 1 {
            return Err(PermitError::new("当前企业资质证书不存在"));
        }
        Ok(())
    }

    pub fn validate_certificates(
        &self,
        permit_id: &str,
        company_id: &str,
    ) -> Result<WorkPermitQualification, PermitError> {
        Ok(assess_qualifications(
            &self.require_permit(permit_id, company_id)?,
        ))
    }

    pub fn transition(
        &mut self,
        company_id: &str,
        input: LifecycleInput,
    ) -> Result<WorkPermit, PermitError> {
        self.transaction(|store| {
            let permit = store.require_permit(&input.id, company_id)?;
            store.assert_revision(&permit, input.expected_revision)?;
            let actor = input.actor.trim().to_string();
            let note = input.note.trim().to_string();
            if actor.is_empty() || note.is_empty() {
                return Err(PermitError::new("请填写操作人和说明"));
            }
            let (from, to) = lifecycle_route(input.action);
            if !from.contains(&permit.status) {
                return Err(PermitError::new("当前状态不允许该操作"));
            }
            let mut qualification = None;
            if matches!(input.action, WorkPermitAction::Submit | WorkPermitAction::Approve | WorkPermitAction::Start | WorkPermitAction::Resume) {
                if !filled(&permit.work_type_id) || !filled(&permit.work_location) || !filled(&permit.work_content) || !filled(&permit.applicant_name) {
                    return Err(PermitError::new("请填写作业类型、地点、内容和申请人"));
                }
                let assessed = assess_qualifications(&permit);
                if !assessed.valid {
                    return Err(PermitError::new(assessed.issues.join("；")));
                }
                qualification = Some(assessed);
            }
            let now = store.now();
            if matches!(input.action, WorkPermitAction::Start | WorkPermitAction::Resume) {
                if let (Some(start), Some(end)) = (permit.work_start_time.as_millis(), permit.work_end_time.as_millis()) {
                    if now < start || now > end {
                        return Err(PermitError::new("当前时刻不在计划作业期间内"));
                    }
                }
            }
            let is_review = matches!(input.action, WorkPermitAction::Approve | WorkPermitAction::Reject);
            let clear_review = input.action == WorkPermitAction::Submit;
            let reviewer_name = if clear_review { None } else if is_review { Some(actor.clone()) } else { permit.reviewer_name.clone() };
            let review_time = if clear_review { None } else if is_review { Some(now) } else { permit.review_time };
            let review_comments = if clear_review { None } else if is_review { Some(note.clone()) } else { permit.review_comments.clone() };
            let review_status = if clear_review { None } else if is_review { Some(to.as_str().to_string()) } else { permit.review_status.clone() };
            let changed = store.conn.execute(
                "UPDATE work_permits SET status = ?1, revision = revision + 1, updated_at = ?2, reviewer_name = ?3, review_time = ?4, review_comments = ?5, review_status = ?6 WHERE id = ?7 AND company_id = ?8 AND revision = ?9",
                params![to.as_str(), now, reviewer_name, review_time, review_comments, review_status, permit.id, company_id, input.expected_revision],
            ).map_err(sql_err)?;
            if changed != 1 {
                return Err(PermitError::new("申请已变更，请刷新后重试"));
            }
            store.insert_event(WorkPermitEvent {
                id: new_id(),
                permit_id: permit.id.clone(),
                actor,
                action: EventAction::Lifecycle(input.action),
                from_status: permit.status,
                to_status: to,
                note,
                created_at: now,
                qualification_snapshot: qualification,
            })?;
            Ok(store.require_permit(&permit.id, company_id)?)
        })
    }

    pub fn import_personnel_rows(
        &mut self,
        company_id: &str,
        permit_id: &str,
        expected_revision: i64,
        rows: &[PersonnelImportRow],
    ) -> Result<PersonnelImportStats, PermitError> {
        self.transaction(|store| {
            let permit = store.require_editable(permit_id, company_id)?;
            if permit.revision != expected_revision {
                return Err(PermitError::new("人员数据已变更，请重新导入"));
            }
            let mut stats = PersonnelImportStats::default();
            let mut index: Vec<(String, Option<String>)> = Vec::new();
            for person in &permit.personnel {
                let key = personnel_key(
                    person.employee_id.as_deref(),
                    &person.name,
                    person.phone.as_deref(),
                    person.role,
                );
                if let Some(existing) = index.iter_mut().find(|(saved, _)| saved == &key) {
                    existing.1 = None;
                } else {
                    index.push((key, Some(person.id.clone())));
                }
            }
            for (row_index, row) in rows.iter().enumerate() {
                let line = format!("第{}行", row.row_number.unwrap_or(row_index as u32 + 2));
                let key = personnel_key(
                    row.employee_id.as_deref(),
                    &row.name,
                    row.phone.as_deref(),
                    row.role,
                );
                let slot = index
                    .iter()
                    .find(|(saved, _)| saved == &key)
                    .map(|(_, id)| id.clone());
                let person_id = if let Some(slot) = slot {
                    let Some(person_id) = slot else {
                        return Err(PermitError::new(format!(
                            "{line}工号或姓名、电话和角色对应多条已有人员记录"
                        )));
                    };
                    let person = store.person(&person_id).expect("person");
                    if person.name != row.name
                        || person.role != row.role
                        || blank(&person.phone) != blank(&row.phone)
                    {
                        return Err(PermitError::new(format!(
                            "{line}姓名、角色或电话与已有工号记录冲突"
                        )));
                    }
                    stats.skipped_duplicates += 1;
                    person_id
                } else {
                    let person = store.insert_personnel(
                        permit_id,
                        &PersonnelInput {
                            name: row.name.clone(),
                            employee_id: row.employee_id.clone(),
                            phone: row.phone.clone(),
                            role: row.role,
                        },
                    )?;
                    index.push((key, Some(person.id.clone())));
                    stats.added_personnel += 1;
                    person.id
                };
                for certificate in &row.certificates {
                    let wanted = certificate_key(
                        &certificate.certificate_type,
                        certificate.certificate_number.as_deref(),
                    );
                    let existing: Vec<PersonnelCertificate> = store
                        .person(&person_id)
                        .expect("person")
                        .certificates
                        .into_iter()
                        .filter(|item| {
                            certificate_key(
                                &item.certificate_type,
                                item.certificate_number.as_deref(),
                            ) == wanted
                        })
                        .collect();
                    if !existing.is_empty() {
                        let same = existing.iter().all(|item| {
                            same_certificate_day(item.issue_date, certificate.issue_date)
                                && same_certificate_day(item.expiry_date, certificate.expiry_date)
                                && blank(&item.issuing_authority)
                                    == blank(&certificate.issuing_authority)
                        });
                        if !same {
                            return Err(PermitError::new(format!(
                                "{line}证书发证日期、到期日期或发证机关与已有证书冲突"
                            )));
                        }
                        stats.skipped_duplicates += 1;
                    } else {
                        store.insert_certificate(&person_id, certificate)?;
                        stats.added_certificates += 1;
                    }
                }
            }
            if stats.added_personnel > 0 || stats.added_certificates > 0 {
                let current = store.require_permit(permit_id, company_id)?;
                store.touch_roster(&current, "Excel导入人员及资质")?;
            }
            Ok(stats)
        })
    }

    pub fn personnel_snapshot(
        &self,
        company_id: &str,
        permit_id: &str,
    ) -> Result<WorkPermit, PermitError> {
        self.require_permit(permit_id, company_id)
    }

    pub fn save_ai_report(
        &mut self,
        company_id: &str,
        data: NewAiReport,
    ) -> Result<AiAnalysisReport, PermitError> {
        self.require_permit(&data.work_permit_id, company_id)?;
        let report = AiAnalysisReport {
            id: new_id(),
            work_permit_id: data.work_permit_id,
            report_type: data.report_type,
            weather_analysis: data.weather_analysis,
            cross_work_analysis: data.cross_work_analysis,
            personnel_analysis: data.personnel_analysis,
            equipment_analysis: data.equipment_analysis,
            overall_risk_score: data.overall_risk_score,
            risk_level: data.risk_level,
            report_content: data.report_content,
            recommendations: data.recommendations,
            ai_model_used: data.ai_model_used,
            analysis_duration: data.analysis_duration,
            created_at: self.now(),
        };
        self.insert_report(&report)?;
        Ok(report)
    }

    pub fn ai_report(&self, id: &str, company_id: &str) -> Option<AiAnalysisReport> {
        self.conn.query_row(
            "SELECT r.* FROM ai_analysis_reports r JOIN work_permits p ON p.id = r.work_permit_id WHERE r.id = ?1 AND p.company_id = ?2",
            params![id, company_id],
            map_report,
        ).optional().ok().flatten()
    }

    /// 只返回当前企业许可下的历史分析报告，按创建时间从新到旧。
    pub fn ai_reports(&self, company_id: &str) -> Result<Vec<AiAnalysisReport>, PermitError> {
        if company_id.is_empty() {
            return Err(PermitError::new("请先选择企业"));
        }
        let mut stmt = self
            .conn
            .prepare(
                "SELECT r.* FROM ai_analysis_reports r JOIN work_permits p ON p.id = r.work_permit_id WHERE p.company_id = ?1 ORDER BY r.created_at DESC",
            )
            .map_err(sql_err)?;
        let rows = stmt
            .query_map(params![company_id], map_report)
            .map_err(sql_err)?;
        Ok(rows.flatten().collect())
    }

    pub fn ai_reports_for_permit(
        &self,
        permit_id: &str,
        company_id: &str,
    ) -> Result<Vec<AiAnalysisReport>, PermitError> {
        self.require_permit(permit_id, company_id)?;
        let mut stmt = self
            .conn
            .prepare(
                "SELECT r.* FROM ai_analysis_reports r JOIN work_permits p ON p.id = r.work_permit_id WHERE r.work_permit_id = ?1 AND p.company_id = ?2 ORDER BY r.created_at DESC",
            )
            .map_err(sql_err)?;
        let rows = stmt
            .query_map(params![permit_id, company_id], map_report)
            .map_err(sql_err)?;
        Ok(rows.flatten().collect())
    }

    /// 原 `triggerAiAnalysis`：校验申请 ID 后返回 `FEATURE_UNAVAILABLE`，不改许可状态。
    pub fn trigger_ai_analysis(
        &self,
        permit_id: &str,
        company_id: &str,
    ) -> Result<(), PermitError> {
        if permit_id.trim().is_empty() {
            return Err(PermitError::invalid_params("作业申请 ID 不能为空"));
        }
        self.require_permit(permit_id, company_id)?;
        Err(PermitError::feature_unavailable(
            "危险作业 AI 分析功能尚未实现",
        ))
    }

    pub fn create_zone(&mut self, zone: FactoryZone) -> FactoryZone {
        let _ = self.insert_zone(&zone);
        zone
    }

    pub fn zones(&self) -> Vec<FactoryZone> {
        self.query_zones()
    }

    pub fn zone(&self, id: &str) -> Option<FactoryZone> {
        self.conn
            .query_row(
                "SELECT * FROM factory_zones WHERE id = ?1",
                params![id],
                map_zone,
            )
            .optional()
            .ok()
            .flatten()
    }

    pub fn update_zone(
        &mut self,
        id: &str,
        updates: ZoneUpdate,
    ) -> Result<FactoryZone, PermitError> {
        let now = self.now();
        let mut zone = self
            .zone(id)
            .ok_or_else(|| PermitError::new("区域不存在"))?;
        if let Some(value) = updates.zone_name {
            zone.zone_name = value;
        }
        if let Some(value) = updates.zone_type {
            zone.zone_type = empty_to_none(Some(value));
        }
        if let Some(value) = updates.parent_zone_id {
            zone.parent_zone_id = empty_to_none(Some(value));
        }
        if let Some(value) = updates.boundary_data {
            zone.boundary_data = if value.is_null() { None } else { Some(value) };
        }
        if let Some(value) = updates.risk_level {
            zone.risk_level = value;
        }
        if let Some(value) = updates.description {
            zone.description = empty_to_none(Some(value));
        }
        zone.updated_at = now;
        self.save_zone(&zone)?;
        Ok(zone)
    }

    pub fn import_image_annotation(
        &mut self,
        annotation_json: &str,
        base_zone_id: Option<&str>,
    ) -> Result<Vec<FactoryZone>, PermitError> {
        let annotation = crate::factory_map::parse_image_annotation(annotation_json)?;
        let drafts = crate::factory_map::convert_image_annotation_to_zones(&annotation, base_zone_id);
        self.transaction(|store| {
            let now = store.now();
            let mut created = Vec::new();
            for draft in drafts {
                let zone = FactoryZone {
                    id: new_id(),
                    zone_name: draft.zone_name,
                    zone_type: empty_to_none(Some(draft.zone_type)),
                    parent_zone_id: draft.parent_zone_id,
                    boundary_data: draft.boundary_data,
                    risk_level: draft.risk_level,
                    description: empty_to_none(Some(draft.description)),
                    created_at: now,
                    updated_at: now,
                };
                store.insert_zone(&zone)?;
                created.push(zone);
            }
            Ok(created)
        })
    }

    pub fn export_factory_map_json(&self) -> String {
        crate::factory_map::export_factory_zones(&self.zones(), self.now())
    }

    pub fn write_factory_map(&self, path: &Path) -> Result<(), PermitError> {
        crate::factory_map::write_factory_map(path, &self.zones(), self.now())
    }

    pub fn delete_zone(&mut self, id: &str) -> Result<(), PermitError> {
        let children: i64 = self
            .conn
            .query_row(
                "SELECT COUNT(*) FROM factory_zones WHERE parent_zone_id = ?1",
                params![id],
                |row| row.get(0),
            )
            .unwrap_or(0);
        if children > 0 {
            return Err(PermitError::new("请先删除子区域"));
        }
        let equipment: i64 = self
            .conn
            .query_row(
                "SELECT COUNT(*) FROM equipment_assets WHERE location_zone_id = ?1",
                params![id],
                |row| row.get(0),
            )
            .unwrap_or(0);
        if equipment > 0 {
            return Err(PermitError::new("该区域下还有设备，请先移除设备"));
        }
        self.conn
            .execute("DELETE FROM factory_zones WHERE id = ?1", params![id])
            .map_err(sql_err)?;
        Ok(())
    }

    pub fn equipment(&self) -> Vec<EquipmentAsset> {
        self.query_equipment()
    }

    pub fn create_equipment(&mut self, data: NewEquipment) -> EquipmentAsset {
        let now = self.now();
        let asset = EquipmentAsset {
            id: new_id(),
            equipment_name: data.equipment_name,
            equipment_code: empty_to_none(data.equipment_code),
            equipment_type: empty_to_none(data.equipment_type),
            location_zone_id: empty_to_none(data.location_zone_id),
            status: data.status.unwrap_or(EquipmentStatus::Normal),
            last_maintenance_date: nonzero(data.last_maintenance_date),
            next_maintenance_date: nonzero(data.next_maintenance_date),
            description: empty_to_none(data.description),
            created_at: now,
            updated_at: now,
        };
        self.insert_equipment(&asset).expect("写入设备失败");
        asset
    }

    pub fn update_equipment(
        &mut self,
        id: &str,
        updates: EquipmentUpdate,
    ) -> Result<EquipmentAsset, PermitError> {
        let now = self.now();
        let mut asset = self
            .equipment_by_id(id)
            .ok_or_else(|| PermitError::new("设备不存在"))?;
        if let Some(value) = updates.equipment_name {
            asset.equipment_name = value;
        }
        if let Some(value) = updates.equipment_code {
            asset.equipment_code = empty_to_none(Some(value));
        }
        if let Some(value) = updates.equipment_type {
            asset.equipment_type = empty_to_none(Some(value));
        }
        if let Some(value) = updates.location_zone_id {
            asset.location_zone_id = empty_to_none(Some(value));
        }
        if let Some(value) = updates.status {
            asset.status = value;
        }
        if let Some(value) = updates.last_maintenance_date {
            asset.last_maintenance_date = nonzero(Some(value));
        }
        if let Some(value) = updates.next_maintenance_date {
            asset.next_maintenance_date = nonzero(Some(value));
        }
        if let Some(value) = updates.description {
            asset.description = Some(value);
        }
        asset.updated_at = now;
        self.save_equipment(&asset)?;
        Ok(asset)
    }

    pub fn delete_equipment(&mut self, id: &str) -> Result<(), PermitError> {
        self.conn
            .execute("DELETE FROM equipment_assets WHERE id = ?1", params![id])
            .map_err(sql_err)?;
        Ok(())
    }

    fn present(&self, permit: &WorkPermit) -> WorkPermit {
        let mut presented = permit.clone();
        presented.personnel.sort_by(|left, right| {
            left.role
                .as_str()
                .cmp(right.role.as_str())
                .then(left.name.cmp(&right.name))
        });
        presented
    }

    fn require_permit(&self, id: &str, company_id: &str) -> Result<WorkPermit, PermitError> {
        if company_id.is_empty() {
            return Err(PermitError::new("请先选择企业"));
        }
        self.work_permit(id, company_id)
            .ok_or_else(|| PermitError::new("当前企业作业申请不存在"))
    }

    fn require_editable(&self, id: &str, company_id: &str) -> Result<WorkPermit, PermitError> {
        let permit = self.require_permit(id, company_id)?;
        if permit.status != WorkPermitStatus::Draft && permit.status != WorkPermitStatus::Rejected {
            return Err(PermitError::new("只有草稿和驳回的申请可修改"));
        }
        Ok(permit)
    }

    fn assert_revision(&self, permit: &WorkPermit, expected: i64) -> Result<(), PermitError> {
        if expected != permit.revision {
            Err(PermitError::new("申请已变更，请刷新后重试"))
        } else {
            Ok(())
        }
    }

    fn require_editable_person(
        &self,
        person_id: &str,
        company_id: &str,
    ) -> Result<WorkPermit, PermitError> {
        let permit_id: String = self.conn.query_row(
            "SELECT p.id FROM work_permit_personnel person JOIN work_permits p ON p.id = person.work_permit_id WHERE person.id = ?1 AND p.company_id = ?2",
            params![person_id, company_id],
            |row| row.get(0),
        ).optional().map_err(sql_err)?.ok_or_else(|| PermitError::new("当前企业作业人员不存在"))?;
        self.require_editable(&permit_id, company_id)
    }

    fn require_editable_certificate(
        &self,
        certificate_id: &str,
        company_id: &str,
    ) -> Result<WorkPermit, PermitError> {
        let permit_id: String = self.conn.query_row(
            "SELECT p.id FROM personnel_certificates c JOIN work_permit_personnel person ON person.id = c.personnel_id JOIN work_permits p ON p.id = person.work_permit_id WHERE c.id = ?1 AND p.company_id = ?2",
            params![certificate_id, company_id],
            |row| row.get(0),
        ).optional().map_err(sql_err)?.ok_or_else(|| PermitError::new("当前企业资质证书不存在"))?;
        self.require_editable(&permit_id, company_id)
    }

    fn person(&self, id: &str) -> Option<WorkPermitPersonnel> {
        let mut person = self
            .conn
            .query_row(
                "SELECT * FROM work_permit_personnel WHERE id = ?1",
                params![id],
                map_person,
            )
            .optional()
            .ok()
            .flatten()?;
        person.certificates = self.load_certificates(&person.id).unwrap_or_default();
        Some(person)
    }

    fn certificate(&self, id: &str) -> Option<PersonnelCertificate> {
        self.conn
            .query_row(
                "SELECT * FROM personnel_certificates WHERE id = ?1",
                params![id],
                map_certificate,
            )
            .optional()
            .ok()
            .flatten()
    }

    fn insert_personnel(
        &mut self,
        permit_id: &str,
        data: &PersonnelInput,
    ) -> Result<WorkPermitPersonnel, PermitError> {
        let person = WorkPermitPersonnel {
            id: new_id(),
            work_permit_id: permit_id.to_string(),
            name: data.name.clone(),
            employee_id: empty_to_none(data.employee_id.clone()),
            phone: empty_to_none(data.phone.clone()),
            role: data.role,
            created_at: self.now(),
            certificates: Vec::new(),
        };
        self.save_person(&person)?;
        Ok(person)
    }

    fn insert_certificate(
        &mut self,
        personnel_id: &str,
        data: &CertificateInput,
    ) -> Result<PersonnelCertificate, PermitError> {
        let now = self.now();
        let certificate = PersonnelCertificate {
            id: new_id(),
            personnel_id: personnel_id.to_string(),
            certificate_type: data.certificate_type.clone(),
            certificate_number: empty_to_none(data.certificate_number.clone()),
            issue_date: data.issue_date,
            expiry_date: data.expiry_date,
            issuing_authority: empty_to_none(data.issuing_authority.clone()),
            is_valid: certificate_is_current(data.issue_date, data.expiry_date, now),
            created_at: now,
            updated_at: now,
        };
        self.save_certificate(&certificate)?;
        Ok(certificate)
    }

    fn insert_event(&mut self, event: WorkPermitEvent) -> Result<(), PermitError> {
        if self.fail_next_event {
            self.fail_next_event = false;
            return Err(PermitError::new("test event failure"));
        }
        let snapshot = event
            .qualification_snapshot
            .as_ref()
            .and_then(|item| serde_json::to_string(item).ok());
        self.conn.execute(
            "INSERT INTO work_permit_events (id, permit_id, actor, action, from_status, to_status, note, created_at, qualification_snapshot) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![event.id, event.permit_id, event.actor, event.action.as_str(), event.from_status.as_str(), event.to_status.as_str(), event.note, event.created_at, snapshot],
        ).map_err(sql_err)?;
        Ok(())
    }

    fn touch_roster(&mut self, permit: &WorkPermit, note: &str) -> Result<(), PermitError> {
        let now = self.now();
        self.conn.execute(
            "UPDATE work_permits SET revision = revision + 1, updated_at = ?1 WHERE id = ?2 AND company_id = ?3",
            params![now, permit.id, permit.company_id],
        ).map_err(sql_err)?;
        self.insert_event(WorkPermitEvent {
            id: new_id(),
            permit_id: permit.id.clone(),
            actor: "本机操作人".to_string(),
            action: EventAction::Roster,
            from_status: permit.status,
            to_status: permit.status,
            note: note.to_string(),
            created_at: now,
            qualification_snapshot: None,
        })
    }
}

impl MemoryStore {
    fn query_types(&self, sql: &str) -> Vec<WorkType> {
        let mut stmt = match self.conn.prepare(sql) {
            Ok(stmt) => stmt,
            Err(_) => return Vec::new(),
        };
        stmt.query_map([], map_work_type)
            .ok()
            .map(|rows| rows.flatten().collect())
            .unwrap_or_default()
    }

    fn load_permits(&self) -> Result<Vec<WorkPermit>, PermitError> {
        let ids: Vec<(String, String)> = {
            let mut stmt = self
                .conn
                .prepare("SELECT id, company_id FROM work_permits ORDER BY created_at DESC")
                .map_err(sql_err)?;
            let rows = stmt
                .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
                .map_err(sql_err)?;
            rows.collect::<Result<Vec<_>, _>>().map_err(sql_err)?
        };
        let mut permits = Vec::new();
        for (id, company_id) in ids {
            if let Some(permit) = self.load_permit(&id, &company_id)? {
                permits.push(permit);
            }
        }
        Ok(permits)
    }

    fn load_permit(&self, id: &str, company_id: &str) -> Result<Option<WorkPermit>, PermitError> {
        let permit = self
            .conn
            .query_row(
                "SELECT * FROM work_permits WHERE id = ?1 AND company_id = ?2",
                params![id, company_id],
                map_permit,
            )
            .optional()
            .map_err(sql_err)?;
        let Some(mut permit) = permit else {
            return Ok(None);
        };
        permit.events = self.load_events(&permit.id)?;
        permit.personnel = self.load_personnel(&permit.id)?;
        Ok(Some(self.present(&permit)))
    }

    fn load_events(&self, permit_id: &str) -> Result<Vec<WorkPermitEvent>, PermitError> {
        let mut stmt = self
            .conn
            .prepare("SELECT * FROM work_permit_events WHERE permit_id = ?1 ORDER BY rowid")
            .map_err(sql_err)?;
        let rows = stmt
            .query_map(params![permit_id], map_event)
            .map_err(sql_err)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(sql_err)
    }

    fn load_personnel(&self, permit_id: &str) -> Result<Vec<WorkPermitPersonnel>, PermitError> {
        let mut people = {
            let mut stmt = self.conn.prepare("SELECT * FROM work_permit_personnel WHERE work_permit_id = ?1 ORDER BY role, name").map_err(sql_err)?;
            let rows = stmt
                .query_map(params![permit_id], map_person)
                .map_err(sql_err)?;
            rows.collect::<Result<Vec<_>, _>>().map_err(sql_err)?
        };
        for person in &mut people {
            person.certificates = self.load_certificates(&person.id)?;
        }
        Ok(people)
    }

    fn load_certificates(
        &self,
        personnel_id: &str,
    ) -> Result<Vec<PersonnelCertificate>, PermitError> {
        let mut stmt = self
            .conn
            .prepare("SELECT * FROM personnel_certificates WHERE personnel_id = ?1 ORDER BY rowid")
            .map_err(sql_err)?;
        let rows = stmt
            .query_map(params![personnel_id], map_certificate)
            .map_err(sql_err)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(sql_err)
    }

    fn insert_permit(&self, permit: &WorkPermit) -> Result<(), PermitError> {
        self.conn.execute(
            "INSERT INTO work_permits (
                id, permit_number, work_type_id, work_type_name, status, work_location, work_start_time, work_end_time,
                work_content, work_area_description, applicant_name, applicant_department, applicant_phone, application_time,
                ai_analysis_id, ai_analysis_time, ai_report_id, reviewer_name, review_time, review_comments, review_status,
                company_id, created_at, updated_at, revision
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25)",
            params![
                permit.id, permit.permit_number, permit.work_type_id, permit.work_type_name, permit.status.as_str(),
                permit.work_location, time_value(&permit.work_start_time), time_value(&permit.work_end_time), permit.work_content,
                permit.work_area_description, permit.applicant_name, permit.applicant_department, permit.applicant_phone, permit.application_time,
                permit.ai_analysis_id, permit.ai_analysis_time, permit.ai_report_id, permit.reviewer_name, permit.review_time,
                permit.review_comments, permit.review_status, permit.company_id, permit.created_at, permit.updated_at, permit.revision
            ],
        ).map_err(sql_err)?;
        Ok(())
    }

    fn apply_permit_patches(
        &self,
        id: &str,
        company_id: &str,
        expected: i64,
        now: i64,
        patches: &[PermitPatch],
    ) -> Result<(), PermitError> {
        let mut sets = vec![
            "revision = revision + 1".to_string(),
            "updated_at = ?".to_string(),
        ];
        let mut values = vec![Value::Integer(now)];
        for patch in patches {
            match patch {
                PermitPatch::Type { id, name } => {
                    sets.push("work_type_id = ?".to_string());
                    values.push(Value::Text(id.clone()));
                    sets.push("work_type_name = ?".to_string());
                    values.push(Value::Text(name.clone()));
                }
                PermitPatch::Location(value) => {
                    sets.push("work_location = ?".to_string());
                    values.push(Value::Text(value.clone()));
                }
                PermitPatch::Start(value) => {
                    sets.push("work_start_time = ?".to_string());
                    values.push(Value::Integer(*value));
                }
                PermitPatch::End(value) => {
                    sets.push("work_end_time = ?".to_string());
                    values.push(Value::Integer(*value));
                }
                PermitPatch::Content(value) => {
                    sets.push("work_content = ?".to_string());
                    values.push(Value::Text(value.clone()));
                }
                PermitPatch::Area(value) => {
                    sets.push("work_area_description = ?".to_string());
                    values.push(opt_text(value.clone()));
                }
                PermitPatch::Applicant(value) => {
                    sets.push("applicant_name = ?".to_string());
                    values.push(Value::Text(value.clone()));
                }
                PermitPatch::Department(value) => {
                    sets.push("applicant_department = ?".to_string());
                    values.push(opt_text(value.clone()));
                }
                PermitPatch::Phone(value) => {
                    sets.push("applicant_phone = ?".to_string());
                    values.push(opt_text(value.clone()));
                }
            }
        }
        values.push(Value::Text(id.to_string()));
        values.push(Value::Text(company_id.to_string()));
        values.push(Value::Integer(expected));
        let sql = format!(
            "UPDATE work_permits SET {} WHERE id = ? AND company_id = ? AND revision = ?",
            sets.join(", ")
        );
        let changed = self
            .conn
            .execute(&sql, params_from_iter(values.iter()))
            .map_err(sql_err)?;
        if changed != 1 {
            return Err(PermitError::new("申请已变更，请刷新后重试"));
        }
        Ok(())
    }

    fn save_person(&self, person: &WorkPermitPersonnel) -> Result<(), PermitError> {
        self.conn.execute(
            "INSERT INTO work_permit_personnel (id, work_permit_id, name, employee_id, phone, role, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT(id) DO UPDATE SET name = excluded.name, employee_id = excluded.employee_id, phone = excluded.phone, role = excluded.role",
            params![person.id, person.work_permit_id, person.name, person.employee_id, person.phone, person.role.as_str(), person.created_at],
        ).map_err(sql_err)?;
        Ok(())
    }

    fn save_certificate(&self, certificate: &PersonnelCertificate) -> Result<(), PermitError> {
        self.conn.execute(
            "INSERT INTO personnel_certificates (
                id, personnel_id, certificate_type, certificate_number, issue_date, expiry_date, issuing_authority, is_valid, created_at, updated_at
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
            ON CONFLICT(id) DO UPDATE SET certificate_type = excluded.certificate_type, certificate_number = excluded.certificate_number,
                issue_date = excluded.issue_date, expiry_date = excluded.expiry_date, issuing_authority = excluded.issuing_authority,
                is_valid = excluded.is_valid, updated_at = excluded.updated_at",
            params![
                certificate.id, certificate.personnel_id, certificate.certificate_type, certificate.certificate_number,
                certificate.issue_date, certificate.expiry_date, certificate.issuing_authority, i64::from(certificate.is_valid),
                certificate.created_at, certificate.updated_at
            ],
        ).map_err(sql_err)?;
        Ok(())
    }

    fn insert_report(&self, report: &AiAnalysisReport) -> Result<(), PermitError> {
        self.conn.execute(
            "INSERT INTO ai_analysis_reports (
                id, work_permit_id, report_type, weather_analysis, cross_work_analysis, personnel_analysis, equipment_analysis,
                overall_risk_score, risk_level, report_content, recommendations, ai_model_used, analysis_duration, created_at
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
            params![
                report.id, report.work_permit_id, report.report_type.as_str(), json_text(&report.weather_analysis), json_text(&report.cross_work_analysis),
                json_text(&report.personnel_analysis), json_text(&report.equipment_analysis), report.overall_risk_score, report.risk_level,
                report.report_content, serde_json::to_string(&report.recommendations).unwrap_or_else(|_| "[]".to_string()),
                report.ai_model_used, report.analysis_duration, report.created_at
            ],
        ).map_err(sql_err)?;
        Ok(())
    }

    fn insert_zone(&self, zone: &FactoryZone) -> Result<(), PermitError> {
        self.conn.execute(
            "INSERT INTO factory_zones (id, zone_name, zone_type, parent_zone_id, boundary_data, risk_level, description, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![zone.id, zone.zone_name, zone.zone_type, zone.parent_zone_id, json_text(&zone.boundary_data), zone.risk_level, zone.description, zone.created_at, zone.updated_at],
        ).map_err(sql_err)?;
        Ok(())
    }

    fn save_zone(&self, zone: &FactoryZone) -> Result<(), PermitError> {
        self.conn.execute(
            "UPDATE factory_zones SET zone_name = ?1, zone_type = ?2, parent_zone_id = ?3, boundary_data = ?4, risk_level = ?5, description = ?6, updated_at = ?7 WHERE id = ?8",
            params![zone.zone_name, zone.zone_type, zone.parent_zone_id, json_text(&zone.boundary_data), zone.risk_level, zone.description, zone.updated_at, zone.id],
        ).map_err(sql_err)?;
        Ok(())
    }

    fn query_zones(&self) -> Vec<FactoryZone> {
        let mut stmt = match self
            .conn
            .prepare("SELECT * FROM factory_zones ORDER BY zone_name")
        {
            Ok(stmt) => stmt,
            Err(_) => return Vec::new(),
        };
        stmt.query_map([], map_zone)
            .ok()
            .map(|rows| rows.flatten().collect())
            .unwrap_or_default()
    }

    fn query_equipment(&self) -> Vec<EquipmentAsset> {
        let mut stmt = match self
            .conn
            .prepare("SELECT * FROM equipment_assets ORDER BY equipment_name")
        {
            Ok(stmt) => stmt,
            Err(_) => return Vec::new(),
        };
        stmt.query_map([], map_equipment)
            .ok()
            .map(|rows| rows.flatten().collect())
            .unwrap_or_default()
    }

    fn equipment_by_id(&self, id: &str) -> Option<EquipmentAsset> {
        self.conn
            .query_row(
                "SELECT * FROM equipment_assets WHERE id = ?1",
                params![id],
                map_equipment,
            )
            .optional()
            .ok()
            .flatten()
    }

    fn insert_equipment(&self, asset: &EquipmentAsset) -> Result<(), PermitError> {
        self.save_equipment(asset)
    }

    fn save_equipment(&self, asset: &EquipmentAsset) -> Result<(), PermitError> {
        self.conn.execute(
            "INSERT INTO equipment_assets (
                id, equipment_name, equipment_code, equipment_type, location_zone_id, status, last_maintenance_date, next_maintenance_date, description, created_at, updated_at
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
            ON CONFLICT(id) DO UPDATE SET equipment_name = excluded.equipment_name, equipment_code = excluded.equipment_code,
                equipment_type = excluded.equipment_type, location_zone_id = excluded.location_zone_id, status = excluded.status,
                last_maintenance_date = excluded.last_maintenance_date, next_maintenance_date = excluded.next_maintenance_date,
                description = excluded.description, updated_at = excluded.updated_at",
            params![
                asset.id, asset.equipment_name, asset.equipment_code, asset.equipment_type, asset.location_zone_id, asset.status.as_str(),
                asset.last_maintenance_date, asset.next_maintenance_date, asset.description, asset.created_at, asset.updated_at
            ],
        ).map_err(sql_err)?;
        Ok(())
    }
}

impl Default for MemoryStore {
    fn default() -> Self {
        Self::new()
    }
}

enum PermitPatch {
    Type { id: String, name: String },
    Location(String),
    Start(i64),
    End(i64),
    Content(String),
    Area(Option<String>),
    Applicant(String),
    Department(Option<String>),
    Phone(Option<String>),
}

fn map_work_type(row: &Row<'_>) -> rusqlite::Result<WorkType> {
    let category: String = row.get("category")?;
    Ok(WorkType {
        id: row.get("id")?,
        name: row.get("name")?,
        category: if category == "standard" {
            WorkTypeCategory::Standard
        } else {
            WorkTypeCategory::Custom
        },
        description: row.get("description")?,
        risk_level: row.get("risk_level")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}

fn map_permit(row: &Row<'_>) -> rusqlite::Result<WorkPermit> {
    let status: String = row.get("status")?;
    Ok(WorkPermit {
        revision: row.get("revision").unwrap_or(0),
        events: Vec::new(),
        id: row.get("id")?,
        permit_number: row.get("permit_number")?,
        work_type_id: row.get("work_type_id")?,
        work_type_name: row.get("work_type_name")?,
        status: WorkPermitStatus::parse(&status)
            .ok_or_else(|| rusqlite::Error::InvalidColumnName("status".into()))?,
        work_location: row.get("work_location")?,
        work_start_time: read_plan_time(row, "work_start_time")?,
        work_end_time: read_plan_time(row, "work_end_time")?,
        work_content: row.get("work_content")?,
        work_area_description: row.get("work_area_description")?,
        applicant_name: row.get("applicant_name")?,
        applicant_department: row.get("applicant_department")?,
        applicant_phone: row.get("applicant_phone")?,
        application_time: row.get("application_time")?,
        ai_analysis_id: row.get("ai_analysis_id")?,
        ai_analysis_time: row.get("ai_analysis_time")?,
        ai_report_id: row.get("ai_report_id")?,
        reviewer_name: row.get("reviewer_name")?,
        review_time: row.get("review_time")?,
        review_comments: row.get("review_comments")?,
        review_status: row.get("review_status")?,
        company_id: row.get("company_id")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
        personnel: Vec::new(),
    })
}

fn map_person(row: &Row<'_>) -> rusqlite::Result<WorkPermitPersonnel> {
    let role: String = row.get("role")?;
    Ok(WorkPermitPersonnel {
        id: row.get("id")?,
        work_permit_id: row.get("work_permit_id")?,
        name: row.get("name")?,
        employee_id: row.get("employee_id")?,
        phone: row.get("phone")?,
        role: PersonnelRole::parse(&role)
            .ok_or_else(|| rusqlite::Error::InvalidColumnName("role".into()))?,
        created_at: row.get("created_at")?,
        certificates: Vec::new(),
    })
}

fn map_certificate(row: &Row<'_>) -> rusqlite::Result<PersonnelCertificate> {
    let valid: i64 = row.get("is_valid")?;
    Ok(PersonnelCertificate {
        id: row.get("id")?,
        personnel_id: row.get("personnel_id")?,
        certificate_type: row.get("certificate_type")?,
        certificate_number: row.get("certificate_number")?,
        issue_date: row.get("issue_date")?,
        expiry_date: row.get("expiry_date")?,
        issuing_authority: row.get("issuing_authority")?,
        is_valid: valid != 0,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}

fn map_event(row: &Row<'_>) -> rusqlite::Result<WorkPermitEvent> {
    let action: String = row.get("action")?;
    let from_status: String = row.get("from_status")?;
    let to_status: String = row.get("to_status")?;
    let snapshot: Option<String> = row.get("qualification_snapshot")?;
    Ok(WorkPermitEvent {
        id: row.get("id")?,
        permit_id: row.get("permit_id")?,
        actor: row.get("actor")?,
        action: if action == "roster" {
            EventAction::Roster
        } else {
            EventAction::Lifecycle(
                WorkPermitAction::parse(&action)
                    .ok_or_else(|| rusqlite::Error::InvalidColumnName("action".into()))?,
            )
        },
        from_status: WorkPermitStatus::parse(&from_status)
            .ok_or_else(|| rusqlite::Error::InvalidColumnName("from_status".into()))?,
        to_status: WorkPermitStatus::parse(&to_status)
            .ok_or_else(|| rusqlite::Error::InvalidColumnName("to_status".into()))?,
        note: row.get("note")?,
        created_at: row.get("created_at")?,
        qualification_snapshot: snapshot.and_then(|text| serde_json::from_str(&text).ok()),
    })
}

fn map_report(row: &Row<'_>) -> rusqlite::Result<AiAnalysisReport> {
    let report_type: String = row.get("report_type")?;
    let recommendations: String = row
        .get::<_, Option<String>>("recommendations")?
        .unwrap_or_else(|| "[]".to_string());
    Ok(AiAnalysisReport {
        id: row.get("id")?,
        work_permit_id: row.get("work_permit_id")?,
        report_type: match report_type.as_str() {
            "risk_assessment" => ReportType::RiskAssessment,
            "compliance_check" => ReportType::ComplianceCheck,
            _ => ReportType::Gsa,
        },
        weather_analysis: parse_json(row.get("weather_analysis")?),
        cross_work_analysis: parse_json(row.get("cross_work_analysis")?),
        personnel_analysis: parse_json(row.get("personnel_analysis")?),
        equipment_analysis: parse_json(row.get("equipment_analysis")?),
        overall_risk_score: row.get("overall_risk_score")?,
        risk_level: row.get("risk_level")?,
        report_content: row.get("report_content")?,
        recommendations: serde_json::from_str(&recommendations).unwrap_or_default(),
        ai_model_used: row.get("ai_model_used")?,
        analysis_duration: row.get("analysis_duration")?,
        created_at: row.get("created_at")?,
    })
}

fn map_zone(row: &Row<'_>) -> rusqlite::Result<FactoryZone> {
    Ok(FactoryZone {
        id: row.get("id")?,
        zone_name: row.get("zone_name")?,
        zone_type: row.get("zone_type")?,
        parent_zone_id: row.get("parent_zone_id")?,
        boundary_data: parse_json(row.get("boundary_data")?),
        risk_level: row.get("risk_level")?,
        description: row.get("description")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}

fn map_equipment(row: &Row<'_>) -> rusqlite::Result<EquipmentAsset> {
    let status: String = row.get("status")?;
    Ok(EquipmentAsset {
        id: row.get("id")?,
        equipment_name: row.get("equipment_name")?,
        equipment_code: row.get("equipment_code")?,
        equipment_type: row.get("equipment_type")?,
        location_zone_id: row.get("location_zone_id")?,
        status: match status.as_str() {
            "maintenance" => EquipmentStatus::Maintenance,
            "out_of_service" => EquipmentStatus::OutOfService,
            _ => EquipmentStatus::Normal,
        },
        last_maintenance_date: row.get("last_maintenance_date")?,
        next_maintenance_date: row.get("next_maintenance_date")?,
        description: row.get("description")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}

fn read_plan_time(row: &Row<'_>, column: &str) -> rusqlite::Result<PlanTime> {
    Ok(match row.get_ref(column)? {
        ValueRef::Integer(value) => PlanTime::Millis(value),
        ValueRef::Real(value) => PlanTime::Millis(value as i64),
        ValueRef::Text(value) => PlanTime::Legacy(String::from_utf8_lossy(value).into_owned()),
        ValueRef::Blob(value) => PlanTime::Legacy(String::from_utf8_lossy(value).into_owned()),
        ValueRef::Null => PlanTime::Legacy(String::new()),
    })
}

fn time_value(time: &PlanTime) -> Value {
    match time {
        PlanTime::Millis(value) => Value::Integer(*value),
        PlanTime::Legacy(text) => Value::Text(text.clone()),
    }
}

fn opt_text(value: Option<String>) -> Value {
    match value {
        Some(text) => Value::Text(text),
        None => Value::Null,
    }
}

fn json_text(value: &Option<serde_json::Value>) -> Option<String> {
    value
        .as_ref()
        .and_then(|item| serde_json::to_string(item).ok())
}

fn parse_json(value: Option<String>) -> Option<serde_json::Value> {
    value.and_then(|text| serde_json::from_str(&text).ok())
}

fn sql_err(error: rusqlite::Error) -> PermitError {
    PermitError::new(error.to_string())
}

fn lifecycle_route(action: WorkPermitAction) -> (&'static [WorkPermitStatus], WorkPermitStatus) {
    match action {
        WorkPermitAction::Submit => (
            &[WorkPermitStatus::Draft, WorkPermitStatus::Rejected],
            WorkPermitStatus::Submitted,
        ),
        WorkPermitAction::Approve => (
            &[WorkPermitStatus::Submitted, WorkPermitStatus::AiCompleted],
            WorkPermitStatus::Approved,
        ),
        WorkPermitAction::Reject => (
            &[WorkPermitStatus::Submitted, WorkPermitStatus::AiCompleted],
            WorkPermitStatus::Rejected,
        ),
        WorkPermitAction::Start => (&[WorkPermitStatus::Approved], WorkPermitStatus::Executing),
        WorkPermitAction::Suspend => (&[WorkPermitStatus::Executing], WorkPermitStatus::Suspended),
        WorkPermitAction::Resume => (&[WorkPermitStatus::Suspended], WorkPermitStatus::Executing),
        WorkPermitAction::Close => (
            &[WorkPermitStatus::Executing, WorkPermitStatus::Suspended],
            WorkPermitStatus::Closed,
        ),
        WorkPermitAction::Cancel => (
            &[
                WorkPermitStatus::Draft,
                WorkPermitStatus::Rejected,
                WorkPermitStatus::Submitted,
                WorkPermitStatus::Approved,
                WorkPermitStatus::AiAnalyzing,
                WorkPermitStatus::AiCompleted,
            ],
            WorkPermitStatus::Cancelled,
        ),
    }
}

pub fn assess_qualifications(permit: &WorkPermit) -> WorkPermitQualification {
    let mut issues = Vec::new();
    let start = permit.work_start_time.as_millis();
    let end = permit.work_end_time.as_millis();
    let valid_period = matches!((start, end), (Some(start), Some(end)) if end > start);
    if !valid_period {
        issues.push("计划起止时间无效".to_string());
    }
    if permit.personnel.is_empty() {
        issues.push("至少录入一名作业人员".to_string());
    }
    if let (true, Some(start), Some(end)) = (valid_period, start, end) {
        for person in &permit.personnel {
            if !filled(&person.name) {
                issues.push("作业人员缺少姓名".to_string());
                continue;
            }
            let label = format!("{}（{}）", person.name, person.role.as_str());
            let matching: Vec<&PersonnelCertificate> = person
                .certificates
                .iter()
                .filter(|certificate| certificate.certificate_type == permit.work_type_name)
                .collect();
            if matching.is_empty() {
                issues.push(format!("{label}缺少{}证书", permit.work_type_name));
                continue;
            }
            let reasons: Vec<Option<String>> = matching
                .iter()
                .map(|certificate| certificate_issue(certificate, start, end))
                .collect();
            if reasons.iter().all(Option::is_some) {
                let mut unique = Vec::new();
                for reason in reasons.into_iter().flatten() {
                    if !unique.contains(&reason) {
                        unique.push(reason);
                    }
                }
                issues.push(format!(
                    "{label}的{}证书：{}",
                    permit.work_type_name,
                    unique.join("、")
                ));
            }
        }
    }
    WorkPermitQualification {
        valid: issues.is_empty(),
        issues,
        work_start_time: permit.work_start_time.clone(),
        work_end_time: permit.work_end_time.clone(),
    }
}

fn certificate_issue(
    certificate: &PersonnelCertificate,
    work_start: i64,
    work_end: i64,
) -> Option<String> {
    if certificate
        .certificate_number
        .as_ref()
        .map(|value| value.trim().is_empty())
        .unwrap_or(true)
    {
        return Some("缺少证书编号".to_string());
    }
    let (Some(issue), Some(expiry)) = (certificate.issue_date, certificate.expiry_date) else {
        return Some("缺少有效发证或到期日期".to_string());
    };
    let (Some(valid_from), Some(valid_through)) = (local_day_start(issue), local_day_end(expiry))
    else {
        return Some("发证或到期日期无效".to_string());
    };
    if valid_from > valid_through {
        return Some("发证日期晚于到期日期".to_string());
    }
    if valid_from > work_start {
        return Some("计划开始时证书尚未生效".to_string());
    }
    if valid_through < work_end {
        return Some("证书在计划结束前到期".to_string());
    }
    None
}

fn certificate_is_current(issue: Option<i64>, expiry: Option<i64>, now: i64) -> bool {
    let (Some(issue), Some(expiry)) = (issue, expiry) else {
        return false;
    };
    match (local_day_start(issue), local_day_end(expiry)) {
        (Some(from), Some(through)) => from <= now && through >= now,
        _ => false,
    }
}

fn same_certificate_day(existing: Option<i64>, incoming: Option<i64>) -> bool {
    match (existing, incoming) {
        (None, None) => true,
        (Some(left), Some(right)) => {
            local_day_start(left) == local_day_start(right) && local_day_start(left).is_some()
        }
        _ => false,
    }
}

fn personnel_key(
    employee_id: Option<&str>,
    name: &str,
    phone: Option<&str>,
    role: PersonnelRole,
) -> String {
    if let Some(employee_id) = employee_id.filter(|value| !value.is_empty()) {
        serde_json::to_string(&vec![employee_id.to_string()]).unwrap_or_default()
    } else {
        serde_json::to_string(&vec![
            name.to_string(),
            phone.unwrap_or("").to_string(),
            role.as_str().to_string(),
        ])
        .unwrap_or_default()
    }
}

fn certificate_key(certificate_type: &str, certificate_number: Option<&str>) -> String {
    serde_json::to_string(&vec![
        certificate_type.to_string(),
        certificate_number.unwrap_or("").to_string(),
    ])
    .unwrap_or_default()
}

fn filled(value: &str) -> bool {
    !value.trim().is_empty()
}

fn blank(value: &Option<String>) -> String {
    value.clone().unwrap_or_default()
}

fn empty_to_none(value: Option<String>) -> Option<String> {
    value.filter(|text| !text.is_empty())
}

fn nonzero(value: Option<i64>) -> Option<i64> {
    value.filter(|item| *item != 0)
}

fn check_risk(level: i64) -> Result<i64, PermitError> {
    if (1..=5).contains(&level) {
        Ok(level)
    } else {
        Err(PermitError::new("风险等级必须在1到5之间"))
    }
}

fn new_id() -> String {
    Uuid::new_v4().to_string()
}

fn permit_number(now: i64) -> String {
    let (year, month) = local_parts(now).unwrap_or((1970, 1));
    let suffix: String = Uuid::new_v4()
        .simple()
        .to_string()
        .chars()
        .take(6)
        .collect();
    format!("WZP-{year}{month:02}-{}", suffix.to_uppercase())
}
