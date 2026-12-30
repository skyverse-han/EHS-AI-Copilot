use std::cell::RefCell;
use std::fs;
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};

use uuid::Uuid;

use crate::db::RiskDb;
use crate::error::{invalid, AppError};
use crate::hashutil::sha256_hex;
use crate::repo::{self, require_company};
use crate::types::{
    valid_file_name, AddRemediationEvidenceInput, CreateRemediationInput, RemediationEvent,
    RemediationEvidence, RemediationEvidenceRead, RemediationOrder, RemediationOrderSummary,
    RemediationRequest, SourceSnapshot, TransitionRemediationInput, MAX_EVIDENCE_BYTES, MAX_NOTE,
};

fn push_event(
    db: &RiskDb,
    conn: &rusqlite::Connection,
    order: &RemediationOrder,
    actor: &str,
    action: &str,
    note: &str,
    from: Option<String>,
    now: i64,
) -> Result<(), AppError> {
    if db.fail_next_event.get() {
        db.fail_next_event.set(false);
        return Err(invalid("forced event failure"));
    }
    repo::insert_event(
        conn,
        &order.id,
        &RemediationEvent {
            id: Uuid::new_v4().to_string(),
            actor: actor.to_string(),
            action: action.to_string(),
            note: note.to_string(),
            from_status: from,
            to_status: order.status.clone(),
            created_at: now,
        },
    )
}

pub fn get_remediation(
    db: &RiskDb,
    company_id: &str,
    id: &str,
) -> Result<RemediationOrder, AppError> {
    db.with_conn(|conn| {
        require_company(conn, company_id)?;
        repo::load_order(conn, company_id, id)?.ok_or_else(|| invalid("整改工单不存在"))
    })
}

pub fn list_remediations(db: &RiskDb, company_id: &str) -> Result<Vec<RemediationOrder>, AppError> {
    db.with_conn(|conn| {
        require_company(conn, company_id)?;
        let mut ids = repo::list_order_ids(conn, company_id)?;
        ids.truncate(1000);
        ids.into_iter()
            .map(|(id, _)| {
                repo::load_order(conn, company_id, &id)?.ok_or_else(|| invalid("整改工单不存在"))
            })
            .collect()
    })
}

pub fn list_remediation_order_summaries(
    db: &RiskDb,
    company_id: &str,
) -> Result<Vec<RemediationOrderSummary>, AppError> {
    db.with_conn(|conn| {
        require_company(conn, company_id)?;
        repo::list_order_ids(conn, company_id)?
            .into_iter()
            .map(|(id, _)| {
                let order = repo::load_order(conn, company_id, &id)?
                    .ok_or_else(|| invalid("整改工单不存在"))?;
                Ok(RemediationOrderSummary {
                    id: order.id,
                    title: order.title,
                    responsible_person: order.responsible_person,
                    deadline: order.deadline,
                    status: order.status,
                    revision: order.revision,
                })
            })
            .collect()
    })
}

fn parse_calendar_day(value: &str) -> Result<chrono::NaiveDate, AppError> {
    let date = chrono::NaiveDate::parse_from_str(value, "%Y-%m-%d")
        .map_err(|_| invalid("日期无效"))?;
    if date.format("%Y-%m-%d").to_string() != value {
        return Err(invalid("日期无效"));
    }
    Ok(date)
}

fn format_day(date: chrono::NaiveDate) -> String {
    date.format("%Y-%m-%d").to_string()
}

/// 与原整改工作台一致：未关闭、有截止日期、截止日期早于本地日历日。
pub fn is_remediation_overdue(deadline: &str, status: &str, today: &str) -> bool {
    status != "closed" && !deadline.is_empty() && deadline < today
}

fn due_soon_last_day(today: chrono::NaiveDate) -> Result<String, AppError> {
    today
        .checked_add_days(chrono::Days::new(7))
        .map(format_day)
        .ok_or_else(|| invalid("日期无效"))
}

fn sort_by_deadline(orders: &mut [RemediationOrderSummary]) {
    orders.sort_by(|left, right| left.deadline.cmp(&right.deadline));
}

fn is_due_soon(deadline: &str, status: &str, today: &str, last_day: &str) -> bool {
    status != "closed" && !deadline.is_empty() && deadline >= today && deadline <= last_day
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RemediationQueues {
    pub all: Vec<RemediationOrderSummary>,
    pub review: Vec<RemediationOrderSummary>,
    pub upcoming: Vec<RemediationOrderSummary>,
    pub overdue: Vec<RemediationOrderSummary>,
}

pub fn list_remediation_queues(
    db: &RiskDb,
    company_id: &str,
    today: &str,
) -> Result<RemediationQueues, AppError> {
    let today_date = parse_calendar_day(today)?;
    let last_day = due_soon_last_day(today_date)?;
    let all = list_remediation_order_summaries(db, company_id)?;
    let mut review = Vec::new();
    let mut upcoming = Vec::new();
    let mut overdue = Vec::new();
    for order in &all {
        if order.status == "pending_review" {
            review.push(order.clone());
        }
        if order.status == "closed" || order.deadline.is_empty() {
            continue;
        }
        if is_remediation_overdue(&order.deadline, &order.status, today) {
            overdue.push(order.clone());
        } else if is_due_soon(&order.deadline, &order.status, today, &last_day) {
            upcoming.push(order.clone());
        }
    }
    sort_by_deadline(&mut upcoming);
    sort_by_deadline(&mut overdue);
    Ok(RemediationQueues {
        all,
        review,
        upcoming,
        overdue,
    })
}

pub fn list_overdue_remediations(
    db: &RiskDb,
    company_id: &str,
    today: &str,
) -> Result<Vec<RemediationOrderSummary>, AppError> {
    Ok(list_remediation_queues(db, company_id, today)?.overdue)
}

pub fn list_due_soon_remediations(
    db: &RiskDb,
    company_id: &str,
    today: &str,
) -> Result<Vec<RemediationOrderSummary>, AppError> {
    Ok(list_remediation_queues(db, company_id, today)?.upcoming)
}

pub fn create_remediation(
    db: &RiskDb,
    company_id: &str,
    input: CreateRemediationInput,
    now: i64,
) -> Result<RemediationOrder, AppError> {
    let input_json = serde_json::to_string(&input).map_err(|_| invalid("请求参数无效"))?;
    db.transaction(|conn| {
        require_company(conn, company_id)?;
        if let Some(existing) = repo::request_by_id(conn, company_id, &input.request_id)? {
            if existing.input_json != input_json {
                return Err(invalid("requestId 已用于不同请求"));
            }
            return repo::load_order(conn, company_id, &existing.order_id)?
                .ok_or_else(|| invalid("整改工单不存在"));
        }
        let snapshot = if input.source_kind == "article" {
            let article = repo::article(conn, &input.source_id)?
                .ok_or_else(|| invalid("来源条款不存在或未判为不合规"))?;
            if article.is_compliant != Some(0) {
                return Err(invalid("来源条款不存在或未判为不合规"));
            }
            SourceSnapshot {
                title: if article.title.trim().is_empty() {
                    article.article_number
                } else {
                    article.title
                },
                content: article.content,
            }
        } else {
            let execution = repo::execution(conn, company_id, &input.source_id)?
                .ok_or_else(|| invalid("检查执行不存在"))?;
            if execution.result != "issue" {
                return Err(invalid("检查执行没有发现问题"));
            }
            SourceSnapshot {
                title: execution.source_snapshot.title,
                content: format!(
                    "{}\n发现：{}",
                    execution.source_snapshot.content, execution.note
                ),
            }
        };
        let order_id = if let Some(id) =
            repo::active_order_id(conn, company_id, &input.source_kind, &input.source_id)?
        {
            id
        } else {
            let id = Uuid::new_v4().to_string();
            let order = RemediationOrder {
                id: id.clone(),
                company_id: company_id.to_string(),
                source_kind: input.source_kind.clone(),
                source_id: input.source_id.clone(),
                source_snapshot: snapshot,
                title: input.title.clone(),
                description: input.description.clone(),
                responsible_person: input.responsible_person.clone(),
                deadline: input.deadline.clone(),
                plan: input.plan.clone(),
                status: "open".to_string(),
                revision: 1,
                created_at: now,
                updated_at: now,
                events: Vec::new(),
                evidence: Vec::new(),
            };
            repo::insert_order(conn, &order)?;
            push_event(db, conn, &order, &input.actor, "create", "", None, now)?;
            id
        };
        repo::insert_request(
            conn,
            &RemediationRequest {
                company_id: company_id.to_string(),
                request_id: input.request_id.clone(),
                order_id: order_id.clone(),
                input_json,
            },
        )?;
        repo::load_order(conn, company_id, &order_id)?.ok_or_else(|| invalid("整改工单不存在"))
    })
}

fn evidence_path(root: &Path, id: &str) -> Result<PathBuf, AppError> {
    if id.len() != 36 || !id.chars().all(|ch| ch.is_ascii_hexdigit() || ch == '-') {
        return Err(invalid("附件ID无效"));
    }
    let dir = root.join("evidence");
    if symlink_dir(&dir)? {
        return Err(invalid("附件目录不能是链接"));
    }
    fs::create_dir_all(&dir).map_err(|_| invalid("附件目录不能是链接"))?;
    let sub = dir.join("remediation");
    if symlink_dir(&sub)? {
        return Err(invalid("附件目录不能是链接"));
    }
    fs::create_dir_all(&sub).map_err(|_| invalid("附件目录不能是链接"))?;
    let file = sub.join(id);
    if let Ok(meta) = fs::symlink_metadata(&file) {
        if meta.file_type().is_symlink() || !meta.file_type().is_file() {
            return Err(invalid("附件文件无效"));
        }
    }
    Ok(file)
}

fn symlink_dir(path: &Path) -> Result<bool, AppError> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.file_type().is_symlink() => Ok(true),
        Ok(_) => Ok(false),
        Err(err) if err.kind() == ErrorKind::NotFound => Ok(false),
        Err(_) => Err(invalid("附件目录不能是链接")),
    }
}

fn verified(root: &Path, evidence: &RemediationEvidence) -> Result<Vec<u8>, AppError> {
    let file = evidence_path(root, &evidence.id)?;
    let bytes = fs::read(&file).map_err(|_| invalid("附件文件缺失"))?;
    if bytes.len() as u64 != evidence.byte_size || sha256_hex(&bytes) != evidence.sha256 {
        return Err(invalid("附件校验失败"));
    }
    Ok(bytes)
}

fn require_revision(order: &RemediationOrder, expected: i64) -> Result<(), AppError> {
    if order.revision != expected {
        Err(invalid("工单已更新，请刷新后重试"))
    } else {
        Ok(())
    }
}

pub fn transition_remediation(
    db: &RiskDb,
    company_id: &str,
    input: TransitionRemediationInput,
    now: i64,
) -> Result<RemediationOrder, AppError> {
    let root = db.data_path().to_path_buf();
    db.transaction(|conn| {
        require_company(conn, company_id)?;
        let mut order = repo::load_order(conn, company_id, &input.id)?
            .ok_or_else(|| invalid("整改工单不存在"))?;
        require_revision(&order, input.expected_revision)?;
        let allowed = match input.action.as_str() {
            "start" => "open",
            "submit" => "in_progress",
            "close" | "return" => "pending_review",
            _ => return Err(invalid("当前状态不允许此操作")),
        };
        if order.status != allowed {
            return Err(invalid("当前状态不允许此操作"));
        }
        if input.action != "start" && input.note.trim().is_empty() {
            return Err(invalid("必须填写操作说明"));
        }
        if input.action == "submit" || input.action == "close" {
            if order.evidence.is_empty() {
                return Err(invalid("必须提供整改附件"));
            }
            for item in &order.evidence {
                verified(&root, item)?;
            }
        }
        let from = order.status.clone();
        order.status = match input.action.as_str() {
            "start" | "return" => "in_progress",
            "submit" => "pending_review",
            _ => "closed",
        }
        .to_string();
        order.revision += 1;
        order.updated_at = now;
        repo::update_order(conn, &order)?;
        push_event(
            db,
            conn,
            &order,
            &input.actor,
            &input.action,
            &input.note,
            Some(from),
            now,
        )?;
        repo::load_order(conn, company_id, &order.id)?.ok_or_else(|| invalid("整改工单不存在"))
    })
}

pub fn add_remediation_evidence(
    db: &RiskDb,
    company_id: &str,
    input: AddRemediationEvidenceInput,
    now: i64,
) -> Result<RemediationOrder, AppError> {
    if !valid_file_name(&input.file_name) || input.note.chars().count() > MAX_NOTE {
        return Err(invalid("请求参数无效"));
    }
    if input.bytes.is_empty() || input.bytes.len() > MAX_EVIDENCE_BYTES {
        return Err(invalid("附件需为1字节至20MB"));
    }
    let written = RefCell::new(None);
    let root = db.data_path().to_path_buf();
    let result = db.transaction(|conn| {
        require_company(conn, company_id)?;
        let mut order = repo::load_order(conn, company_id, &input.order_id)?
            .ok_or_else(|| invalid("整改工单不存在"))?;
        require_revision(&order, input.expected_revision)?;
        if order.status != "open" && order.status != "in_progress" {
            return Err(invalid("待复查或关闭后不能修改附件"));
        }
        let id = Uuid::new_v4().to_string();
        let path = evidence_path(&root, &id)?;
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
            .map_err(|_| invalid("附件文件无效"))?;
        file.write_all(&input.bytes)
            .map_err(|_| invalid("附件文件无效"))?;
        *written.borrow_mut() = Some(path);
        let evidence = RemediationEvidence {
            id,
            order_id: order.id.clone(),
            file_name: input.file_name.clone(),
            sha256: sha256_hex(&input.bytes),
            byte_size: input.bytes.len() as u64,
            note: input.note.clone(),
            created_at: now,
            removed_at: None,
        };
        let file_name = evidence.file_name.clone();
        repo::insert_evidence(conn, &evidence)?;
        order.revision += 1;
        order.updated_at = now;
        let status = order.status.clone();
        repo::update_order(conn, &order)?;
        push_event(
            db,
            conn,
            &order,
            "本机操作",
            "add_evidence",
            &file_name,
            Some(status),
            now,
        )?;
        repo::load_order(conn, company_id, &order.id)?.ok_or_else(|| invalid("整改工单不存在"))
    });
    if result.is_err() {
        if let Some(path) = written.borrow().as_ref() {
            let _ = fs::remove_file(path);
        }
    }
    result
}

pub fn remove_remediation_evidence(
    db: &RiskDb,
    company_id: &str,
    evidence_id: &str,
    expected_revision: i64,
    now: i64,
) -> Result<RemediationOrder, AppError> {
    db.transaction(|conn| {
        require_company(conn, company_id)?;
        let Some((owner, evidence)) = repo::evidence_anywhere(conn, evidence_id)? else {
            return Err(invalid("附件不存在"));
        };
        if owner != company_id || evidence.removed_at.is_some() {
            return Err(invalid("附件不存在"));
        }
        let mut order = repo::load_order(conn, company_id, &evidence.order_id)?
            .ok_or_else(|| invalid("整改工单不存在"))?;
        require_revision(&order, expected_revision)?;
        if order.status != "open" && order.status != "in_progress" {
            return Err(invalid("待复查或关闭后不能修改附件"));
        }
        repo::mark_evidence_removed(conn, evidence_id, now)?;
        order.revision += 1;
        order.updated_at = now;
        let status = order.status.clone();
        let file_name = evidence.file_name.clone();
        repo::update_order(conn, &order)?;
        push_event(
            db,
            conn,
            &order,
            "本机操作",
            "remove_evidence",
            &file_name,
            Some(status),
            now,
        )?;
        repo::load_order(conn, company_id, &order.id)?.ok_or_else(|| invalid("整改工单不存在"))
    })
}

pub fn read_remediation_evidence(
    db: &RiskDb,
    company_id: &str,
    evidence_id: &str,
) -> Result<RemediationEvidenceRead, AppError> {
    let evidence = db.with_conn(|conn| -> Result<RemediationEvidence, AppError> {
        require_company(conn, company_id)?;
        let Some((owner, evidence)) = repo::evidence_anywhere(conn, evidence_id)? else {
            return Err(invalid("附件不存在"));
        };
        if owner != company_id || evidence.removed_at.is_some() {
            return Err(invalid("附件不存在"));
        }
        let _ = repo::load_order(conn, company_id, &evidence.order_id)?
            .ok_or_else(|| invalid("整改工单不存在"))?;
        Ok(evidence)
    })?;
    let bytes = verified(db.data_path(), &evidence)?;
    Ok(RemediationEvidenceRead {
        file_name: evidence.file_name,
        bytes,
        sha256: evidence.sha256,
    })
}

pub fn evidence_removed_at(db: &RiskDb, evidence_id: &str) -> Option<i64> {
    db.with_conn(|conn| {
        repo::evidence_anywhere(conn, evidence_id)
            .ok()
            .flatten()
            .and_then(|(_, evidence)| evidence.removed_at)
    })
}

pub fn article_compliance(db: &RiskDb, article_id: &str) -> Option<(Option<i64>, String)> {
    db.with_conn(|conn| {
        repo::article(conn, article_id)
            .ok()
            .flatten()
            .map(|article| (article.is_compliant, article.assessment_status))
    })
}
