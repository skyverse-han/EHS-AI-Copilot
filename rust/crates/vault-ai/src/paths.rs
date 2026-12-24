use std::path::{Component, Path, PathBuf};

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct PathError {
    pub message: String,
}

impl std::fmt::Display for PathError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for PathError {}

pub(crate) fn validate_secure_path(
    input: &str,
    allowed_base: Option<&Path>,
) -> Result<PathBuf, PathError> {
    if input.trim().is_empty() {
        return Err(PathError {
            message: "路径不能为空".to_string(),
        });
    }
    if input.contains('\0')
        || input
            .chars()
            .any(|character| ('\u{0001}'..='\u{001f}').contains(&character))
    {
        return Err(PathError {
            message: "路径包含非法字符".to_string(),
        });
    }
    if has_traversal(input) {
        return Err(PathError {
            message: format!("路径包含非法字符（路径遍历攻击风险）: {input}"),
        });
    }
    let path = Path::new(input);
    if !path.is_absolute() {
        return Err(PathError {
            message: format!("只允许绝对路径: {input}"),
        });
    }
    let absolute = normalize(path);
    if let Some(base) = allowed_base {
        let base_real = real_or_nearest(&normalize(base))?;
        let candidate = real_or_nearest(&absolute)?;
        if !is_within(&base_real, &candidate) {
            return Err(PathError {
                message: format!("路径超出允许范围: {input}"),
            });
        }
    }
    Ok(absolute)
}

fn has_traversal(input: &str) -> bool {
    input.split(['\\', '/']).any(|segment| segment == "..")
}

pub(crate) fn normalize(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

fn real_or_nearest(path: &Path) -> Result<PathBuf, PathError> {
    let absolute = normalize(path);
    let mut current = absolute.clone();
    let mut suffix = Vec::new();
    while !current.exists() {
        match current.parent() {
            Some(parent) if parent != current => {
                if let Some(name) = current.file_name() {
                    suffix.push(name.to_os_string());
                }
                current = parent.to_path_buf();
            }
            _ => return Ok(absolute),
        }
    }
    let mut resolved = std::fs::canonicalize(&current).map_err(|error| PathError {
        message: format!("无法解析路径: {error}"),
    })?;
    for part in suffix.iter().rev() {
        resolved.push(part);
    }
    Ok(normalize(&resolved))
}

fn is_within(base: &Path, candidate: &Path) -> bool {
    let mut base_parts = base.components();
    let mut candidate_parts = candidate.components();
    loop {
        match (base_parts.next(), candidate_parts.next()) {
            (None, _) => return true,
            (Some(left), Some(right)) if left == right => {}
            _ => return false,
        }
    }
}

pub(crate) fn same_path(left: &Path, right: &Path) -> bool {
    normalize(left) == normalize(right)
}
