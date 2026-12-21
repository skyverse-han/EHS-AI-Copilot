use std::fs;
use std::io;
use std::path::{Component, Path, PathBuf};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PathSecurityError {
    pub message: String,
    pub code: &'static str,
}

impl PathSecurityError {
    fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self { code, message: message.into() }
    }
}

impl std::fmt::Display for PathSecurityError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.message)
    }
}

impl std::error::Error for PathSecurityError {}

pub const PATH_TRAVERSAL: &str = "PATH_TRAVERSAL";
pub const INVALID_PATH: &str = "INVALID_PATH";
pub const PATH_OUTSIDE_ALLOWED: &str = "PATH_OUTSIDE_ALLOWED";

#[derive(Debug, Clone)]
pub struct PathValidationOptions {
    pub allow_relative_path: bool,
    pub check_exists: bool,
    pub allowed_base_path: Option<PathBuf>,
    pub allowed_base_paths: Vec<PathBuf>,
    pub allow_explicit_selection: bool,
    pub explicitly_selected_paths: Vec<PathBuf>,
    pub reject_symlink_escape: bool,
}

impl Default for PathValidationOptions {
    fn default() -> Self {
        Self {
            allow_relative_path: false,
            check_exists: false,
            allowed_base_path: None,
            allowed_base_paths: Vec::new(),
            allow_explicit_selection: false,
            explicitly_selected_paths: Vec::new(),
            reject_symlink_escape: true,
        }
    }
}

impl PathValidationOptions {
    pub fn new() -> Self {
        Self::default()
    }
}

pub fn has_traversal_segment(input: &str) -> bool {
    input.split(['\\', '/']).any(|segment| segment == "..")
}

pub fn has_windows_alternate_data_stream(input: &str) -> bool {
    let bytes = input.as_bytes();
    let without_drive = if bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes[2] == b'\\' || bytes[2] == b'/')
    {
        &input[2..]
    } else {
        input
    };
    without_drive.contains(':')
}

fn has_control_char(input: &str) -> bool {
    input.chars().any(|ch| {
        let code = ch as u32;
        (1..=0x1f).contains(&code)
    })
}

pub fn is_within(base: &Path, candidate: &Path) -> bool {
    let base = lexical_absolute(base);
    let candidate = lexical_absolute(candidate);
    let Ok(relative) = candidate.strip_prefix(&base) else {
        return candidate == base;
    };
    let text = relative.to_string_lossy();
    text.is_empty()
        || (text != ".." && !text.starts_with(&format!("..{}", std::path::MAIN_SEPARATOR)) && !relative.is_absolute())
}

fn lexical_absolute(path: &Path) -> PathBuf {
    let absolute = if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir().unwrap_or_else(|_| PathBuf::from("/")).join(path)
    };
    let mut out = PathBuf::new();
    for component in absolute.components() {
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

fn nearest_existing_real(input: &Path) -> PathBuf {
    let mut current = lexical_absolute(input);
    let mut suffix = Vec::new();
    loop {
        if current.as_os_str().is_empty() {
            return current;
        }
        if fs::symlink_metadata(&current).is_ok() {
            break;
        }
        let Some(name) = current.file_name().map(|n| n.to_os_string()) else {
            return current;
        };
        suffix.push(name);
        let parent = current.parent().map(Path::to_path_buf);
        if parent.as_ref() == Some(&current) || parent.is_none() {
            return current;
        }
        current = parent.unwrap();
    }
    let resolved = fs::canonicalize(&current).unwrap_or(current);
    let mut out = resolved;
    for part in suffix.iter().rev() {
        out.push(part);
    }
    lexical_absolute(&out)
}

pub fn validate_secure_path(input_path: &str, options: &PathValidationOptions) -> Result<PathBuf, PathSecurityError> {
    if input_path.trim().is_empty() {
        return Err(PathSecurityError::new(INVALID_PATH, "路径不能为空"));
    }
    if input_path.contains('\0') || has_control_char(input_path) {
        return Err(PathSecurityError::new(INVALID_PATH, "路径包含非法字符"));
    }
    if cfg!(windows) && has_windows_alternate_data_stream(input_path) {
        return Err(PathSecurityError::new(INVALID_PATH, "路径包含非法字符"));
    }
    if has_traversal_segment(input_path) {
        return Err(PathSecurityError::new(
            PATH_TRAVERSAL,
            format!("路径包含非法字符（路径遍历攻击风险）: {input_path}"),
        ));
    }
    let path = Path::new(input_path);
    if !options.allow_relative_path && !path.is_absolute() {
        return Err(PathSecurityError::new(INVALID_PATH, format!("只允许绝对路径: {input_path}")));
    }
    let absolute = lexical_absolute(path);
    let explicit = options.allow_explicit_selection
        && options.explicitly_selected_paths.iter().any(|item| lexical_absolute(item) == absolute);
    let mut bases: Vec<&Path> = Vec::new();
    if let Some(base) = options.allowed_base_path.as_deref() {
        bases.push(base);
    }
    for base in &options.allowed_base_paths {
        bases.push(base.as_path());
    }
    if !bases.is_empty() && !explicit {
        let candidate = if options.reject_symlink_escape {
            nearest_existing_real(&absolute)
        } else {
            absolute.clone()
        };
        let inside = bases.iter().any(|base| {
            let canonical = if options.reject_symlink_escape {
                nearest_existing_real(base)
            } else {
                lexical_absolute(base)
            };
            is_within(&canonical, &candidate)
        });
        if !inside {
            return Err(PathSecurityError::new(PATH_OUTSIDE_ALLOWED, format!("路径超出允许范围: {input_path}")));
        }
    }
    if options.reject_symlink_escape && !explicit && !bases.is_empty() {
        let candidate = nearest_existing_real(&absolute);
        if !bases.iter().any(|base| is_within(&nearest_existing_real(base), &candidate)) {
            return Err(PathSecurityError::new(
                PATH_OUTSIDE_ALLOWED,
                format!("路径通过符号链接逃出允许范围: {input_path}"),
            ));
        }
    }
    if options.check_exists && !fs::metadata(&absolute).is_ok() {
        return Err(PathSecurityError::new(INVALID_PATH, format!("路径不存在: {input_path}")));
    }
    Ok(absolute)
}

pub fn validate_secure_file_path(file_path: &str, options: &PathValidationOptions) -> Result<PathBuf, PathSecurityError> {
    let secure = validate_secure_path(file_path, options)?;
    let filename = secure.file_name().and_then(|n| n.to_str()).unwrap_or("");
    if filename.is_empty() || filename == "." || filename == ".." {
        return Err(PathSecurityError::new(INVALID_PATH, format!("无效的文件名: {file_path}")));
    }
    Ok(secure)
}

pub fn validate_and_create_dir(dir_path: &str, options: &PathValidationOptions) -> Result<PathBuf, PathSecurityError> {
    let secure = validate_secure_path(dir_path, options)?;
    fs::create_dir_all(&secure).map_err(|error: io::Error| {
        PathSecurityError::new(INVALID_PATH, format!("无法创建目录: {error}"))
    })?;
    Ok(secure)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn opts() -> PathValidationOptions {
        PathValidationOptions::new()
    }

    #[test]
    fn rejects_null_control_and_traversal() {
        let err = validate_secure_path("/tmp/a\0b", &opts()).unwrap_err();
        assert_eq!(err.code, INVALID_PATH);
        assert!(err.message.contains("非法字符"));
        let err = validate_secure_path("/tmp/a\nb", &opts()).unwrap_err();
        assert_eq!(err.code, INVALID_PATH);
        let err = validate_secure_path("/tmp/foo/../../etc/passwd", &opts()).unwrap_err();
        assert_eq!(err.code, PATH_TRAVERSAL);
        assert!(err.message.contains("遍历"));
        let err = validate_secure_path("relative/file.txt", &opts()).unwrap_err();
        assert!(err.message.contains("只允许绝对路径"));
        assert!(validate_secure_path("", &opts()).unwrap_err().message.contains("路径不能为空"));
    }

    #[test]
    fn allows_double_dot_inside_a_filename() {
        let path = if cfg!(windows) {
            r"C:\temp\report..backup.txt"
        } else {
            "/tmp/report..backup.txt"
        };
        assert_eq!(validate_secure_path(path, &opts()).unwrap(), PathBuf::from(path));
    }

    #[test]
    fn windows_ads_detector_rejects_stream_suffix() {
        assert!(has_windows_alternate_data_stream(r"C:\temp\report.txt:payload"));
        assert!(!has_windows_alternate_data_stream(r"C:\temp\report..backup.txt"));
        assert!(has_windows_alternate_data_stream(r"C:/temp/report.txt:payload"));
    }

    #[test]
    fn rejects_prefix_sibling_and_symlink_escape() {
        let root = std::env::temp_dir().join(format!("cv-path-{}", crate::util::new_uuid()));
        let allowed = root.join("allowed");
        let sibling = root.join("allowed-evidence");
        let outside = root.join("outside");
        fs::create_dir_all(&allowed).unwrap();
        fs::create_dir_all(sibling.join("nested")).unwrap();
        fs::create_dir_all(&outside).unwrap();
        let outside_file = sibling.join("nested").join("a.txt");
        fs::write(&outside_file, b"a").unwrap();
        let mut options = opts();
        options.allowed_base_path = Some(allowed.clone());
        let err = validate_secure_path(outside_file.to_str().unwrap(), &options).unwrap_err();
        assert_eq!(err.code, PATH_OUTSIDE_ALLOWED);

        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&outside, allowed.join("link")).unwrap();
            let linked = allowed.join("link").join("secret.txt");
            let err = validate_secure_path(linked.to_str().unwrap(), &options).unwrap_err();
            assert_eq!(err.code, PATH_OUTSIDE_ALLOWED);
            assert!(err.message.contains("超出允许范围") || err.message.contains("符号链接"));
        }
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn file_path_rejects_directory_root() {
        let err = validate_secure_file_path("/", &opts()).unwrap_err();
        assert_eq!(err.code, INVALID_PATH);
        assert!(err.message.contains("无效的文件名"));
    }
}
