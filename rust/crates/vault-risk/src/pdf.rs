use crate::db::RiskDb;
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

pub fn generate_risk_pdf(db: &RiskDb, request: PdfRequest<'_>) -> Result<Vec<u8>, AppError> {
    if let Some(reason) = request.cancel_reason {
        return Err(AppError::new("USER_CANCELED", reason));
    }
    let text = render_risk_report_text(db, &request)?;
    Ok(write_pdf(&text))
}

pub fn render_risk_report_text(db: &RiskDb, request: &PdfRequest<'_>) -> Result<String, AppError> {
    let snapshot = load_snapshot(db, request)?;
    let _html_len = html_byte_length(&snapshot, request.company_id)?;
    Ok(plain_text(&snapshot, request.company_id))
}

fn load_snapshot(db: &RiskDb, request: &PdfRequest<'_>) -> Result<RiskExportSnapshot, AppError> {
    let limits = SnapshotLimits {
        max_rows: MAX_ROWS,
        max_text_bytes: MAX_HTML_BYTES,
        error_message: SIZE_ERROR.to_string(),
    };
    db.with_conn(|conn| {
        read_risk_export_snapshot(
            conn,
            request.session_company_id,
            request.company_id,
            request.active_company.as_ref(),
            Some(&limits),
            iso_millis(request.now_ms),
        )
    })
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

const CJK_FONT: &[u8] = include_bytes!("../../../assets/NotoSansCJKsc-Regular.otf");

pub fn write_pdf(report: &str) -> Vec<u8> {
    let face = ttf_parser::Face::parse(CJK_FONT, 0).expect("Noto Sans CJK");
    let units = face.units_per_em() as i32;
    let scale = |value: i16| -> i32 { value as i32 * 1000 / units.max(1) };
    let bbox = face.global_bounding_box();
    let mut cmap = String::from(
        "/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n",
    );
    let mut used: Vec<(u16, char)> = Vec::new();
    let mut content = String::from("BT\n/F1 11 Tf\n48 800 Td\n14 TL\n");
    for line in report.split('\n') {
        let mut hex = String::new();
        for ch in line.chars() {
            let cid = face.glyph_index(ch).map(|glyph| glyph.0).unwrap_or(0);
            if !used
                .iter()
                .any(|(existing, _)| *existing == cid && used.iter().any(|(_, seen)| *seen == ch))
            {
                if !used.iter().any(|(_, seen)| *seen == ch) {
                    used.push((cid, ch));
                }
            }
            hex.push_str(&format!("{cid:04X}"));
        }
        content.push('<');
        content.push_str(&hex);
        content.push_str("> Tj\nT*\n");
    }
    content.push_str("ET\n");
    let mut batch = Vec::new();
    for (cid, ch) in &used {
        let mut utf16 = Vec::new();
        utf16.extend(
            ch.encode_utf16(&mut [0; 2])
                .iter()
                .flat_map(|unit| unit.to_be_bytes()),
        );
        let encoded: String = utf16.iter().map(|byte| format!("{byte:02X}")).collect();
        batch.push(format!("<{cid:04X}> <{encoded}>"));
    }
    for chunk in batch.chunks(100) {
        cmap.push_str(&format!("{} beginbfchar\n", chunk.len()));
        for line in chunk {
            cmap.push_str(line);
            cmap.push('\n');
        }
        cmap.push_str("endbfchar\n");
    }
    cmap.push_str("endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n");
    let descriptor = format!(
        "<< /Type /FontDescriptor /FontName /NotoSansCJKsc-Regular /Flags 4 /FontBBox [{llx} {lly} {urx} {ury}] /ItalicAngle 0 /Ascent {ascent} /Descent {descent} /CapHeight {cap} /FontFile3 9 0 R >>",
        llx = scale(bbox.x_min),
        lly = scale(bbox.y_min),
        urx = scale(bbox.x_max),
        ury = scale(bbox.y_max),
        ascent = scale(face.ascender()),
        descent = scale(face.descender()),
        cap = scale(face.ascender()),
    );
    let mut font_file = format!(
        "<< /Length {} /Subtype /CIDFontType0C >>\nstream\n",
        CJK_FONT.len()
    )
    .into_bytes();
    font_file.extend_from_slice(CJK_FONT);
    font_file.extend_from_slice(b"\nendstream");
    let objects = vec![
        b"<< /Type /Catalog /Pages 2 0 R >>".to_vec(),
        b"<< /Type /Pages /Count 1 /Kids [3 0 R] >>".to_vec(),
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>".to_vec(),
        format!("<< /Length {} >>\nstream\n{content}endstream", content.len()).into_bytes(),
        b"<< /Type /Font /Subtype /Type0 /BaseFont /NotoSansCJKsc-Regular /Encoding /Identity-H /DescendantFonts [6 0 R] /ToUnicode 7 0 R >>".to_vec(),
        b"<< /Type /Font /Subtype /CIDFontType0 /BaseFont /NotoSansCJKsc-Regular /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor 8 0 R /DW 1000 >>".to_vec(),
        format!("<< /Length {} >>\nstream\n{cmap}endstream", cmap.len()).into_bytes(),
        descriptor.into_bytes(),
        font_file,
    ];
    assemble_pdf(&objects)
}

pub fn extract_pdf_text(pdf: &[u8]) -> String {
    let text = String::from_utf8_lossy(pdf);
    let cmap_at = text.find("begincmap").unwrap_or(0);
    let cmap_end = text[cmap_at..]
        .find("endcmap")
        .map(|index| cmap_at + index)
        .unwrap_or(text.len());
    let mut map = std::collections::HashMap::<u16, String>::new();
    for line in text[cmap_at..cmap_end].lines() {
        let Some(src_at) = line.find('<') else {
            continue;
        };
        let Some(src_end) = line[src_at + 1..].find('>') else {
            continue;
        };
        let dst_from = src_at + 1 + src_end;
        let Some(dst_at) = line[dst_from..].find('<') else {
            continue;
        };
        let dst_abs = dst_from + dst_at;
        let Some(dst_end) = line[dst_abs + 1..].find('>') else {
            continue;
        };
        let src = &line[src_at + 1..src_at + 1 + src_end];
        let dst = &line[dst_abs + 1..dst_abs + 1 + dst_end];
        let Ok(cid) = u16::from_str_radix(src, 16) else {
            continue;
        };
        let bytes = hex_bytes(dst);
        let units: Vec<u16> = bytes
            .chunks(2)
            .filter_map(|pair| {
                if pair.len() == 2 {
                    Some(u16::from_be_bytes([pair[0], pair[1]]))
                } else {
                    None
                }
            })
            .collect();
        if let Ok(rendered) = String::from_utf16(&units) {
            map.insert(cid, rendered);
        }
    }
    let bt = text
        .find("\nBT\n")
        .or_else(|| text.find("BT\n"))
        .unwrap_or(0);
    let et = text[bt..]
        .find("\nET")
        .map(|index| bt + index)
        .unwrap_or(text.len());
    let mut extracted = String::new();
    let body = &text[bt..et];
    let mut cursor = 0;
    while let Some(start) = body[cursor..].find('<') {
        let abs = cursor + start;
        let Some(end) = body[abs + 1..].find('>') else {
            break;
        };
        let hex = &body[abs + 1..abs + 1 + end];
        if body[abs + end + 2..].trim_start().starts_with("Tj") {
            let bytes = hex_bytes(hex);
            for pair in bytes.chunks(2) {
                if pair.len() == 2 {
                    let cid = u16::from_be_bytes([pair[0], pair[1]]);
                    if let Some(chars) = map.get(&cid) {
                        extracted.push_str(chars);
                    }
                }
            }
            extracted.push('\n');
        }
        cursor = abs + 1 + end;
    }
    extracted
}

fn hex_bytes(value: &str) -> Vec<u8> {
    let digits: String = value.chars().filter(|ch| ch.is_ascii_hexdigit()).collect();
    (0..digits.len() / 2)
        .map(|index| u8::from_str_radix(&digits[index * 2..index * 2 + 2], 16).unwrap_or(0))
        .collect()
}

fn assemble_pdf(objects: &[Vec<u8>]) -> Vec<u8> {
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
