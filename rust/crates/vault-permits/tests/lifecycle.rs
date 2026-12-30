use std::sync::Arc;

use chrono::{Local, NaiveDate};
use serde_json::json;
use vault_permits::{
    parse_create_permit, parse_lifecycle, parse_update_permit, CertificateChanges,
    CertificateInput, Field, LifecycleInput, ManualClock, MemoryStore, NewAiReport, NewWorkPermit,
    PersonnelChanges, PersonnelImportRow, PersonnelInput, PersonnelRole, PlanTime, ReportType,
    WorkPermitAction, WorkPermitStatus, WorkPermitUpdate, WorkTypeCategory, STANDARD_WORK_TYPES,
};

fn local_millis(
    year: i32,
    month: u32,
    day: u32,
    hour: u32,
    minute: u32,
    second: u32,
    millis: u32,
) -> i64 {
    let naive = NaiveDate::from_ymd_opt(year, month, day)
        .unwrap()
        .and_hms_milli_opt(hour, minute, second, millis)
        .unwrap();
    naive
        .and_local_timezone(Local)
        .earliest()
        .unwrap()
        .timestamp_millis()
}

struct Fixture {
    store: MemoryStore,
    clock: Arc<ManualClock>,
    company: String,
    permit_id: String,
    type_name: String,
}

fn fixture(company: &str) -> Fixture {
    let first_day = local_millis(2030, 6, 14, 0, 0, 0, 0);
    let clock = Arc::new(ManualClock::new(first_day));
    let mut store = MemoryStore::with_clock(clock.clone());
    let kind = store
        .create_work_type("设备检修", WorkTypeCategory::Custom, None, Some(2))
        .unwrap();
    let permit = store
        .create_work_permit(NewWorkPermit {
            work_type_id: kind.id,
            work_location: "试验车间".into(),
            work_start_time: first_day,
            work_end_time: local_millis(2030, 6, 15, 23, 59, 59, 999),
            work_content: "测试检修".into(),
            work_area_description: None,
            applicant_name: "申请人".into(),
            applicant_department: None,
            applicant_phone: None,
            company_id: company.into(),
        })
        .unwrap();
    Fixture {
        store,
        clock,
        company: company.into(),
        permit_id: permit.id,
        type_name: kind.name,
    }
}

impl Fixture {
    fn permit(&self) -> vault_permits::WorkPermit {
        self.store
            .work_permit(&self.permit_id, &self.company)
            .unwrap()
    }

    fn change(
        &mut self,
        action: WorkPermitAction,
        revision: Option<i64>,
        actor: &str,
        note: &str,
    ) -> Result<vault_permits::WorkPermit, vault_permits::PermitError> {
        let expected = revision.unwrap_or_else(|| self.permit().revision);
        self.store.transition(
            &self.company,
            LifecycleInput {
                id: self.permit_id.clone(),
                expected_revision: expected,
                action,
                actor: actor.into(),
                note: note.into(),
            },
        )
    }

    fn qualify(&mut self) -> (String, String) {
        let first_day = local_millis(2030, 6, 14, 0, 0, 0, 0);
        let final_day = local_millis(2030, 6, 15, 0, 0, 0, 0);
        let person = self
            .store
            .add_personnel(
                &self.permit_id,
                &self.company,
                PersonnelInput {
                    name: "乙".into(),
                    employee_id: Some("001".into()),
                    phone: None,
                    role: PersonnelRole::Worker,
                },
            )
            .unwrap();
        let certificate = self
            .store
            .add_certificate(
                &person.id,
                &self.company,
                CertificateInput {
                    certificate_type: self.type_name.clone(),
                    certificate_number: Some("0001".into()),
                    issue_date: Some(first_day),
                    expiry_date: Some(final_day),
                    issuing_authority: None,
                },
            )
            .unwrap();
        (person.id, certificate.id)
    }
}

#[test]
fn eight_standard_work_types_are_seeded_and_cannot_be_deleted() {
    let mut store = MemoryStore::new();
    let types = store.work_types();
    assert_eq!(types.len(), 8);
    assert!(types
        .iter()
        .all(|item| item.category == WorkTypeCategory::Standard));
    assert_eq!(
        types
            .iter()
            .map(|item| item.id.as_str())
            .collect::<Vec<_>>()
            .len(),
        STANDARD_WORK_TYPES.len()
    );
    let names: Vec<_> = types.iter().map(|item| item.name.as_str()).collect();
    assert_eq!(
        names,
        vec![
            "受限空间作业",
            "动火作业",
            "吊装作业",
            "高处作业",
            "临时用电作业",
            "动土作业",
            "盲板抽堵作业",
            "断路作业",
        ]
    );
    assert_eq!(
        types
            .iter()
            .find(|item| item.id == "wt-confined-space")
            .unwrap()
            .risk_level,
        5
    );
    assert_eq!(
        types
            .iter()
            .find(|item| item.id == "wt-road-closure")
            .unwrap()
            .risk_level,
        2
    );
    assert_eq!(
        types
            .iter()
            .find(|item| item.id == "wt-hot-work")
            .unwrap()
            .description
            .as_deref(),
        Some("在禁火区进行焊接、切割等可能产生火焰、火花或高温的作业")
    );
    let error = store.delete_work_type("wt-hot-work").unwrap_err();
    assert!(error.to_string().contains("不能删除标准作业类型"));
    assert_eq!(store.work_types().len(), 8);
}

#[test]
fn lifecycle_revisions_review_summary_and_time_window() {
    let mut fx = fixture("test-company-a");
    let (person_id, certificate_id) = fx.qualify();
    let stale = fx.permit().revision;
    let submitted = fx
        .change(WorkPermitAction::Submit, Some(stale), "甲", "现场记录")
        .unwrap();
    assert!(fx
        .change(WorkPermitAction::Approve, Some(stale), "甲", "记录")
        .unwrap_err()
        .to_string()
        .contains("已变更"));
    assert!(fx
        .change(
            WorkPermitAction::Reject,
            Some(submitted.revision),
            "",
            "记录"
        )
        .unwrap_err()
        .to_string()
        .contains("操作人和说明"));
    let update = WorkPermitUpdate {
        expected_revision: submitted.revision,
        work_location: Some("越权".into()),
        ..WorkPermitUpdate::default()
    };
    assert!(fx
        .store
        .update_work_permit(&fx.permit_id, &fx.company, update)
        .unwrap_err()
        .to_string()
        .contains("草稿"));
    assert!(fx
        .store
        .add_personnel(
            &fx.permit_id,
            &fx.company,
            PersonnelInput {
                name: "丙".into(),
                employee_id: None,
                phone: None,
                role: PersonnelRole::Leader
            }
        )
        .unwrap_err()
        .to_string()
        .contains("草稿"));
    assert!(fx
        .store
        .update_personnel(
            &person_id,
            &fx.company,
            PersonnelChanges {
                name: Some("丙".into()),
                ..PersonnelChanges::default()
            }
        )
        .unwrap_err()
        .to_string()
        .contains("草稿"));
    assert!(fx
        .store
        .delete_personnel(&person_id, &fx.company)
        .unwrap_err()
        .to_string()
        .contains("草稿"));
    assert!(fx
        .store
        .add_certificate(
            &person_id,
            &fx.company,
            CertificateInput {
                certificate_type: "新证".into(),
                certificate_number: None,
                issue_date: None,
                expiry_date: None,
                issuing_authority: None
            }
        )
        .unwrap_err()
        .to_string()
        .contains("草稿"));
    assert!(fx
        .store
        .update_certificate(
            &certificate_id,
            &fx.company,
            CertificateChanges {
                certificate_number: Field::Set("002".into()),
                ..CertificateChanges::default()
            }
        )
        .unwrap_err()
        .to_string()
        .contains("草稿"));
    assert!(fx
        .store
        .delete_certificate(&certificate_id, &fx.company)
        .unwrap_err()
        .to_string()
        .contains("草稿"));
    assert!(fx
        .store
        .import_personnel_rows(&fx.company, &fx.permit_id, submitted.revision, &[])
        .unwrap_err()
        .to_string()
        .contains("草稿"));
    assert_eq!(fx.permit(), submitted);

    let rejected = fx
        .change(
            WorkPermitAction::Reject,
            Some(submitted.revision),
            "审核人一",
            "补充作业地点",
        )
        .unwrap();
    assert_eq!(rejected.status, WorkPermitStatus::Rejected);
    assert_eq!(rejected.reviewer_name.as_deref(), Some("审核人一"));
    assert_eq!(rejected.review_status.as_deref(), Some("rejected"));
    assert_eq!(rejected.review_comments.as_deref(), Some("补充作业地点"));
    assert_eq!(
        rejected.review_time,
        Some(rejected.events.last().unwrap().created_at)
    );
    assert!(fx
        .store
        .delete_work_permit(&fx.permit_id, &fx.company)
        .unwrap_err()
        .to_string()
        .contains("正式流转"));
    fx.store
        .update_work_permit(
            &fx.permit_id,
            &fx.company,
            WorkPermitUpdate {
                expected_revision: rejected.revision,
                work_location: Some("车间一".into()),
                ..WorkPermitUpdate::default()
            },
        )
        .unwrap();
    let resubmitted = fx
        .change(WorkPermitAction::Submit, None, "甲", "再次提交")
        .unwrap();
    assert_eq!(resubmitted.reviewer_name, None);
    assert_eq!(resubmitted.review_status, None);
    assert_eq!(resubmitted.review_comments, None);
    assert_eq!(resubmitted.review_time, None);
    assert!(resubmitted
        .events
        .iter()
        .any(|event| event.action.as_str() == "reject"));
    let approved = fx
        .change(
            WorkPermitAction::Approve,
            Some(resubmitted.revision),
            "审核人二",
            "资质及计划已核对",
        )
        .unwrap();
    assert_eq!(approved.status, WorkPermitStatus::Approved);
    assert_eq!(approved.reviewer_name.as_deref(), Some("审核人二"));
    assert_eq!(approved.review_status.as_deref(), Some("approved"));

    let first_day = local_millis(2030, 6, 14, 0, 0, 0, 0);
    let final_ms = local_millis(2030, 6, 15, 23, 59, 59, 999);
    fx.clock.set(first_day - 1);
    assert!(fx
        .change(WorkPermitAction::Start, None, "甲", "开工")
        .unwrap_err()
        .to_string()
        .contains("当前时刻"));
    fx.clock.set(first_day);
    assert_eq!(
        fx.change(WorkPermitAction::Start, None, "甲", "开工")
            .unwrap()
            .status,
        WorkPermitStatus::Executing
    );
    assert_eq!(
        fx.change(WorkPermitAction::Suspend, None, "甲", "暂停")
            .unwrap()
            .status,
        WorkPermitStatus::Suspended
    );
    fx.clock.set(final_ms + 1);
    assert!(fx
        .change(WorkPermitAction::Resume, None, "甲", "复工")
        .unwrap_err()
        .to_string()
        .contains("当前时刻"));
    fx.clock.set(final_ms);
    assert_eq!(
        fx.change(WorkPermitAction::Resume, None, "甲", "复工")
            .unwrap()
            .status,
        WorkPermitStatus::Executing
    );
    let closed = fx
        .change(
            WorkPermitAction::Close,
            None,
            "负责人",
            "作业完成，已检查现场",
        )
        .unwrap();
    assert_eq!(closed.status, WorkPermitStatus::Closed);
    let actions: Vec<_> = closed
        .events
        .iter()
        .filter(|event| event.action.as_str() != "roster")
        .map(|event| event.action.as_str())
        .collect();
    assert_eq!(
        actions,
        vec!["submit", "reject", "submit", "approve", "start", "suspend", "resume", "close"]
    );
    assert_eq!(closed.events.last().unwrap().actor, "负责人");
    assert_eq!(closed.events.last().unwrap().note, "作业完成，已检查现场");
    assert!(fx
        .change(WorkPermitAction::Cancel, None, "甲", "取消")
        .unwrap_err()
        .to_string()
        .contains("当前状态"));
}

#[test]
fn qualifications_cover_each_gate_and_ignore_the_valid_flag() {
    let mut fx = fixture("test-company-a");
    let first_day = local_millis(2030, 6, 14, 0, 0, 0, 0);
    let final_day = local_millis(2030, 6, 15, 0, 0, 0, 0);
    let final_ms = local_millis(2030, 6, 15, 23, 59, 59, 999);
    assert!(fx
        .change(WorkPermitAction::Submit, None, "甲", "提交")
        .unwrap_err()
        .to_string()
        .contains("至少录入一名"));
    let person = fx
        .store
        .add_personnel(
            &fx.permit_id,
            &fx.company,
            PersonnelInput {
                name: "测试作业人".into(),
                employee_id: None,
                phone: None,
                role: PersonnelRole::Worker,
            },
        )
        .unwrap();
    fx.store
        .add_certificate(
            &person.id,
            &fx.company,
            CertificateInput {
                certificate_type: "其他类型".into(),
                certificate_number: Some("0001".into()),
                issue_date: Some(first_day),
                expiry_date: Some(first_day),
                issuing_authority: None,
            },
        )
        .unwrap();
    assert!(fx
        .change(WorkPermitAction::Submit, None, "甲", "提交")
        .unwrap_err()
        .to_string()
        .contains("测试作业人"));
    assert!(fx
        .change(WorkPermitAction::Submit, None, "甲", "提交")
        .unwrap_err()
        .to_string()
        .contains("缺少设备检修证书"));
    let certificate = fx
        .store
        .add_certificate(
            &person.id,
            &fx.company,
            CertificateInput {
                certificate_type: fx.type_name.clone(),
                certificate_number: Some("".into()),
                issue_date: None,
                expiry_date: None,
                issuing_authority: None,
            },
        )
        .unwrap();
    assert!(fx
        .change(WorkPermitAction::Submit, None, "甲", "提交")
        .unwrap_err()
        .to_string()
        .contains("缺少证书编号"));
    fx.store
        .update_certificate(
            &certificate.id,
            &fx.company,
            CertificateChanges {
                certificate_number: Field::Set("001".into()),
                ..CertificateChanges::default()
            },
        )
        .unwrap();
    assert!(fx
        .change(WorkPermitAction::Submit, None, "甲", "提交")
        .unwrap_err()
        .to_string()
        .contains("缺少有效发证"));
    fx.store
        .update_certificate(
            &certificate.id,
            &fx.company,
            CertificateChanges {
                issue_date: Field::Set(Some(final_day)),
                expiry_date: Field::Set(Some(first_day)),
                ..CertificateChanges::default()
            },
        )
        .unwrap();
    assert!(fx
        .change(WorkPermitAction::Submit, None, "甲", "提交")
        .unwrap_err()
        .to_string()
        .contains("晚于到期日期"));
    fx.store
        .update_certificate(
            &certificate.id,
            &fx.company,
            CertificateChanges {
                expiry_date: Field::Set(Some(final_day)),
                ..CertificateChanges::default()
            },
        )
        .unwrap();
    assert!(fx
        .change(WorkPermitAction::Submit, None, "甲", "提交")
        .unwrap_err()
        .to_string()
        .contains("尚未生效"));
    fx.store
        .update_certificate(
            &certificate.id,
            &fx.company,
            CertificateChanges {
                issue_date: Field::Set(Some(first_day)),
                expiry_date: Field::Set(Some(first_day)),
                ..CertificateChanges::default()
            },
        )
        .unwrap();
    assert!(fx
        .change(WorkPermitAction::Submit, None, "甲", "提交")
        .unwrap_err()
        .to_string()
        .contains("计划结束前到期"));
    fx.store
        .update_certificate(
            &certificate.id,
            &fx.company,
            CertificateChanges {
                expiry_date: Field::Set(Some(final_day)),
                ..CertificateChanges::default()
            },
        )
        .unwrap();
    fx.store
        .force_certificate_valid_flag(&certificate.id, false)
        .unwrap();
    let qualification = fx
        .store
        .validate_certificates(&fx.permit_id, &fx.company)
        .unwrap();
    assert!(qualification.valid);
    assert!(qualification.issues.is_empty());
    assert_eq!(qualification.work_start_time, PlanTime::Millis(first_day));
    assert_eq!(qualification.work_end_time, PlanTime::Millis(final_ms));
    let submitted = fx
        .change(WorkPermitAction::Submit, None, "甲", "提交")
        .unwrap();
    assert_eq!(
        submitted
            .events
            .last()
            .unwrap()
            .qualification_snapshot
            .as_ref()
            .map(|item| item.valid),
        Some(true)
    );

    fx.store
        .force_certificate_dates_for_test(&certificate.id, Some(first_day), Some(first_day));
    assert!(fx
        .change(WorkPermitAction::Approve, None, "甲", "批准")
        .unwrap_err()
        .to_string()
        .contains("计划结束前到期"));
    fx.store
        .force_certificate_dates_for_test(&certificate.id, Some(first_day), Some(final_day));
    fx.change(WorkPermitAction::Approve, None, "甲", "批准")
        .unwrap();
    fx.clock.set(first_day);
    fx.store
        .force_certificate_dates_for_test(&certificate.id, Some(first_day), Some(first_day));
    assert!(fx
        .change(WorkPermitAction::Start, None, "甲", "开工")
        .unwrap_err()
        .to_string()
        .contains("计划结束前到期"));
    fx.store
        .force_certificate_dates_for_test(&certificate.id, Some(first_day), Some(final_day));
    fx.change(WorkPermitAction::Start, None, "甲", "开工")
        .unwrap();
    fx.change(WorkPermitAction::Suspend, None, "甲", "暂停")
        .unwrap();
    fx.store
        .force_certificate_dates_for_test(&certificate.id, Some(first_day), Some(first_day));
    assert!(fx
        .change(WorkPermitAction::Resume, None, "甲", "复工")
        .unwrap_err()
        .to_string()
        .contains("计划结束前到期"));
    assert_eq!(fx.permit().status, WorkPermitStatus::Suspended);
}

#[test]
fn plan_times_accept_only_valid_millis_and_reject_legacy_text() {
    let mut fx = fixture("test-company-a");
    fx.qualify();
    let original = fx.permit();
    for invalid in [-1, 8_640_000_000_000_001, 9_007_199_254_740_992] {
        let mut created = NewWorkPermit {
            work_type_id: original.work_type_id.clone(),
            work_location: original.work_location.clone(),
            work_start_time: invalid,
            work_end_time: local_millis(2030, 6, 15, 0, 0, 0, 0),
            work_content: original.work_content.clone(),
            work_area_description: None,
            applicant_name: original.applicant_name.clone(),
            applicant_department: None,
            applicant_phone: None,
            company_id: fx.company.clone(),
        };
        assert!(fx
            .store
            .create_work_permit(created.clone())
            .unwrap_err()
            .to_string()
            .contains("时间无效"));
        created.work_start_time = local_millis(2030, 6, 14, 0, 0, 0, 0);
        created.work_end_time = invalid;
        assert!(fx
            .store
            .create_work_permit(created)
            .unwrap_err()
            .to_string()
            .contains("时间无效"));
        assert!(fx
            .store
            .update_work_permit(
                &fx.permit_id,
                &fx.company,
                WorkPermitUpdate {
                    expected_revision: original.revision,
                    work_end_time: Some(invalid),
                    ..WorkPermitUpdate::default()
                }
            )
            .unwrap_err()
            .to_string()
            .contains("类型无效"));
    }
    assert_eq!(
        fx.store
            .work_permits(&vault_permits::PermitListFilter {
                company_id: Some(fx.company.clone()),
                ..Default::default()
            })
            .len(),
        1
    );
    assert_eq!(fx.permit(), original);

    let draft = fx
        .store
        .create_work_permit(NewWorkPermit {
            work_type_id: original.work_type_id.clone(),
            work_location: original.work_location.clone(),
            work_start_time: local_millis(2030, 6, 14, 0, 0, 0, 0),
            work_end_time: 0,
            work_content: original.work_content.clone(),
            work_area_description: None,
            applicant_name: original.applicant_name.clone(),
            applicant_department: None,
            applicant_phone: None,
            company_id: fx.company.clone(),
        })
        .unwrap();
    assert_eq!(draft.status, WorkPermitStatus::Draft);
    assert_eq!(draft.work_end_time, PlanTime::Millis(0));
    let unordered = fx
        .store
        .update_work_permit(
            &fx.permit_id,
            &fx.company,
            WorkPermitUpdate {
                expected_revision: original.revision,
                work_end_time: Some(local_millis(2030, 6, 14, 0, 0, 0, 0)),
                ..WorkPermitUpdate::default()
            },
        )
        .unwrap();
    assert!(fx
        .change(WorkPermitAction::Submit, None, "甲", "提交")
        .unwrap_err()
        .to_string()
        .contains("计划起止时间无效"));
    assert_eq!(fx.permit(), unordered);

    let text_start = "2030-06-14T00:00:00.000Z".to_string();
    let text_end = "2030-06-15T23:59:59.999Z".to_string();
    fx.store
        .overwrite_plan_times(
            &fx.permit_id,
            &fx.company,
            PlanTime::Legacy(text_start.clone()),
            PlanTime::Legacy(text_end.clone()),
        )
        .unwrap();
    let before = fx.permit();
    assert_eq!(before.work_start_time, PlanTime::Legacy(text_start));
    assert!(
        !fx.store
            .validate_certificates(&fx.permit_id, &fx.company)
            .unwrap()
            .valid
    );
    assert!(fx
        .change(WorkPermitAction::Submit, None, "甲", "提交")
        .unwrap_err()
        .to_string()
        .contains("计划起止时间无效"));
    assert_eq!(fx.permit(), before);
}

#[test]
fn event_failure_rolls_back_status_and_roster() {
    let mut fx = fixture("test-company-a");
    let (_person, certificate) = fx.qualify();
    let submitted = fx
        .change(WorkPermitAction::Submit, None, "甲", "提交")
        .unwrap();
    fx.store.set_fail_next_event(true);
    assert_eq!(
        fx.change(WorkPermitAction::Approve, None, "甲", "批准")
            .unwrap_err()
            .to_string(),
        "test event failure"
    );
    assert_eq!(fx.permit(), submitted);
    let rejected = fx
        .change(WorkPermitAction::Reject, None, "甲", "驳回")
        .unwrap();
    fx.store.set_fail_next_event(true);
    assert!(fx
        .store
        .add_personnel(
            &fx.permit_id,
            &fx.company,
            PersonnelInput {
                name: "回滚".into(),
                employee_id: None,
                phone: None,
                role: PersonnelRole::Guardian,
            }
        )
        .unwrap_err()
        .to_string()
        .contains("test event failure"));
    fx.store.set_fail_next_event(true);
    assert!(fx
        .store
        .delete_certificate(&certificate, &fx.company)
        .unwrap_err()
        .to_string()
        .contains("test event failure"));
    assert_eq!(fx.permit(), rejected);
}

#[test]
fn companies_are_isolated_and_import_conflicts_roll_back() {
    let mut fx = fixture("test-company-b");
    let (person, certificate) = fx.qualify();
    let report = fx
        .store
        .save_ai_report(
            "test-company-b",
            NewAiReport {
                work_permit_id: fx.permit_id.clone(),
                report_type: ReportType::Gsa,
                weather_analysis: None,
                cross_work_analysis: None,
                personnel_analysis: None,
                equipment_analysis: None,
                overall_risk_score: 1.0,
                risk_level: "low".into(),
                report_content: "历史报告".into(),
                recommendations: Vec::new(),
                ai_model_used: None,
                analysis_duration: None,
            },
        )
        .unwrap();
    let original = fx.permit();
    assert!(fx
        .store
        .work_permits(&vault_permits::PermitListFilter {
            company_id: Some("test-company-a".into()),
            ..Default::default()
        })
        .is_empty());
    assert!(fx
        .store
        .work_permit(&fx.permit_id, "test-company-a")
        .is_none());
    assert!(fx.store.ai_report(&report.id, "test-company-a").is_none());
    for message in [
        fx.store
            .personnel_snapshot("test-company-a", &fx.permit_id)
            .unwrap_err()
            .to_string(),
        fx.store
            .validate_certificates(&fx.permit_id, "test-company-a")
            .unwrap_err()
            .to_string(),
        fx.store
            .delete_work_permit(&fx.permit_id, "test-company-a")
            .unwrap_err()
            .to_string(),
        fx.store
            .update_personnel(
                &person,
                "test-company-a",
                PersonnelChanges {
                    name: Some("越权".into()),
                    ..PersonnelChanges::default()
                },
            )
            .unwrap_err()
            .to_string(),
        fx.store
            .delete_certificate(&certificate, "test-company-a")
            .unwrap_err()
            .to_string(),
    ] {
        assert!(
            message.contains("当前企业") && message.contains("不存在"),
            "{message}"
        );
    }
    assert_eq!(fx.permit(), original);

    let mut owned = fixture("test-company-a");
    let (person, certificate) = owned.qualify();
    let snapshot = owned
        .store
        .personnel_snapshot(&owned.company, &owned.permit_id)
        .unwrap();
    owned
        .store
        .update_personnel(
            &person,
            &owned.company,
            PersonnelChanges {
                phone: Field::Set("010".into()),
                ..PersonnelChanges::default()
            },
        )
        .unwrap();
    owned
        .store
        .update_certificate(
            &certificate,
            &owned.company,
            CertificateChanges {
                issuing_authority: Field::Set("单位一".into()),
                ..CertificateChanges::default()
            },
        )
        .unwrap();
    assert_eq!(owned.permit().revision, snapshot.revision + 2);
    assert!(owned
        .store
        .import_personnel_rows(&owned.company, &owned.permit_id, snapshot.revision, &[])
        .unwrap_err()
        .to_string()
        .contains("人员数据已变更"));

    let first_day = local_millis(2030, 6, 14, 0, 0, 0, 0);
    let final_day = local_millis(2030, 6, 15, 0, 0, 0, 0);
    let fresh = PersonnelImportRow {
        name: "新人员".into(),
        employee_id: Some("002".into()),
        phone: None,
        role: PersonnelRole::Guardian,
        certificates: vec![CertificateInput {
            certificate_type: owned.type_name.clone(),
            certificate_number: Some("0001".into()),
            issue_date: Some(first_day),
            expiry_date: Some(final_day),
            issuing_authority: None,
        }],
        row_number: None,
    };
    let different = PersonnelImportRow {
        name: "其他姓名".into(),
        employee_id: Some("001".into()),
        phone: None,
        role: PersonnelRole::Worker,
        certificates: Vec::new(),
        row_number: Some(9),
    };
    let before = owned.permit();
    assert!(owned
        .store
        .import_personnel_rows(
            &owned.company,
            &owned.permit_id,
            before.revision,
            &[fresh.clone(), different]
        )
        .unwrap_err()
        .to_string()
        .contains("第9行"));
    assert_eq!(owned.permit(), before);
    let rows = vec![
        fresh.clone(),
        PersonnelImportRow {
            certificates: Vec::new(),
            ..fresh.clone()
        },
    ];
    let stats = owned
        .store
        .import_personnel_rows(&owned.company, &owned.permit_id, before.revision, &rows)
        .unwrap();
    assert_eq!(
        (
            stats.added_personnel,
            stats.added_certificates,
            stats.skipped_duplicates
        ),
        (1, 1, 1)
    );
    let imported = owned.permit();
    assert_eq!(imported.revision, before.revision + 1);
    assert_eq!(imported.events.last().unwrap().action.as_str(), "roster");
    assert_eq!(imported.events.last().unwrap().note, "Excel导入人员及资质");
    let again = owned
        .store
        .import_personnel_rows(&owned.company, &owned.permit_id, imported.revision, &rows)
        .unwrap();
    assert_eq!(
        (
            again.added_personnel,
            again.added_certificates,
            again.skipped_duplicates
        ),
        (0, 0, 3)
    );
    assert_eq!(owned.permit(), imported);
}

#[test]
fn parameter_shape_rejects_extra_fields_and_invalid_millis() {
    let draft = json!({
        "companyId": "test-company",
        "workTypeId": "test-work-type",
        "workLocation": "",
        "workStartTime": 8_640_000_000_000_000u64,
        "workEndTime": 0,
        "workContent": "",
        "workAreaDescription": null,
        "applicantName": "",
        "applicantDepartment": null
    });
    assert!(parse_create_permit(&draft).is_ok());
    let mut extra = draft.clone();
    extra["status"] = json!("approved");
    assert_eq!(
        parse_create_permit(&extra).unwrap_err().code(),
        Some("INVALID_PARAMS")
    );
    let missing_time = json!({
        "companyId": "test-company",
        "workTypeId": "test-work-type",
        "workLocation": "",
        "workEndTime": 0,
        "workContent": "",
        "applicantName": ""
    });
    assert_eq!(
        parse_create_permit(&missing_time).unwrap_err().code(),
        Some("INVALID_PARAMS")
    );
    for bad_time in [
        json!("0"),
        json!("2030-01-01"),
        json!(8_640_000_000_000_001u64),
        json!(-1),
        json!(0.5),
    ] {
        let mut body = draft.clone();
        body["workStartTime"] = bad_time;
        assert_eq!(
            parse_create_permit(&body).unwrap_err().code(),
            Some("INVALID_PARAMS")
        );
    }
    let update = json!({"expectedRevision": 0, "workEndTime": 0});
    assert!(parse_update_permit(&update).is_ok());
    for bad_time in [
        json!("1"),
        json!(-1),
        json!(0.5),
        json!(8_640_000_000_000_001u64),
    ] {
        let mut body = update.clone();
        body["workStartTime"] = bad_time;
        assert_eq!(
            parse_update_permit(&body).unwrap_err().code(),
            Some("INVALID_PARAMS")
        );
    }
    assert!(parse_lifecycle(&json!({
        "id": "permit",
        "expectedRevision": 0,
        "action": "submit",
        "actor": "甲",
        "note": "说明"
    }))
    .is_ok());
    assert_eq!(
        parse_lifecycle(&json!({
            "id": "permit",
            "expectedRevision": 0,
            "action": "submitWorkPermit",
            "actor": "甲",
            "note": "说明"
        }))
        .unwrap_err()
        .code(),
        Some("INVALID_PARAMS")
    );
}

#[test]
fn legacy_approval_bridge_functions_are_not_in_the_library() {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut files = Vec::new();
    visit(&root, &mut files);
    for file in files {
        let text = std::fs::read_to_string(&file).unwrap();
        assert!(
            !text.contains("fn submit_work_permit"),
            "{}",
            file.display()
        );
        assert!(
            !text.contains("fn approve_work_permit"),
            "{}",
            file.display()
        );
        assert!(
            !text.contains("fn reject_work_permit"),
            "{}",
            file.display()
        );
    }
}

#[test]
fn draft_and_rejected_permits_can_update_location_and_content() {
    let mut fx = fixture("test-company-a");
    let draft = fx.permit();
    let saved = fx
        .store
        .update_work_permit(
            &fx.permit_id,
            &fx.company,
            WorkPermitUpdate {
                expected_revision: draft.revision,
                work_location: Some("测试车间一号区".into()),
                work_content: Some("更换设备防护件".into()),
                ..WorkPermitUpdate::default()
            },
        )
        .unwrap();
    assert_eq!(saved.work_location, "测试车间一号区");
    assert_eq!(saved.work_content, "更换设备防护件");
    assert_eq!(saved.status, WorkPermitStatus::Draft);
    assert_eq!(saved.revision, draft.revision + 1);
    assert_eq!(saved.events, draft.events);

    fx.qualify();
    let submitted = fx
        .change(WorkPermitAction::Submit, None, "甲", "申请作业审核")
        .unwrap();
    assert!(fx
        .store
        .update_work_permit(
            &fx.permit_id,
            &fx.company,
            WorkPermitUpdate {
                expected_revision: submitted.revision,
                work_content: Some("冻结后写入".into()),
                ..WorkPermitUpdate::default()
            },
        )
        .unwrap_err()
        .to_string()
        .contains("草稿"));
    let rejected = fx
        .change(WorkPermitAction::Reject, None, "审核人甲", "明确隔离范围")
        .unwrap();
    let revised = fx
        .store
        .update_work_permit(
            &fx.permit_id,
            &fx.company,
            WorkPermitUpdate {
                expected_revision: rejected.revision,
                work_location: Some("东侧隔离区".into()),
                work_content: Some("更换设备防护件并确认东侧隔离".into()),
                ..WorkPermitUpdate::default()
            },
        )
        .unwrap();
    assert_eq!(revised.status, WorkPermitStatus::Rejected);
    assert_eq!(revised.work_location, "东侧隔离区");
    assert_eq!(revised.work_content, "更换设备防护件并确认东侧隔离");
}

#[test]
fn ai_reports_stay_in_the_current_company_and_trigger_stays_unavailable() {
    let mut fx = fixture("test-company-a");
    let report = fx
        .store
        .save_ai_report(
            "test-company-a",
            NewAiReport {
                work_permit_id: fx.permit_id.clone(),
                report_type: ReportType::Gsa,
                weather_analysis: Some(json!({"impact": "low"})),
                cross_work_analysis: Some(json!({"overlap": false})),
                personnel_analysis: Some(json!({"qualified": true})),
                equipment_analysis: Some(json!({"ready": true})),
                overall_risk_score: 2.5,
                risk_level: "medium".into(),
                report_content: "历史报告正文".into(),
                recommendations: vec!["保持隔离".into()],
                ai_model_used: Some("local".into()),
                analysis_duration: Some(12),
            },
        )
        .unwrap();
    let listed = fx.store.ai_reports("test-company-a").unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].id, report.id);
    assert_eq!(listed[0].report_content, "历史报告正文");
    assert_eq!(listed[0].overall_risk_score, 2.5);
    assert_eq!(
        listed[0].weather_analysis.as_ref().unwrap()["impact"],
        "low"
    );
    assert_eq!(
        fx.store
            .ai_reports_for_permit(&fx.permit_id, "test-company-a")
            .unwrap()
            .len(),
        1
    );
    assert!(fx.store.ai_reports("test-company-b").unwrap().is_empty());
    assert!(fx.store.ai_report(&report.id, "test-company-b").is_none());
    assert!(fx
        .store
        .ai_reports_for_permit(&fx.permit_id, "test-company-b")
        .unwrap_err()
        .to_string()
        .contains("当前企业"));

    let before = fx.permit();
    let unavailable = fx
        .store
        .trigger_ai_analysis(&fx.permit_id, "test-company-a")
        .unwrap_err();
    assert_eq!(unavailable.code(), Some("FEATURE_UNAVAILABLE"));
    assert_eq!(unavailable.to_string(), "危险作业 AI 分析功能尚未实现");
    assert_eq!(fx.permit(), before);
    assert_eq!(fx.permit().status, WorkPermitStatus::Draft);
    assert_eq!(
        fx.store
            .trigger_ai_analysis("  ", "test-company-a")
            .unwrap_err()
            .code(),
        Some("INVALID_PARAMS")
    );
}

#[test]
fn opening_the_permit_store_does_not_write_schema_version_13() {
    let dir = std::env::temp_dir().join(format!("vault-permits-schema-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("permits.db");
    let _store = MemoryStore::open(&path).unwrap();
    let conn = rusqlite::Connection::open(&path).unwrap();
    let version: Result<String, _> = conn.query_row(
        "SELECT value FROM settings WHERE key = 'schema_version'",
        [],
        |row| row.get(0),
    );
    assert!(version.is_err());
}

#[test]
fn sqlite_file_reopen_keeps_the_permit_and_standard_types() {
    let dir = std::env::temp_dir().join(format!("vault-permits-db-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("permits.db");
    let permit_id = {
        let mut store = MemoryStore::open(&path).unwrap();
        assert_eq!(store.work_types().len(), 8);
        let hot = store.work_type("wt-hot-work").unwrap();
        store
            .create_work_permit(NewWorkPermit {
                work_type_id: hot.id,
                work_location: "车间".into(),
                work_start_time: local_millis(2030, 6, 14, 0, 0, 0, 0),
                work_end_time: local_millis(2030, 6, 15, 0, 0, 0, 0),
                work_content: "动火".into(),
                work_area_description: None,
                applicant_name: "甲".into(),
                applicant_department: None,
                applicant_phone: None,
                company_id: "company".into(),
            })
            .unwrap()
            .id
    };
    let store = MemoryStore::open(&path).unwrap();
    let permit = store.work_permit(&permit_id, "company").unwrap();
    assert_eq!(permit.work_location, "车间");
    assert_eq!(permit.work_type_name, "动火作业");
    assert_eq!(permit.revision, 0);
}

fn visit(dir: &std::path::Path, files: &mut Vec<std::path::PathBuf>) {
    for entry in std::fs::read_dir(dir).unwrap() {
        let entry = entry.unwrap();
        let path = entry.path();
        if path.is_dir() {
            visit(&path, files);
        } else if path.extension().and_then(|ext| ext.to_str()) == Some("rs") {
            files.push(path);
        }
    }
}
