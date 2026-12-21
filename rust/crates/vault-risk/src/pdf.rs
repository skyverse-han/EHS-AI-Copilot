use crate::db::Data;
use crate::error::AppError;
use crate::snapshot::{
    read_risk_export_snapshot, ActiveCompany, RiskExportSnapshot, SnapshotLimits, MAX_HTML_BYTES,
    MAX_ROWS, SIZE_ERROR,
};
use crate::types::normalize_legal_basis;

const HAZARD: &[(&str, &str)] = &[
    ("energy", "能量类"),
    ("material", "物质类"),
    ("behavior", "行为类"),
    ("environment", "环境类"),
];
const EVAL: &[(&str, &str)] = &[("lec", "LEC 作业条件危险性评价"), ("matrix", "风险矩阵")];
const HIERARCHY: &[(&str, &str)] = &[
    ("eliminate", "消除"),
    ("substitute", "替代"),
    ("engineering", "工程控制"),
    ("administrative", "管理措施"),
    ("ppe", "个人防护"),
];
const CONTROL: &[(&str, &str)] = &[
    ("company", "公司级"),
    ("workshop", "车间级"),
    ("team", "班组级"),
    ("post", "岗位级"),
];
const FREQUENCY: &[(&str, &str)] = &[
    ("daily", "每日"),
    ("weekly", "每周"),
    ("monthly", "每月"),
    ("quarterly", "每季度"),
    ("yearly", "每年"),
];

pub struct PdfRequest<'a> {
    pub company_id: &'a str,
    pub session_company_id: &'a str,
    pub active_company: Option<ActiveCompany<'a>>,
    pub now_ms: i64,
    pub cancel_reason: Option<&'a str>,
}

pub fn generate_risk_pdf(data: &Data, request: PdfRequest<'_>) -> Result<Vec<u8>, AppError> {
    if let Some(reason) = request.cancel_reason {
        return Err(AppError::new("USER_CANCELED", reason));
    }
    let text = render_risk_report_text(data, &request)?;
    Ok(write_pdf(&text))
}

pub fn render_risk_report_text(data: &Data, request: &PdfRequest<'_>) -> Result<String, AppError> {
    let snapshot = load_snapshot(data, request)?;
    let _html_len = html_byte_length(&snapshot, request.company_id)?;
    Ok(plain_text(&snapshot, request.company_id))
}

fn load_snapshot(data: &Data, request: &PdfRequest<'_>) -> Result<RiskExportSnapshot, AppError> {
    let limits = SnapshotLimits {
        max_rows: MAX_ROWS,
        max_text_bytes: MAX_HTML_BYTES,
        error_message: SIZE_ERROR.to_string(),
    };
    read_risk_export_snapshot(
        data,
        request.session_company_id,
        request.company_id,
        request.active_company.as_ref(),
        Some(&limits),
        iso_millis(request.now_ms),
    )
}

fn iso_millis(ms: i64) -> String {
    chrono::DateTime::from_timestamp_millis(ms)
        .map(|time| time.to_rfc3339_opts(chrono::SecondsFormat::Millis, true))
        .unwrap_or_else(|| "1970-01-01T00:00:00.000Z".to_string())
}

fn display_label(labels: &[(&str, &str)], value: &str) -> String {
    labels
        .iter()
        .find(|(key, _)| *key == value)
        .map(|(_, label)| (*label).to_string())
        .unwrap_or_else(|| value.to_string())
}

fn show(value: Option<&str>) -> String {
    match value {
        Some(text) if !text.trim().is_empty() => text.to_string(),
        _ => "—".to_string(),
    }
}

fn show_number(value: Option<f64>) -> String {
    match value {
        Some(number) => format_number(number),
        None => "—".to_string(),
    }
}

fn format_number(number: f64) -> String {
    if number.fract() == 0.0 && number.abs() < 1e15 {
        format!("{}", number as i64)
    } else {
        number.to_string()
    }
}

pub fn plain_text(snapshot: &RiskExportSnapshot, company_id: &str) -> String {
    let mut counts = [0usize; 4];
    let mut ungraded = 0usize;
    for risk in &snapshot.risks {
        match risk.risk_level.as_str() {
            "red" => counts[0] += 1,
            "orange" => counts[1] += 1,
            "yellow" => counts[2] += 1,
            "blue" => counts[3] += 1,
            _ => ungraded += 1,
        }
    }
    let mut lines = vec![
        "ComplianceVault 合规管理系统".to_string(),
        "风险分级管控与隐患排查报告".to_string(),
        format!("企业 {}", snapshot.name),
        format!("企业 ID {}", company_id),
        format!("生成时间 {}", snapshot.time),
        "汇总".to_string(),
        format!("作业活动 {}", snapshot.activity_count),
        format!("风险 {}", snapshot.risks.len()),
        format!("管控措施 {}", snapshot.controls.len()),
        format!("排查项 {}", snapshot.inspections.len()),
        format!(
            "重大风险 {}　较大风险 {}　一般风险 {}　低风险 {}　未分级 {}",
            counts[0], counts[1], counts[2], counts[3], ungraded
        ),
        "LEC D=L×E×C。评分、矩阵参数及风险等级均取自已保存记录。".to_string(),
        "风险明细".to_string(),
    ];
    if snapshot.risks.is_empty() {
        lines.push("暂无风险记录。".to_string());
    }
    for risk in &snapshot.risks {
        let legal = normalize_legal_basis(risk.legal_basis.as_deref());
        let level = if crate::snapshot::RISK_LEVELS
            .iter()
            .any(|(key, _)| *key == risk.risk_level)
        {
            display_label(crate::snapshot::RISK_LEVELS, &risk.risk_level)
        } else if risk.risk_level.is_empty() {
            "未分级".to_string()
        } else {
            display_label(crate::snapshot::RISK_LEVELS, &risk.risk_level)
        };
        lines.push(format!(
            "风险 ID {} · 活动 ID {}",
            risk.id, risk.activity_id
        ));
        lines.push(format!("作业活动 {}", risk.activity_name));
        lines.push(format!("危险源 {}", risk.hazard_source));
        lines.push(format!(
            "危险源类别 {}",
            display_label(HAZARD, &risk.hazard_category)
        ));
        lines.push(format!("事故类型 {}", risk.accident_type));
        lines.push(format!(
            "评价方法 {}",
            display_label(EVAL, &risk.eval_method)
        ));
        lines.push(format!(
            "风险等级 {}",
            if risk.risk_level.is_empty() {
                "未分级".to_string()
            } else {
                level
            }
        ));
        lines.push(format!(
            "LEC　L {}　E {}　C {}　D {}",
            show_number(risk.lec_l),
            show_number(risk.lec_e),
            show_number(risk.lec_c),
            show_number(risk.lec_d)
        ));
        lines.push(format!(
            "矩阵可能性 {}",
            show(risk.matrix_likelihood.as_deref())
        ));
        lines.push(format!(
            "矩阵严重性 {}",
            show(risk.matrix_severity.as_deref())
        ));
        lines.push(format!("矩阵等级 {}", show(risk.matrix_level.as_deref())));
        if legal.is_empty() {
            lines.push("法规依据 —".to_string());
        } else {
            lines.push("法规依据".to_string());
            lines.extend(legal);
        }
    }
    lines.push("管控措施".to_string());
    if snapshot.controls.is_empty() {
        lines.push("暂无管控措施。".to_string());
    }
    for control in &snapshot.controls {
        let risk = snapshot
            .risks
            .iter()
            .find(|risk| risk.id == control.risk_item_id);
        lines.push(format!("措施 ID {}", control.id));
        if let Some(risk) = risk {
            lines.push(format!(
                "风险 ID {} · 活动 ID {}",
                risk.id, risk.activity_id
            ));
            lines.push(format!("作业活动 {}", risk.activity_name));
            lines.push(format!("危险源 {}", risk.hazard_source));
        }
        lines.push(format!("措施内容 {}", control.content));
        lines.push(format!(
            "控制层级 {}",
            display_label(HIERARCHY, &control.hierarchy)
        ));
        lines.push(format!(
            "管控层级 {}",
            display_label(CONTROL, &control.control_level)
        ));
        lines.push(format!(
            "责任岗位 {}",
            show(control.responsible_role.as_deref())
        ));
    }
    lines.push("隐患排查模板".to_string());
    if snapshot.inspections.is_empty() {
        lines.push("暂无隐患排查项。".to_string());
    }
    for item in &snapshot.inspections {
        lines.push(format!("排查项 ID {}", item.id));
        lines.push(format!(
            "风险 ID {} · 活动 ID {}",
            item.risk_item_id, item.activity_id
        ));
        lines.push(format!("作业活动 {}", item.activity_name));
        lines.push(format!("危险源 {}", item.hazard_source));
        lines.push(format!("检查内容 {}", item.content));
        lines.push(format!("检查标准 {}", item.standard));
        lines.push(format!("检查方式 {}", show(item.method.as_deref())));
        lines.push(format!(
            "频次 {}",
            display_label(FREQUENCY, &item.frequency)
        ));
        lines.push(format!(
            "管控层级 {}",
            display_label(CONTROL, &item.control_level)
        ));
        lines.push(format!(
            "责任岗位 {}",
            show(item.responsible_role.as_deref())
        ));
    }
    lines.push("ComplianceVault 合规管理系统 · 本报告仅供内部参考".to_string());
    lines.join("\n")
}

fn escape_html(value: &str) -> String {
    let mut out = String::new();
    for ch in value.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(ch),
        }
    }
    out
}

fn html_byte_length(snapshot: &RiskExportSnapshot, company_id: &str) -> Result<usize, AppError> {
    let mut html = String::from("<!doctype html><title>风险分级管控与隐患排查报告</title>");
    html.push_str(&escape_html(&snapshot.name));
    html.push_str(company_id);
    html.push_str(&escape_html(&snapshot.time));
    let mut append = |fragment: String| -> Result<(), AppError> {
        if html.len() + fragment.len() > MAX_HTML_BYTES {
            return Err(crate::error::invalid(SIZE_ERROR));
        }
        html.push_str(&fragment);
        Ok(())
    };
    for risk in &snapshot.risks {
        let mut fragment = escape_html(&risk.hazard_source);
        fragment.push_str(&escape_html(&risk.activity_name));
        for line in normalize_legal_basis(risk.legal_basis.as_deref()) {
            fragment.push_str("<li>");
            fragment.push_str(&escape_html(&line));
            fragment.push_str("</li>");
        }
        append(fragment)?;
    }
    for control in &snapshot.controls {
        append(escape_html(&control.content))?;
    }
    for item in &snapshot.inspections {
        let mut fragment = escape_html(&item.content);
        fragment.push_str(&escape_html(&item.standard));
        append(fragment)?;
    }
    Ok(html.len())
}

pub fn write_pdf(report: &str) -> Vec<u8> {
    let stream = report.as_bytes();
    let mut objects: Vec<Vec<u8>> = Vec::new();
    objects.push(b"<< /Type /Catalog /Pages 2 0 R /Names << /EmbeddedFiles 5 0 R >> >>".to_vec());
    objects.push(b"<< /Type /Pages /Count 1 /Kids [3 0 R] >>".to_vec());
    objects.push(b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 6 0 R >> >> >>".to_vec());
    let page_stream = b"BT /F1 12 Tf 48 800 Td (ComplianceVault risk report) Tj ET\n".to_vec();
    let mut file_obj = format!(
        "<< /Type /EmbeddedFile /Subtype /text#2Fplain /Length {} >>\nstream\n",
        stream.len()
    )
    .into_bytes();
    file_obj.extend_from_slice(stream);
    if !stream.ends_with(b"\n") {
        file_obj.push(b'\n');
    }
    file_obj.extend_from_slice(b"endstream");
    objects.push(page_stream);
    objects.push(file_obj);
    objects.push(b"<< /Names [(risk-report.txt) 7 0 R] >>".to_vec());
    objects.push(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".to_vec());
    objects.push(b"<< /Type /Filespec /F (risk-report.txt) /EF << /F 5 0 R >> >>".to_vec());
    let mut output = b"%PDF-1.4\n".to_vec();
    let mut offsets = vec![0u64];
    for (index, object) in objects.iter().enumerate() {
        offsets.push(output.len() as u64);
        output.extend_from_slice(format!("{} 0 obj\n", index + 1).as_bytes());
        output.extend_from_slice(object);
        output.extend_from_slice(b"\nendobj\n");
    }
    let xref = output.len();
    output.extend_from_slice(format!("xref\n0 {}\n", objects.len() + 1).as_bytes());
    output.extend_from_slice(b"0000000000 65535 f \n");
    for offset in offsets.iter().skip(1) {
        output.extend_from_slice(format!("{offset:010} 00000 n \n").as_bytes());
    }
    output.extend_from_slice(
        format!(
            "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
            objects.len() + 1
        )
        .as_bytes(),
    );
    output
}
