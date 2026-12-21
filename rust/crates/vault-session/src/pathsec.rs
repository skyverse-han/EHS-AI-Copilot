//! 路径检查。规则来自 `src/utils/pathSecurity.ts`。

use std::path::{Path, PathBuf};

use crate::AppError;

#[derive(Debug)]
pub struct PathSecurityError {
    pub message: String,
    pub code: &'static str,
}

impl std::fmt::Display for PathSecurityError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for PathSecurityError {}

pub struct PathOptions {
    pub check_exists: bool,
    pub allowed_base: Option<PathBuf>,
}

impl Default for PathOptions {
    fn default() -> Self {
        Self { check_exists: false, allowed_base: None }
    }
}

pub fn validate_secure_path(input: &str, options: &PathOptions) -> Result<PathBuf, PathSecurityError> {
    if input.trim().is_empty() {
        return Err(invalid("路径不能为空"));
    }
    if input.contains('\0') || input.chars().any(|character| ('\u{0001}'..='\u{001f}').contains(&character)) {
        return Err(invalid("路径包含非法字符"));
    }
    if input.split(['\\', '/']).any(|segment| segment == "..") {
        return Err(PathSecurityError {
            message: format!("路径包含非法字符（路径遍历攻击风险）: {input}"),
            code: "PATH_TRAVERSAL",
        });
    }
    let path = Path::new(input);
    if !path.is_absolute() {
        return Err(PathSecurityError {
            message: format!("只允许绝对路径: {input}"),
            code: "INVALID_PATH",
        });
    }
    let absolute = vault_db::absolute_lexical(path);
    if let Some(base) = &options.allowed_base {
        let candidate = vault_db::nearest_existing_real(&absolute);
        let canonical_base = vault_db::nearest_existing_real(base);
        if !is_within(&canonical_base, &candidate) {
            return Err(PathSecurityError {
                message: format!("路径超出允许范围: {input}"),
                code: "PATH_OUTSIDE_ALLOWED",
            });
        }
    }
    if options.check_exists && !absolute.exists() {
        return Err(PathSecurityError {
            message: format!("路径不存在: {input}"),
            code: "INVALID_PATH",
        });
    }
    Ok(absolute)
}

fn invalid(message: &str) -> PathSecurityError {
    PathSecurityError { message: message.to_string(), code: "INVALID_PATH" }
}

fn is_within(base: &Path, candidate: &Path) -> bool {
    candidate == base || candidate.starts_with(base)
}

impl From<PathSecurityError> for AppError {
    fn from(error: PathSecurityError) -> Self {
        let code = match error.code {
            "PATH_TRAVERSAL" | "PATH_OUTSIDE_ALLOWED" | "INVALID_PATH" => "INVALID_PATH",
            other => other,
        };
        AppError { code: code.to_string(), message: error.message, details: None }
    }
}
