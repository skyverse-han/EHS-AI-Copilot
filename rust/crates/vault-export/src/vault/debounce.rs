use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use crate::vault::sync::{sync_key, sync_one, OwnedSqliteVaultSource, VaultError, VaultSource, VaultSyncContext};

/// Original `scheduleVaultSync` waits this long and coalesces later edits.
pub const VAULT_SYNC_DEBOUNCE: Duration = Duration::from_secs(2);

struct Pending {
    key: String,
    regulation_file_id: String,
    context: VaultSyncContext,
    due: Instant,
}

struct Inner {
    source: OwnedSqliteVaultSource,
    pending: Mutex<HashMap<String, Pending>>,
    active: Mutex<usize>,
    last_error: Mutex<Option<String>>,
    writes: AtomicUsize,
    handles: AtomicUsize,
    cv: Condvar,
    shutdown: AtomicBool,
}

/// Company-scoped Vault Markdown writer. Keep one instance alive for the
/// company session. After a judgment or article edit, call [`schedule_vault_sync`]
/// or [`Self::schedule`]. Markdown files appear after [`VAULT_SYNC_DEBOUNCE`].
/// A second change for the same regulation inside that window resets the timer
/// and writes once.
pub struct DebouncedVaultSync {
    inner: Arc<Inner>,
    worker: Arc<Mutex<Option<JoinHandle<()>>>>,
}

impl Clone for DebouncedVaultSync {
    fn clone(&self) -> Self {
        self.inner.handles.fetch_add(1, Ordering::SeqCst);
        Self { inner: Arc::clone(&self.inner), worker: Arc::clone(&self.worker) }
    }
}

impl DebouncedVaultSync {
    pub fn open(data_path: impl AsRef<Path>) -> Self {
        let inner = Arc::new(Inner {
            source: OwnedSqliteVaultSource { data_path: data_path.as_ref().to_path_buf() },
            pending: Mutex::new(HashMap::new()),
            active: Mutex::new(0),
            last_error: Mutex::new(None),
            writes: AtomicUsize::new(0),
            handles: AtomicUsize::new(1),
            cv: Condvar::new(),
            shutdown: AtomicBool::new(false),
        });
        let worker_inner = Arc::clone(&inner);
        let handle = thread::Builder::new()
            .name("vault-sync-debounce".into())
            .spawn(move || worker_loop(worker_inner))
            .expect("vault sync worker");
        Self { inner, worker: Arc::new(Mutex::new(Some(handle))) }
    }

    pub fn data_path(&self) -> &Path {
        &self.inner.source.data_path
    }

    /// Queue a Vault Markdown write for `regulation_file_id`. Captures the
    /// current company, data path, and Vault directory so a later company
    /// switch cannot write the new company's files from this timer.
    pub fn schedule(&self, regulation_file_id: &str) -> Result<(), VaultError> {
        let context = self.inner.source.capture()?;
        if context.data_path.is_none() || context.vault_path.as_ref().map(|p| p.as_os_str().is_empty()).unwrap_or(true) {
            return Ok(());
        }
        let key = sync_key(regulation_file_id, &context);
        let mut pending = self.inner.pending.lock().expect("vault queue");
        pending.insert(key.clone(), Pending {
            key,
            regulation_file_id: regulation_file_id.to_string(),
            context,
            due: Instant::now() + VAULT_SYNC_DEBOUNCE,
        });
        drop(pending);
        self.inner.cv.notify_all();
        Ok(())
    }

    /// Write every queued file now. Used before closing or switching a company.
    pub fn flush(&self) -> Result<(), VaultError> {
        loop {
            let items: Vec<Pending> = {
                let mut pending = self.inner.pending.lock().expect("vault queue");
                pending.drain().map(|(_, item)| item).collect()
            };
            if items.is_empty() {
                self.wait_for_active();
                if self.inner.pending.lock().expect("vault queue").is_empty() {
                    if let Some(message) = self.inner.last_error.lock().expect("vault error").clone() {
                        return Err(VaultError::new(message));
                    }
                    return Ok(());
                }
                continue;
            }
            let mut first_error = None;
            for item in items {
                if let Err(error) = self.run_now(item) {
                    if first_error.is_none() {
                        first_error = Some(error);
                    }
                }
            }
            if let Some(error) = first_error {
                return Err(error);
            }
        }
    }

    /// Drop queued timers. Writes already in progress still finish.
    pub fn cancel(&self) {
        self.inner.pending.lock().expect("vault queue").clear();
        self.inner.cv.notify_all();
    }

    #[cfg(test)]
    fn write_count(&self) -> usize {
        self.inner.writes.load(Ordering::SeqCst)
    }

    fn run_now(&self, item: Pending) -> Result<(), VaultError> {
        {
            let mut active = self.inner.active.lock().expect("vault active");
            *active += 1;
        }
        let result = sync_one(&self.inner.source, &item.regulation_file_id, &item.context);
        if result.is_ok() {
            self.inner.writes.fetch_add(1, Ordering::SeqCst);
            *self.inner.last_error.lock().expect("vault error") = None;
        } else if let Err(error) = &result {
            *self.inner.last_error.lock().expect("vault error") = Some(error.message.clone());
            let mut pending = self.inner.pending.lock().expect("vault queue");
            if !pending.contains_key(&item.key) {
                pending.insert(item.key.clone(), Pending {
                    due: Instant::now() + VAULT_SYNC_DEBOUNCE,
                    ..item
                });
            }
        }
        {
            let mut active = self.inner.active.lock().expect("vault active");
            *active = active.saturating_sub(1);
        }
        self.inner.cv.notify_all();
        result
    }

    fn wait_for_active(&self) {
        let mut pending = self.inner.pending.lock().expect("vault queue");
        while *self.inner.active.lock().expect("vault active") > 0 {
            pending = self.inner.cv.wait(pending).expect("vault queue");
        }
    }
}

impl Drop for DebouncedVaultSync {
    fn drop(&mut self) {
        if self.inner.handles.fetch_sub(1, Ordering::SeqCst) != 1 {
            return;
        }
        self.inner.shutdown.store(true, Ordering::SeqCst);
        self.inner.cv.notify_all();
        if let Some(handle) = self.worker.lock().expect("vault worker").take() {
            let _ = handle.join();
        }
    }
}

fn worker_loop(inner: Arc<Inner>) {
    loop {
        let item = {
            let mut pending = inner.pending.lock().expect("vault queue");
            loop {
                if inner.shutdown.load(Ordering::SeqCst) {
                    return;
                }
                let now = Instant::now();
                let due_key = pending.iter().find(|(_, item)| item.due <= now).map(|(key, _)| key.clone());
                if let Some(key) = due_key {
                    break pending.remove(&key);
                }
                let wait = pending.values().map(|item| item.due.saturating_duration_since(now)).min();
                pending = match wait {
                    Some(duration) if !duration.is_zero() => inner.cv.wait_timeout(pending, duration).expect("vault queue").0,
                    Some(_) => pending,
                    None => inner.cv.wait(pending).expect("vault queue"),
                };
            }
        };
        let Some(item) = item else { continue };
        {
            let mut active = inner.active.lock().expect("vault active");
            *active += 1;
        }
        let result = sync_one(&inner.source, &item.regulation_file_id, &item.context);
        if let Err(error) = result {
            *inner.last_error.lock().expect("vault error") = Some(error.message.clone());
            let mut pending = inner.pending.lock().expect("vault queue");
            if !pending.contains_key(&item.key) && !inner.shutdown.load(Ordering::SeqCst) {
                pending.insert(item.key.clone(), Pending {
                    key: item.key,
                    regulation_file_id: item.regulation_file_id,
                    context: item.context,
                    due: Instant::now() + VAULT_SYNC_DEBOUNCE,
                });
            }
        } else {
            inner.writes.fetch_add(1, Ordering::SeqCst);
            *inner.last_error.lock().expect("vault error") = None;
        }
        {
            let mut active = inner.active.lock().expect("vault active");
            *active = active.saturating_sub(1);
        }
        inner.cv.notify_all();
    }
}

/// Public entry the UI calls after a judgment or article edit.
pub fn schedule_vault_sync(sync: &DebouncedVaultSync, regulation_file_id: &str) -> Result<(), VaultError> {
    sync.schedule(regulation_file_id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{CompanyDb, CURRENT_SCHEMA_VERSION};
    use crate::vault::paths::get_vault_artifact_relative_paths;
    use std::path::{Path, PathBuf};
    use std::time::{Duration, Instant};

    struct Fixture {
        root: PathBuf,
        data_path: PathBuf,
        vault: PathBuf,
        db: CompanyDb,
        file_id: String,
        article_id: String,
        company_id: String,
    }

    impl Fixture {
        fn regulation_md(&self) -> PathBuf {
            let paths = get_vault_artifact_relative_paths("安全生产法", &self.file_id, Some(&self.company_id));
            paths.regulation.split('/').fold(self.vault.clone(), |path, part| path.join(part))
        }

        fn assessment_md(&self) -> PathBuf {
            let paths = get_vault_artifact_relative_paths("安全生产法", &self.file_id, Some(&self.company_id));
            paths.assessment.split('/').fold(self.vault.clone(), |path, part| path.join(part))
        }
    }

    fn setup(label: &str, company_id: &str) -> Fixture {
        assert_eq!(CURRENT_SCHEMA_VERSION, 13);
        let root = std::env::temp_dir().join(format!("cv-vault-debounce-{label}-{}", crate::util::new_uuid()));
        let data_path = root.join("company");
        let vault = root.join("vault");
        std::fs::create_dir_all(&vault).unwrap();
        let db = CompanyDb::create(&data_path).unwrap();
        db.seed_company(company_id, "测试企业", "化工").unwrap();
        db.set_setting("vaultPath", vault.to_str().unwrap()).unwrap();
        let file_id = format!("file-{label}");
        let article_id = format!("article-{label}");
        db.conn().execute(
            "INSERT INTO regulation_files (id, file_name, file_type, upload_time, regulation_name, publish_org)
             VALUES (?1, ?2, 'pdf', 1, '安全生产法', '测试机关')",
            rusqlite::params![file_id, format!("{file_id}.pdf")],
        ).unwrap();
        db.conn().execute(
            "INSERT INTO articles (id, regulation_file_id, article_number, content, assessment_status)
             VALUES (?1, ?2, '第一条', '动火作业必须办理许可', 'unassessed')",
            rusqlite::params![article_id, file_id],
        ).unwrap();
        Fixture { root, data_path, vault, db, file_id, article_id, company_id: company_id.into() }
    }

    fn judge(db: &CompanyDb, article_id: &str, compliant: i64, content: Option<&str>) {
        if let Some(content) = content {
            db.conn().execute("UPDATE articles SET content = ?1 WHERE id = ?2", rusqlite::params![content, article_id]).unwrap();
        }
        db.conn().execute(
            "UPDATE articles SET is_compliant = ?1, judgment_method = 'manual', assessment_status = ?2, judgment_time = 1 WHERE id = ?3",
            rusqlite::params![compliant, if compliant == 1 { "compliant" } else { "non_compliant" }, article_id],
        ).unwrap();
    }

    fn wait_for(path: &Path, timeout: Duration) -> bool {
        let start = Instant::now();
        while start.elapsed() < timeout {
            if path.exists() {
                return true;
            }
            thread::sleep(Duration::from_millis(40));
        }
        path.exists()
    }

    #[test]
    fn judgment_schedules_a_vault_write() {
        let fixture = setup("judge", "company-debounce-a");
        let sync = DebouncedVaultSync::open(&fixture.data_path);
        judge(&fixture.db, &fixture.article_id, 1, None);
        schedule_vault_sync(&sync, &fixture.file_id).unwrap();
        thread::sleep(Duration::from_millis(250));
        assert!(!fixture.regulation_md().exists(), "判定后应等待防抖，而不是立刻写出");
        assert!(wait_for(&fixture.regulation_md(), Duration::from_secs(4)), "判定后的 Vault Markdown 没有在延迟后出现");
        let text = std::fs::read_to_string(fixture.regulation_md()).unwrap();
        assert!(text.contains("## 第一条 - 合规"), "{text}");
        assert!(text.contains("人工判定"), "{text}");
        assert!(fixture.assessment_md().exists());
        assert!(fixture.regulation_md().file_name().unwrap().to_string_lossy().contains("company-debounce-a"));
        let _ = std::fs::remove_dir_all(&fixture.root);
    }

    #[test]
    fn second_change_within_two_seconds_coalesces() {
        let fixture = setup("coalesce", "company-debounce-b");
        let sync = DebouncedVaultSync::open(&fixture.data_path);
        judge(&fixture.db, &fixture.article_id, 1, Some("第一次条文"));
        schedule_vault_sync(&sync, &fixture.file_id).unwrap();
        thread::sleep(Duration::from_millis(800));
        judge(&fixture.db, &fixture.article_id, 0, Some("第二次条文"));
        schedule_vault_sync(&sync, &fixture.file_id).unwrap();
        thread::sleep(Duration::from_millis(1400));
        assert!(!fixture.regulation_md().exists(), "两秒内的第二次修改应重新计时，文件还不该出现");
        assert!(wait_for(&fixture.regulation_md(), Duration::from_secs(4)), "合并后的 Vault Markdown 没有出现");
        let text = std::fs::read_to_string(fixture.regulation_md()).unwrap();
        assert!(text.contains("第二次条文"), "{text}");
        assert!(!text.contains("第一次条文"), "{text}");
        assert!(text.contains("## 第一条 - 不合规"), "{text}");
        assert_eq!(sync.write_count(), 1, "两秒内的两次修改应合并成一次写出");
        let _ = std::fs::remove_dir_all(&fixture.root);
    }

    #[test]
    fn markdown_appears_after_the_delay() {
        let fixture = setup("delay", "company-debounce-c");
        let sync = DebouncedVaultSync::open(&fixture.data_path);
        judge(&fixture.db, &fixture.article_id, 1, None);
        let started = Instant::now();
        schedule_vault_sync(&sync, &fixture.file_id).unwrap();
        assert!(!fixture.regulation_md().exists());
        assert!(wait_for(&fixture.regulation_md(), Duration::from_secs(4)));
        assert!(started.elapsed() >= VAULT_SYNC_DEBOUNCE, "文件在 2 秒防抖结束前就写出来了");
        let text = std::fs::read_to_string(fixture.regulation_md()).unwrap();
        assert!(text.contains("动火作业必须办理许可"), "{text}");
        let _ = std::fs::remove_dir_all(&fixture.root);
    }
}
