mod debounce;
mod markdown;
mod paths;
mod sync;

pub use debounce::{schedule_vault_sync, DebouncedVaultSync, VAULT_SYNC_DEBOUNCE};
pub use markdown::{generate_assessment_markdown, generate_regulation_markdown, VaultArticleRow, VaultFileRow};
pub use paths::{get_vault_artifact_relative_paths, get_vault_report_relative_path, VaultArtifactPaths};
pub use sync::{sync_one, OwnedSqliteVaultSource, SqliteVaultSource, VaultError, VaultSource, VaultSync, VaultSyncContext};

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use std::sync::Arc;

    struct Mock {
        data_path: std::path::PathBuf,
        vault_path: std::path::PathBuf,
        calls: Arc<AtomicUsize>,
        fail_once: Arc<AtomicBool>,
    }

    impl VaultSource for Mock {
        fn capture(&self) -> Result<VaultSyncContext, VaultError> {
            self.calls.fetch_add(1, Ordering::SeqCst);
            Ok(VaultSyncContext {
                data_path: Some(self.data_path.clone()),
                vault_path: Some(self.vault_path.clone()),
                company_id: Some("company-vault-test".into()),
            })
        }

        fn load(&self, _context: &VaultSyncContext, id: &str) -> Result<Option<(VaultFileRow, Vec<VaultArticleRow>)>, VaultError> {
            self.calls.fetch_add(1, Ordering::SeqCst);
            if self.fail_once.swap(false, Ordering::SeqCst) {
                return Err(VaultError::new("temporary read failure"));
            }
            Ok(Some((
                VaultFileRow {
                    id: id.into(),
                    file_name: format!("{id}.pdf"),
                    file_type: "pdf".into(),
                    upload_time: 1,
                    regulation_name: "同名安全规范".into(),
                    publish_org: Some("测试机关".into()),
                    publish_date: None,
                    effective_date: None,
                },
                Vec::new(),
            )))
        }
    }

    fn join(root: &std::path::Path, relative: &str) -> std::path::PathBuf {
        relative.split('/').fold(root.to_path_buf(), |path, part| path.join(part))
    }

    #[test]
    fn flushes_separate_regulation_files() {
        let root = std::env::temp_dir().join(format!("cv-vault-{}", crate::util::new_uuid()));
        let vault = root.join("vault");
        std::fs::create_dir_all(root.join("company")).unwrap();
        let sync = VaultSync::new(Mock {
            data_path: root.join("company"),
            vault_path: vault.clone(),
            calls: Arc::new(AtomicUsize::new(0)),
            fail_once: Arc::new(AtomicBool::new(false)),
        });
        sync.schedule("file-a").unwrap();
        sync.schedule("file-b").unwrap();
        sync.flush().unwrap();
        let file_a = get_vault_artifact_relative_paths("同名安全规范", "file-a", Some("company-vault-test"));
        let file_b = get_vault_artifact_relative_paths("同名安全规范", "file-b", Some("company-vault-test"));
        assert_ne!(file_a.regulation, file_b.regulation);
        assert!(std::fs::read_to_string(join(&vault, &file_a.regulation)).unwrap().contains("id: \"file-a\""));
        assert!(std::fs::read_to_string(join(&vault, &file_b.regulation)).unwrap().contains("id: \"file-b\""));
        assert!(join(&vault, &file_a.assessment).exists());
        assert!(join(&vault, &file_b.assessment).exists());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn retries_the_same_file_after_a_failed_flush() {
        let root = std::env::temp_dir().join(format!("cv-vault-retry-{}", crate::util::new_uuid()));
        let vault = root.join("vault");
        std::fs::create_dir_all(root.join("company")).unwrap();
        let calls = Arc::new(AtomicUsize::new(0));
        let fail_once = Arc::new(AtomicBool::new(false));
        let sync = VaultSync::new(Mock {
            data_path: root.join("company"),
            vault_path: vault.clone(),
            calls: calls.clone(),
            fail_once: fail_once.clone(),
        });
        sync.schedule("file-a").unwrap();
        fail_once.store(true, Ordering::SeqCst);
        let error = sync.flush().unwrap_err();
        assert!(error.message.contains("temporary read failure"));
        sync.flush().unwrap();
        let file_a = get_vault_artifact_relative_paths("同名安全规范", "file-a", Some("company-vault-test"));
        assert!(std::fs::read_to_string(join(&vault, &file_a.regulation)).unwrap().contains("id: \"file-a\""));
        assert_eq!(calls.load(Ordering::SeqCst), 3);
        let _ = std::fs::remove_dir_all(&root);
    }
}
