use std::cell::RefCell;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use uuid::Uuid;

use crate::db::RiskDb;
use crate::error::{invalid, AppError};
use crate::hashutil::sha256_hex;
use crate::types::{
    valid_file_name, AddRemediationEvidenceInput, CreateRemediationInput, RemediationEvent,
    RemediationEvidence, RemediationEvidenceRead, RemediationOrder, RemediationOrderSummary,
    RemediationRequest, SourceSnapshot, TransitionRemediationInput, MAX_EVIDENCE_BYTES,
};

fn company(data: &crate::db::Data, company_id: &str) -> Result<(), AppError> {
    if company_id.is_empty() || data.company(company_id).is_none() {
        return Err(invalid("企业与数据库不匹配"));
    }
    Ok(())
}

fn visible(order: &RemediationOrder) -> RemediationOrder {
    let mut order = order.clone();
    order.evidence.retain(|item| item.removed_at.is_none());
    order
}

fn find_order<'a>(
    data: &'a crate::db::Data,
    company_id: &str,
    id: &str,
) -> Result<&'a RemediationOrder, AppError> {
    data.orders
        .iter()
        .find(|order| order.id == id && order.company_id == company_id)
        .ok_or_else(|| invalid("整改工单不存在"))
}

pub fn get_remediation(
    db: &RiskDb,
    company_id: &str,
    id: &str,
) -> Result<RemediationOrder, AppError> {
    db.with(|data| {
        company(data, company_id)?;
        find_order(data, company_id, id).map(visible)
    })
}

pub fn list_remediations(db: &RiskDb, company_id: &str) -> Result<Vec<RemediationOrder>, AppError> {
    db.with(|data| {
        company(data, company_id)?;
        let mut rows: Vec<_> = data
            .orders
            .iter()
            .filter(|order| order.company_id == company_id)
            .cloned()
            .collect();
        rows.sort_by(|left, right| {
            right
                .updated_at
                .cmp(&left.updated_at)
                .then(right.id.cmp(&left.id))
        });
        rows.truncate(1000);
        Ok(rows.iter().map(visible).collect())
    })
}

pub fn list_remediation_order_summaries(
    db: &RiskDb,
    company_id: &str,
) -> Result<Vec<RemediationOrderSummary>, AppError> {
    db.with(|data| {
        company(data, company_id)?;
        let mut rows: Vec<_> = data
            .orders
            .iter()
            .filter(|order| order.company_id == company_id)
            .collect();
        rows.sort_by(|left, right| {
            right
                .updated_at
                .cmp(&left.updated_at)
                .then(right.id.cmp(&left.id))
        });
        Ok(rows
            .into_iter()
            .map(|order| RemediationOrderSummary {
                id: order.id.clone(),
                title: order.title.clone(),
                responsible_person: order.responsible_person.clone(),
                deadline: order.deadline.clone(),
                status: order.status.clone(),
                revision: order.revision,
            })
            .collect())
    })
}

fn push_event(
    db: &RiskDb,
    order: &mut RemediationOrder,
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
    order.events.push(RemediationEvent {
        id: Uuid::new_v4().to_string(),
        actor: actor.to_string(),
        action: action.to_string(),
        note: note.to_string(),
        from_status: from,
        to_status: order.status.clone(),
        created_at: now,
    });
    Ok(())
}

pub fn create_remediation(
    db: &RiskDb,
    company_id: &str,
    input: CreateRemediationInput,
    now: i64,
) -> Result<RemediationOrder, AppError> {
    let input_json = serde_json::to_string(&input).map_err(|_| invalid("请求参数无效"))?;
    db.transaction(|data| {
        company(data, company_id)?;
        if let Some(existing) = data.requests.iter().find(|request| {
            request.company_id == company_id && request.request_id == input.request_id
        }) {
            if existing.input_json != input_json {
                return Err(invalid("requestId 已用于不同请求"));
            }
            return find_order(data, company_id, &existing.order_id).map(visible);
        }
        let snapshot = if input.source_kind == "article" {
            let article = data
                .article(&input.source_id)
                .ok_or_else(|| invalid("来源条款不存在或未判为不合规"))?;
            if article.is_compliant != Some(0) {
                return Err(invalid("来源条款不存在或未判为不合规"));
            }
            SourceSnapshot {
                title: if article.title.trim().is_empty() {
                    article.article_number.clone()
                } else {
                    article.title.clone()
                },
                content: article.content.clone(),
            }
        } else {
            let execution = data
                .executions
                .iter()
                .find(|item| item.id == input.source_id && item.company_id == company_id)
                .ok_or_else(|| invalid("检查执行不存在"))?;
            if execution.result != "issue" {
                return Err(invalid("检查执行没有发现问题"));
            }
            SourceSnapshot {
                title: execution.source_snapshot.title.clone(),
                content: format!(
                    "{}\n发现：{}",
                    execution.source_snapshot.content, execution.note
                ),
            }
        };
        let active_id = data
            .orders
            .iter()
            .find(|order| {
                order.company_id == company_id
                    && order.source_kind == input.source_kind
                    && order.source_id == input.source_id
                    && order.status != "closed"
            })
            .map(|order| order.id.clone());
        let order_id = if let Some(id) = active_id {
            id
        } else {
            let id = Uuid::new_v4().to_string();
            let mut order = RemediationOrder {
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
            push_event(db, &mut order, &input.actor, "create", "", None, now)?;
            data.orders.push(order);
            id
        };
        data.requests.push(RemediationRequest {
            company_id: company_id.to_string(),
            request_id: input.request_id.clone(),
            order_id: order_id.clone(),
            input_json,
        });
        find_order(data, company_id, &order_id).map(visible)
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
    let bytes = match fs::read(&file) {
        Ok(bytes) => bytes,
        Err(err) if err.kind() == ErrorKind::NotFound => return Err(invalid("附件文件缺失")),
        Err(_) => return Err(invalid("附件文件缺失")),
    };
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

fn editable(order: &RemediationOrder, expected: i64) -> Result<(), AppError> {
    require_revision(order, expected)?;
    if order.status != "open" && order.status != "in_progress" {
        return Err(invalid("待复查或关闭后不能修改附件"));
    }
    Ok(())
}

pub fn transition_remediation(
    db: &RiskDb,
    company_id: &str,
    input: TransitionRemediationInput,
    now: i64,
) -> Result<RemediationOrder, AppError> {
    let root = db.evidence_root.clone();
    db.transaction(|data| {
        company(data, company_id)?;
        let index = data
            .orders
            .iter()
            .position(|order| order.id == input.id && order.company_id == company_id)
            .ok_or_else(|| invalid("整改工单不存在"))?;
        require_revision(&data.orders[index], input.expected_revision)?;
        let allowed = match input.action.as_str() {
            "start" => "open",
            "submit" => "in_progress",
            "close" => "pending_review",
            "return" => "pending_review",
            _ => return Err(invalid("当前状态不允许此操作")),
        };
        if data.orders[index].status != allowed {
            return Err(invalid("当前状态不允许此操作"));
        }
        if input.action != "start" && input.note.trim().is_empty() {
            return Err(invalid("必须填写操作说明"));
        }
        if input.action == "submit" || input.action == "close" {
            let evidence: Vec<_> = data.orders[index]
                .evidence
                .iter()
                .filter(|item| item.removed_at.is_none())
                .cloned()
                .collect();
            if evidence.is_empty() {
                return Err(invalid("必须提供整改附件"));
            }
            for item in &evidence {
                verified(&root, item)?;
            }
        }
        let from = data.orders[index].status.clone();
        data.orders[index].status = match input.action.as_str() {
            "start" | "return" => "in_progress",
            "submit" => "pending_review",
            _ => "closed",
        }
        .to_string();
        data.orders[index].revision += 1;
        data.orders[index].updated_at = now;
        let actor = input.actor.clone();
        let action = input.action.clone();
        let note = input.note.clone();
        push_event(
            db,
            &mut data.orders[index],
            &actor,
            &action,
            &note,
            Some(from),
            now,
        )?;
        Ok(visible(&data.orders[index]))
    })
}

pub fn add_remediation_evidence(
    db: &RiskDb,
    company_id: &str,
    input: AddRemediationEvidenceInput,
    now: i64,
) -> Result<RemediationOrder, AppError> {
    if !valid_file_name(&input.file_name) {
        return Err(invalid("请求参数无效"));
    }
    if input.bytes.is_empty() || input.bytes.len() > MAX_EVIDENCE_BYTES {
        return Err(invalid("附件需为1字节至20MB"));
    }
    if chars_too_long(&input.note) {
        return Err(invalid("请求参数无效"));
    }
    let written: RefCell<Option<PathBuf>> = RefCell::new(None);
    let root = db.evidence_root.clone();
    let result = db.transaction(|data| {
        company(data, company_id)?;
        let index = data
            .orders
            .iter()
            .position(|order| order.id == input.order_id && order.company_id == company_id)
            .ok_or_else(|| invalid("整改工单不存在"))?;
        editable(&data.orders[index], input.expected_revision)?;
        let id = Uuid::new_v4().to_string();
        let path = evidence_path(&root, &id)?;
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
            .map_err(|_| invalid("附件文件无效"))?;
        use std::io::Write;
        file.write_all(&input.bytes)
            .map_err(|_| invalid("附件文件无效"))?;
        *written.borrow_mut() = Some(path);
        let evidence = RemediationEvidence {
            id,
            order_id: data.orders[index].id.clone(),
            file_name: input.file_name.clone(),
            sha256: sha256_hex(&input.bytes),
            byte_size: input.bytes.len() as u64,
            note: input.note.clone(),
            created_at: now,
            removed_at: None,
        };
        let file_name = evidence.file_name.clone();
        data.orders[index].evidence.push(evidence);
        data.orders[index].revision += 1;
        data.orders[index].updated_at = now;
        let status = data.orders[index].status.clone();
        push_event(
            db,
            &mut data.orders[index],
            "本机操作",
            "add_evidence",
            &file_name,
            Some(status),
            now,
        )?;
        Ok(visible(&data.orders[index]))
    });
    if result.is_err() {
        if let Some(path) = written.borrow().as_ref() {
            let _ = fs::remove_file(path);
        }
    }
    result
}

fn chars_too_long(value: &str) -> bool {
    value.chars().count() > crate::types::MAX_NOTE
}

pub fn remove_remediation_evidence(
    db: &RiskDb,
    company_id: &str,
    evidence_id: &str,
    expected_revision: i64,
    now: i64,
) -> Result<RemediationOrder, AppError> {
    db.transaction(|data| {
        company(data, company_id)?;
        let located = data.orders.iter().enumerate().find_map(|(index, order)| {
            order
                .evidence
                .iter()
                .find(|item| item.id == evidence_id && item.removed_at.is_none())
                .map(|item| (index, item.file_name.clone(), order.company_id.clone()))
        });
        let Some((index, file_name, owner)) = located else {
            return Err(invalid("附件不存在"));
        };
        if owner != company_id {
            return Err(invalid("附件不存在"));
        }
        editable(&data.orders[index], expected_revision)?;
        let evidence = data.orders[index]
            .evidence
            .iter_mut()
            .find(|item| item.id == evidence_id)
            .unwrap();
        evidence.removed_at = Some(now);
        data.orders[index].revision += 1;
        data.orders[index].updated_at = now;
        let status = data.orders[index].status.clone();
        push_event(
            db,
            &mut data.orders[index],
            "本机操作",
            "remove_evidence",
            &file_name,
            Some(status),
            now,
        )?;
        Ok(visible(&data.orders[index]))
    })
}

pub fn read_remediation_evidence(
    db: &RiskDb,
    company_id: &str,
    evidence_id: &str,
) -> Result<RemediationEvidenceRead, AppError> {
    let (file_name, sha256, evidence) = db.with(|data| -> Result<_, AppError> {
        company(data, company_id)?;
        let located = data.orders.iter().find_map(|order| {
            order
                .evidence
                .iter()
                .find(|item| item.id == evidence_id && item.removed_at.is_none())
                .map(|item| (order.company_id.clone(), item.clone()))
        });
        let Some((owner, evidence)) = located else {
            return Err(invalid("附件不存在"));
        };
        if owner != company_id {
            return Err(invalid("附件不存在"));
        }
        let _ = find_order(data, company_id, &evidence.order_id)?;
        Ok((
            evidence.file_name.clone(),
            evidence.sha256.clone(),
            evidence,
        ))
    })?;
    let bytes = verified(&db.evidence_root, &evidence)?;
    Ok(RemediationEvidenceRead {
        file_name,
        bytes,
        sha256,
    })
}

pub fn evidence_removed_at(db: &RiskDb, evidence_id: &str) -> Option<i64> {
    db.with(|data| {
        data.orders
            .iter()
            .flat_map(|order| order.evidence.iter())
            .find(|item| item.id == evidence_id)
            .and_then(|item| item.removed_at)
    })
}

pub fn article_compliance(db: &RiskDb, article_id: &str) -> Option<(Option<i64>, String)> {
    db.with(|data| {
        data.article(article_id)
            .map(|article| (article.is_compliant, article.assessment_status.clone()))
    })
}
