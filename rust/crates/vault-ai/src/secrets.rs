use std::collections::HashMap;
use std::sync::Mutex;

pub const KEYRING_SERVICE: &str = "com.ehs-management-system.app";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SecretError {
    /// 操作系统密钥环不存在或打不开。
    Unavailable,
    Failed(String),
}

impl std::fmt::Display for SecretError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Unavailable => formatter.write_str("操作系统密钥环不可用"),
            Self::Failed(message) => formatter.write_str(message),
        }
    }
}

impl std::error::Error for SecretError {}

pub trait SecretStore: Send + Sync {
    fn get(&self, account: &str) -> Result<Option<String>, SecretError>;
    fn set(&self, account: &str, secret: &str) -> Result<(), SecretError>;
    fn delete(&self, account: &str) -> Result<(), SecretError>;
}

#[derive(Debug)]
struct MemoryState {
    available: bool,
    values: HashMap<String, String>,
}

/// 测试和没有密钥环的进程用的内存实现。不可用时读写都返回 [`SecretError::Unavailable`]。
pub struct MemorySecretStore {
    state: Mutex<MemoryState>,
}

impl MemorySecretStore {
    pub fn available() -> Self {
        Self {
            state: Mutex::new(MemoryState {
                available: true,
                values: HashMap::new(),
            }),
        }
    }

    pub fn unavailable() -> Self {
        Self {
            state: Mutex::new(MemoryState {
                available: false,
                values: HashMap::new(),
            }),
        }
    }

    pub fn stored_secrets(&self) -> Vec<String> {
        self.lock().values.values().cloned().collect()
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, MemoryState> {
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

impl SecretStore for MemorySecretStore {
    fn get(&self, account: &str) -> Result<Option<String>, SecretError> {
        let state = self.lock();
        if !state.available {
            return Err(SecretError::Unavailable);
        }
        Ok(state.values.get(account).cloned())
    }

    fn set(&self, account: &str, secret: &str) -> Result<(), SecretError> {
        let mut state = self.lock();
        if !state.available {
            return Err(SecretError::Unavailable);
        }
        state.values.insert(account.to_string(), secret.to_string());
        Ok(())
    }

    fn delete(&self, account: &str) -> Result<(), SecretError> {
        let mut state = self.lock();
        if !state.available {
            return Err(SecretError::Unavailable);
        }
        state.values.remove(account);
        Ok(())
    }
}

/// 操作系统密钥环。Linux 上密钥环打不开时，调用方按明文降级；`enc:` 旧密文不走这里。
pub struct KeyringSecretStore;

impl KeyringSecretStore {
    pub fn new() -> Self {
        Self
    }
}

impl Default for KeyringSecretStore {
    fn default() -> Self {
        Self::new()
    }
}

impl SecretStore for KeyringSecretStore {
    fn get(&self, account: &str) -> Result<Option<String>, SecretError> {
        let entry = keyring::Entry::new(KEYRING_SERVICE, account).map_err(map_keyring_error)?;
        match entry.get_password() {
            Ok(value) => Ok(Some(value)),
            Err(error) => match map_keyring_error(error) {
                SecretError::Failed(message) if message == "no-entry" => Ok(None),
                other => Err(other),
            },
        }
    }

    fn set(&self, account: &str, secret: &str) -> Result<(), SecretError> {
        let entry = keyring::Entry::new(KEYRING_SERVICE, account).map_err(map_keyring_error)?;
        entry.set_password(secret).map_err(map_keyring_error)
    }

    fn delete(&self, account: &str) -> Result<(), SecretError> {
        let entry = keyring::Entry::new(KEYRING_SERVICE, account).map_err(map_keyring_error)?;
        match entry.delete_credential() {
            Ok(()) => Ok(()),
            Err(error) => match map_keyring_error(error) {
                SecretError::Failed(message) if message == "no-entry" => Ok(()),
                other => Err(other),
            },
        }
    }
}

fn map_keyring_error(error: keyring::Error) -> SecretError {
    match error {
        keyring::Error::NoEntry => SecretError::Failed("no-entry".to_string()),
        keyring::Error::NoStorageAccess(_) | keyring::Error::PlatformFailure(_) => {
            SecretError::Unavailable
        }
        other => SecretError::Failed(other.to_string()),
    }
}
