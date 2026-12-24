//! 离线 OCR 门闩。只接受 PNG，边长不超过 8192，像素不超过 2000 万，
//! 同时只跑一页，可以取消。语言包在 `rust/assets/ocr/`，并核对 `sources.json` 的 SHA-256。

use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

pub const OCR_MAX_IMAGE_BYTES: usize = 20 * 1024 * 1024;
pub const OCR_MAX_SIDE: u32 = 8_192;
pub const OCR_MAX_PIXELS: u64 = 20_000_000;
pub const OCR_PAGE_TIMEOUT: Duration = Duration::from_secs(120);
const PNG_IHDR: &[u8] = &[
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
];

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OcrError {
    pub code: String,
    pub message: String,
}

impl std::fmt::Display for OcrError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.message)
    }
}

impl OcrError {
    fn new(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.to_string(),
            message: message.into(),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum CancelReason {
    User,
    CompanySwitch,
}

struct ActiveJob {
    id: String,
    cancel: Arc<AtomicBool>,
    reason: Arc<Mutex<CancelReason>>,
}

pub trait PageRecognizer: Send + Sync {
    fn recognize(&self, png: &[u8], cancel: &AtomicBool) -> Result<String, OcrError>;
}

pub struct OcrGate<R> {
    recognizer: R,
    active: Mutex<Option<ActiveJob>>,
}

impl<R: PageRecognizer> OcrGate<R> {
    pub fn new(recognizer: R) -> Self {
        Self {
            recognizer,
            active: Mutex::new(None),
        }
    }

    pub fn recognize(
        &self,
        id: &str,
        image: &[u8],
        external_abort: Option<&AtomicBool>,
    ) -> Result<String, OcrError> {
        if external_abort.is_some_and(|flag| flag.load(Ordering::SeqCst)) {
            return Err(OcrError::new(
                "COMPANY_SWITCH_IN_PROGRESS",
                "公司会话已变更，请重试",
            ));
        }
        let cancel = Arc::new(AtomicBool::new(false));
        let reason = Arc::new(Mutex::new(CancelReason::User));
        {
            let mut active = self.active.lock().expect("OCR 门闩锁");
            if active.is_some() {
                return Err(OcrError::new(
                    "OCR_BUSY",
                    "离线 OCR 正在识别其他页面，请稍后重试",
                ));
            }
            validate_ocr_image(image)?;
            *active = Some(ActiveJob {
                id: id.to_string(),
                cancel: Arc::clone(&cancel),
                reason: Arc::clone(&reason),
            });
        }
        let result = self.recognizer.recognize(image, &cancel);
        if external_abort.is_some_and(|flag| flag.load(Ordering::SeqCst)) {
            *reason.lock().expect("取消原因") = CancelReason::CompanySwitch;
            cancel.store(true, Ordering::SeqCst);
        }
        let mut active = self.active.lock().expect("OCR 门闩锁");
        let still_ours = active.as_ref().is_some_and(|job| job.id == id);
        if still_ours {
            *active = None;
        }
        if cancel.load(Ordering::SeqCst) || !still_ours {
            return Err(match *reason.lock().expect("取消原因") {
                CancelReason::CompanySwitch => {
                    OcrError::new("COMPANY_SWITCH_IN_PROGRESS", "公司会话已变更，请重试")
                }
                CancelReason::User => OcrError::new("USER_CANCELED", "已取消 OCR 识别"),
            });
        }
        result
    }

    pub fn cancel(&self, id: &str) {
        self.finish(id, CancelReason::User);
    }

    pub fn cancel_for_company_switch(&self, id: &str) {
        self.finish(id, CancelReason::CompanySwitch);
    }

    fn finish(&self, id: &str, why: CancelReason) {
        let mut active = self.active.lock().expect("OCR 门闩锁");
        if active.as_ref().is_some_and(|job| job.id == id) {
            let job = active.take().expect("活动任务");
            *job.reason.lock().expect("取消原因") = why;
            job.cancel.store(true, Ordering::SeqCst);
        }
    }
}

pub fn validate_ocr_image(image: &[u8]) -> Result<(), OcrError> {
    if image.len() < 33 || image.len() > OCR_MAX_IMAGE_BYTES {
        return Err(OcrError::new("INVALID_PARAMS", "OCR 图像大小超出限制"));
    }
    if image.len() < PNG_IHDR.len() || &image[..PNG_IHDR.len()] != PNG_IHDR {
        return Err(OcrError::new("INVALID_PARAMS", "OCR 仅支持 PNG 图像"));
    }
    let width = u32::from_be_bytes([image[16], image[17], image[18], image[19]]);
    let height = u32::from_be_bytes([image[20], image[21], image[22], image[23]]);
    let pixels = u64::from(width) * u64::from(height);
    if width == 0
        || height == 0
        || width > OCR_MAX_SIDE
        || height > OCR_MAX_SIDE
        || pixels > OCR_MAX_PIXELS
    {
        return Err(OcrError::new("INVALID_PARAMS", "OCR 图像像素数超出限制"));
    }
    Ok(())
}

#[derive(Deserialize)]
struct SourceEntry {
    file: String,
    sha256: String,
    bytes: u64,
}

pub fn verify_ocr_sources(dir: &Path) -> Result<(), OcrError> {
    let manifest = fs::read(dir.join("sources.json")).map_err(|_| model_error())?;
    let entries: Vec<SourceEntry> = serde_json::from_slice(&manifest).map_err(|_| model_error())?;
    if entries.is_empty() {
        return Err(model_error());
    }
    for entry in entries {
        let path = dir.join(&entry.file);
        let bytes = fs::read(&path).map_err(|_| model_error())?;
        if bytes.len() as u64 != entry.bytes
            || !sha256_hex(&bytes).eq_ignore_ascii_case(&entry.sha256)
        {
            return Err(model_error());
        }
    }
    Ok(())
}

fn model_error() -> OcrError {
    OcrError::new(
        "FEATURE_UNAVAILABLE",
        "无法加载离线 OCR 模型，请检查安装文件",
    )
}

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// 开发树、安装目录和可执行文件旁的语言包目录。找到 `sources.json` 即返回。
pub fn default_ocr_dir() -> PathBuf {
    if let Ok(dir) = std::env::var("COMPLIANCE_VAULT_OCR_DIR") {
        let path = PathBuf::from(dir);
        if path.join("sources.json").is_file() {
            return path;
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            for candidate in [
                dir.join("ocr"),
                dir.join("assets").join("ocr"),
                dir.join("../share/ehs-management-system/ocr"),
                dir.join("../lib/ehs-management-system/ocr"),
                dir.join("../../share/ehs-management-system/ocr"),
            ] {
                if candidate.join("sources.json").is_file() {
                    return candidate;
                }
            }
        }
    }
    let compiled = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../assets/ocr");
    if compiled.join("sources.json").is_file() {
        return compiled;
    }
    for relative in [
        "rust/assets/ocr",
        "assets/ocr",
        "../assets/ocr",
        "../../assets/ocr",
    ] {
        let path = PathBuf::from(relative);
        if path.join("sources.json").is_file() {
            return path;
        }
    }
    compiled
}

#[derive(Clone, Debug)]
pub struct TesseractCli {
    pub tessdata_dir: PathBuf,
    pub timeout: Duration,
}

impl TesseractCli {
    pub fn new(tessdata_dir: impl Into<PathBuf>) -> Self {
        Self {
            tessdata_dir: tessdata_dir.into(),
            timeout: OCR_PAGE_TIMEOUT,
        }
    }
}

impl PageRecognizer for TesseractCli {
    fn recognize(&self, png: &[u8], cancel: &AtomicBool) -> Result<String, OcrError> {
        verify_ocr_sources(&self.tessdata_dir)?;
        let path = std::env::temp_dir().join(format!("vault-ocr-{}.png", uuid::Uuid::new_v4()));
        {
            let mut file = fs::File::create(&path).map_err(|_| {
                OcrError::new("FEATURE_UNAVAILABLE", "无法启动离线 OCR 进程，请重试")
            })?;
            file.write_all(png).map_err(|_| {
                OcrError::new("FEATURE_UNAVAILABLE", "无法启动离线 OCR 进程，请重试")
            })?;
        }
        let outcome = recognize_file(&path, &self.tessdata_dir, self.timeout, cancel);
        let _ = fs::remove_file(&path);
        outcome
    }
}

fn recognize_file(
    image: &Path,
    tessdata: &Path,
    timeout: Duration,
    cancel: &AtomicBool,
) -> Result<String, OcrError> {
    let mut child = Command::new("tesseract")
        .arg(image)
        .arg("stdout")
        .arg("-l")
        .arg("chi_sim+eng")
        .arg("--tessdata-dir")
        .arg(tessdata)
        .arg("--psm")
        .arg("6")
        .arg("--oem")
        .arg("1")
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|_| OcrError::new("FEATURE_UNAVAILABLE", "无法启动离线 OCR 进程，请重试"))?;
    let started = Instant::now();
    loop {
        if cancel.load(Ordering::SeqCst) {
            let _ = child.kill();
            let _ = child.wait();
            return Err(OcrError::new("USER_CANCELED", "已取消 OCR 识别"));
        }
        if started.elapsed() > timeout {
            let _ = child.kill();
            let _ = child.wait();
            return Err(OcrError::new(
                "OCR_TIMEOUT",
                "离线 OCR 单页识别超时，请重试",
            ));
        }
        match child.try_wait() {
            Ok(Some(status)) => {
                let mut output = String::new();
                if let Some(mut stdout) = child.stdout.take() {
                    let _ = stdout.read_to_string(&mut output);
                }
                if status.success() {
                    return Ok(output);
                }
                return Err(OcrError::new(
                    "FEATURE_UNAVAILABLE",
                    "离线 OCR 无法识别此图像，请重试",
                ));
            }
            Ok(None) => thread::sleep(Duration::from_millis(20)),
            Err(_) => {
                return Err(OcrError::new(
                    "FEATURE_UNAVAILABLE",
                    "离线 OCR 进程已退出，请重试",
                ))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Condvar, Mutex as StdMutex};

    struct Blocker {
        entered: Arc<(StdMutex<bool>, Condvar)>,
        release: Arc<(StdMutex<bool>, Condvar)>,
    }

    impl PageRecognizer for Blocker {
        fn recognize(&self, _png: &[u8], cancel: &AtomicBool) -> Result<String, OcrError> {
            {
                let (lock, cv) = &*self.entered;
                *lock.lock().unwrap() = true;
                cv.notify_all();
            }
            loop {
                if cancel.load(Ordering::SeqCst) {
                    return Err(OcrError::new("USER_CANCELED", "已取消 OCR 识别"));
                }
                let (lock, cv) = &*self.release;
                let guard = lock.lock().unwrap();
                if *guard {
                    break;
                }
                let (_guard, _) = cv.wait_timeout(guard, Duration::from_millis(20)).unwrap();
            }
            Ok("识别完成".into())
        }
    }

    fn png(width: u32, height: u32, len: usize) -> Vec<u8> {
        let mut bytes = PNG_IHDR.to_vec();
        bytes.extend(width.to_be_bytes());
        bytes.extend(height.to_be_bytes());
        bytes.resize(len.max(33), 0);
        bytes
    }

    #[test]
    fn rejects_non_png_oversized_and_too_many_pixels() {
        let mut not_png = b"not a png image, just bytes".to_vec();
        not_png.resize(40, b'x');
        let error = validate_ocr_image(&not_png).unwrap_err();
        assert_eq!(error.message, "OCR 仅支持 PNG 图像");
        let error = validate_ocr_image(&png(8193, 10, 64)).unwrap_err();
        assert_eq!(error.message, "OCR 图像像素数超出限制");
        let error = validate_ocr_image(&png(5_000, 4_001, 64)).unwrap_err();
        assert_eq!(error.message, "OCR 图像像素数超出限制");
        let error = validate_ocr_image(&png(1, 1, OCR_MAX_IMAGE_BYTES + 1)).unwrap_err();
        assert_eq!(error.message, "OCR 图像大小超出限制");
        assert!(validate_ocr_image(&png(8192, 2441, 64)).is_ok());
    }

    #[test]
    fn second_call_is_busy_until_cancel_then_the_next_page_runs() {
        let entered = Arc::new((StdMutex::new(false), Condvar::new()));
        let release = Arc::new((StdMutex::new(false), Condvar::new()));
        let gate = Arc::new(OcrGate::new(Blocker {
            entered: Arc::clone(&entered),
            release: Arc::clone(&release),
        }));
        let image = png(32, 32, 64);
        let worker = {
            let gate = Arc::clone(&gate);
            let image = image.clone();
            thread::spawn(move || gate.recognize("page-1", &image, None))
        };
        {
            let (lock, cv) = &*entered;
            let mut guard = lock.lock().unwrap();
            while !*guard {
                guard = cv.wait(guard).unwrap();
            }
        }
        let busy = gate.recognize("page-2", &image, None).unwrap_err();
        assert_eq!(busy.code, "OCR_BUSY");
        gate.cancel("page-1");
        let cancelled = worker.join().unwrap().unwrap_err();
        assert_eq!(cancelled.code, "USER_CANCELED");
        *release.0.lock().unwrap() = true;
        release.1.notify_all();
        let next = gate.recognize("page-3", &image, None).unwrap();
        assert_eq!(next, "识别完成");
    }

    #[test]
    fn rust_side_language_packs_match_sources_json() {
        let dir = default_ocr_dir();
        assert!(
            dir.ends_with("ocr"),
            "OCR 目录应落在 rust 侧 assets/ocr，实际是 {}",
            dir.display()
        );
        verify_ocr_sources(&dir).unwrap();
    }
}
