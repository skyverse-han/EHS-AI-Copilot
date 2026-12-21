use std::cell::{Cell, RefCell};
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::Arc;

use crate::error::AppError;
use crate::types::CompanySession;

#[derive(Clone, Debug)]
pub struct Clock(Arc<AtomicI64>);

impl Clock {
    pub fn new(now: i64) -> Self {
        Self(Arc::new(AtomicI64::new(now)))
    }

    pub fn now(&self) -> i64 {
        self.0.load(Ordering::SeqCst)
    }

    pub fn set(&self, now: i64) {
        self.0.store(now, Ordering::SeqCst);
    }
}

impl Default for Clock {
    fn default() -> Self {
        Self::new(1_700_000_000_000)
    }
}

#[derive(Debug)]
pub struct SessionState {
    pub company_id: RefCell<String>,
    pub revision: Cell<u64>,
    pub db_ready: Cell<bool>,
    pub transitioning: Cell<bool>,
    pub aborted: Cell<bool>,
}

impl SessionState {
    pub fn new(company_id: impl Into<String>, revision: u64) -> Self {
        Self {
            company_id: RefCell::new(company_id.into()),
            revision: Cell::new(revision),
            db_ready: Cell::new(true),
            transitioning: Cell::new(false),
            aborted: Cell::new(false),
        }
    }

    pub fn current(&self) -> CompanySession {
        CompanySession {
            company_id: self.company_id.borrow().clone(),
            revision: self.revision.get(),
        }
    }

    pub fn assert_current(&self, received: &CompanySession) -> Result<(), AppError> {
        if self.aborted.get() {
            return Err(AppError::new(
                "COMPANY_SWITCH_IN_PROGRESS",
                "企业会话已变更，请重试",
            ));
        }
        if self.transitioning.get() {
            return Err(AppError::new(
                "COMPANY_SWITCH_IN_PROGRESS",
                "公司正在切换，请稍后重试",
            ));
        }
        let current = self.current();
        if received.company_id != current.company_id || received.revision != current.revision {
            return Err(AppError::new(
                "SESSION_STALE",
                "公司会话已变更，请刷新当前数据后重试",
            ));
        }
        if received.company_id.is_empty() || !self.db_ready.get() {
            return Err(AppError::new("DB_NOT_READY", "当前企业数据库未就绪"));
        }
        Ok(())
    }
}

pub fn feature_unavailable() -> AppError {
    AppError::new(
        "FEATURE_UNAVAILABLE",
        "AI API 请求失败，请检查连接和设置后重试",
    )
}
