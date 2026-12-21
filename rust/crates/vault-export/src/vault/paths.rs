use crate::util::sha256_text;

fn identity_token(value: &str, fallback: &str) -> String {
    let safe: String = value.chars().map(|ch| if ch.is_ascii_alphanumeric() || ch == '_' || ch == '-' { ch } else { '_' }).collect();
    if !safe.is_empty() && safe.len() <= 48 {
        return safe;
    }
    let hash = sha256_text(if value.is_empty() { fallback } else { value });
    let hash = &hash[..16];
    if safe.is_empty() {
        hash.to_string()
    } else {
        let prefix: String = safe.chars().take(24).collect();
        format!("{prefix}-{hash}")
    }
}

fn safe_regulation_name(value: &str) -> String {
    let raw = if value.is_empty() { "法规" } else { value };
    let mut step = String::new();
    for ch in raw.chars() {
        let code = ch as u32;
        if "<>:\"/\\|?*".contains(ch) || code <= 0x1f {
            step.push('_');
        } else {
            step.push(ch);
        }
    }
    let step = step.replace("..", "_");
    let mut normalized = String::new();
    for ch in step.chars() {
        let code = ch as u32;
        let allowed = ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' || ch == ' ' || (0x4e00..=0x9fff).contains(&code);
        normalized.push(if allowed { ch } else { '_' });
    }
    let trimmed: String = normalized.trim().chars().take(100).collect();
    if trimmed.is_empty() { "法规".into() } else { trimmed }
}

pub struct VaultArtifactPaths {
    pub regulation: String,
    pub assessment: String,
}

pub fn get_vault_artifact_relative_paths(regulation_name: &str, regulation_file_id: &str, company_id: Option<&str>) -> VaultArtifactPaths {
    let name = safe_regulation_name(regulation_name);
    let file_token = identity_token(regulation_file_id, "regulation-file");
    let company_token = company_id.map(|id| format!("--{}", identity_token(id, "company"))).unwrap_or_default();
    let suffix = format!("--{file_token}{company_token}");
    VaultArtifactPaths {
        regulation: format!("regulations/{name}{suffix}.md"),
        assessment: format!("assessments/{name}{suffix}-评价.md"),
    }
}

pub fn get_vault_report_relative_path(report_id: &str, company_id: &str) -> String {
    let report_token = identity_token(report_id, "report");
    let company_token = identity_token(company_id, "company");
    format!("reports/{report_token}--{company_token}.md")
}
