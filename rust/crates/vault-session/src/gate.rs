//! 公司会话栅栏。旧修订号不能进入，切换前取消并等已准入任务结束。

use std::collections::HashMap;
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompanySession {
    pub company_id: Option<String>,
    pub revision: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionGateError {
    pub code: &'static str,
    pub message: String,
    pub expected: CompanySession,
    pub received: Option<CompanySession>,
}

impl std::fmt::Display for SessionGateError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for SessionGateError {}

impl SessionGateError {
    fn stale(expected: CompanySession, received: Option<CompanySession>) -> Self {
        Self {
            code: "SESSION_STALE",
            message: "公司会话已变更，请刷新当前数据后重试".to_string(),
            expected,
            received,
        }
    }

    fn switching(expected: CompanySession, received: Option<CompanySession>) -> Self {
        Self {
            code: "COMPANY_SWITCH_IN_PROGRESS",
            message: "公司正在切换，请稍后重试".to_string(),
            expected,
            received,
        }
    }

    fn timeout(expected: CompanySession) -> Self {
        Self {
            code: "COMPANY_SWITCH_IN_PROGRESS",
            message: "等待当前请求结束超时，已取消公司切换".to_string(),
            expected,
            received: None,
        }
    }
}

#[derive(Debug)]
pub enum TransitionError<E> {
    Gate(SessionGateError),
    Operation(E),
}

impl<E: std::fmt::Display> std::fmt::Display for TransitionError<E> {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Gate(error) => write!(formatter, "{error}"),
            Self::Operation(error) => write!(formatter, "{error}"),
        }
    }
}

impl<E: std::fmt::Debug + std::fmt::Display> std::error::Error for TransitionError<E> {}

struct ActiveRequest {
    cancel: Option<Arc<dyn Fn() + Send + Sync>>,
}

struct Inner {
    session: CompanySession,
    transitioning: bool,
    active: HashMap<u64, ActiveRequest>,
    next_id: u64,
}

struct Shared {
    inner: Mutex<Inner>,
    cv: Condvar,
}

#[derive(Clone)]
pub struct SessionGate {
    shared: Arc<Shared>,
}

impl Default for SessionGate {
    fn default() -> Self {
        Self::new()
    }
}

impl SessionGate {
    pub fn new() -> Self {
        Self {
            shared: Arc::new(Shared {
                inner: Mutex::new(Inner {
                    session: CompanySession { company_id: None, revision: 0 },
                    transitioning: false,
                    active: HashMap::new(),
                    next_id: 1,
                }),
                cv: Condvar::new(),
            }),
        }
    }

    pub fn session(&self) -> CompanySession {
        self.lock().session.clone()
    }

    pub fn is_transitioning(&self) -> bool {
        self.lock().transitioning
    }

    pub fn initialize(&self, company_id: Option<String>, revision: u64) -> Result<CompanySession, String> {
        let mut guard = self.lock();
        if guard.transitioning || !guard.active.is_empty() {
            return Err("公司会话只能在没有活动请求时初始化".to_string());
        }
        guard.session = CompanySession { company_id, revision };
        Ok(guard.session.clone())
    }

    pub fn assert_current(&self, received: Option<&CompanySession>) -> Result<(), SessionGateError> {
        let guard = self.lock();
        let expected = guard.session.clone();
        if guard.transitioning {
            return Err(SessionGateError::switching(expected, received.cloned()));
        }
        let current = received.is_some_and(|item| item.revision == expected.revision && item.company_id == expected.company_id);
        if !current {
            return Err(SessionGateError::stale(expected, received.cloned()));
        }
        Ok(())
    }

    pub fn enter(
        &self,
        received: Option<CompanySession>,
        cancel: Option<Arc<dyn Fn() + Send + Sync>>,
    ) -> Result<Lease, SessionGateError> {
        let mut guard = self.lock();
        let expected = guard.session.clone();
        if guard.transitioning {
            return Err(SessionGateError::switching(expected, received.clone()));
        }
        let current = received
            .as_ref()
            .is_some_and(|item| item.revision == expected.revision && item.company_id == expected.company_id);
        if !current {
            return Err(SessionGateError::stale(expected, received));
        }
        let id = guard.next_id;
        guard.next_id += 1;
        guard.active.insert(id, ActiveRequest { cancel });
        drop(guard);
        Ok(Lease { gate: self.clone(), id, released: false })
    }

    pub fn begin_transition_timeout(&self, timeout: Duration) -> Result<(), SessionGateError> {
        self.begin_window(None, 0, timeout)
    }

    pub fn begin_exclusive_timeout(&self, owner_request_id: u64, timeout: Duration) -> Result<ExclusiveGuard, SessionGateError> {
        self.begin_window(Some(owner_request_id), 1, timeout)?;
        Ok(ExclusiveGuard { gate: self.clone(), released: false })
    }

    pub fn commit_transition(&self, company_id: Option<String>) {
        let mut guard = self.lock();
        guard.session = CompanySession {
            company_id,
            revision: guard.session.revision.saturating_add(1),
        };
        guard.transitioning = false;
        self.shared.cv.notify_all();
    }

    pub fn abort_transition(&self) {
        let mut guard = self.lock();
        guard.transitioning = false;
        self.shared.cv.notify_all();
    }

    pub fn transition_timeout<T, E>(
        &self,
        next_company_id: Option<String>,
        timeout: Duration,
        operation: impl FnOnce() -> Result<T, E>,
    ) -> Result<T, TransitionError<E>> {
        self.begin_transition_timeout(timeout).map_err(TransitionError::Gate)?;
        match operation() {
            Ok(value) => {
                self.commit_transition(next_company_id);
                Ok(value)
            }
            Err(error) => {
                self.abort_transition();
                Err(TransitionError::Operation(error))
            }
        }
    }

    fn begin_window(&self, except: Option<u64>, max_active: usize, timeout: Duration) -> Result<(), SessionGateError> {
        {
            let mut guard = self.lock();
            if guard.transitioning {
                return Err(SessionGateError::switching(guard.session.clone(), None));
            }
            guard.transitioning = true;
        }
        self.cancel_requests(except);
        if let Err(error) = self.wait_for_drain(max_active, timeout) {
            self.abort_transition();
            return Err(error);
        }
        Ok(())
    }

    fn cancel_requests(&self, except: Option<u64>) {
        let callbacks = {
            let guard = self.lock();
            guard
                .active
                .iter()
                .filter(|(id, _)| Some(**id) != except)
                .filter_map(|(_, request)| request.cancel.clone())
                .collect::<Vec<_>>()
        };
        for callback in callbacks {
            callback();
        }
    }

    fn wait_for_drain(&self, max_active: usize, timeout: Duration) -> Result<(), SessionGateError> {
        let deadline = Instant::now() + timeout;
        let mut guard = self.lock();
        loop {
            if guard.active.len() <= max_active {
                return Ok(());
            }
            let now = Instant::now();
            if now >= deadline {
                return Err(SessionGateError::timeout(guard.session.clone()));
            }
            let (next, wait) = self.shared.cv.wait_timeout(guard, deadline - now).unwrap();
            guard = next;
            if wait.timed_out() && guard.active.len() > max_active {
                return Err(SessionGateError::timeout(guard.session.clone()));
            }
        }
    }

    fn release_id(&self, id: u64) {
        let mut guard = self.lock();
        guard.active.remove(&id);
        self.shared.cv.notify_all();
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.shared.inner.lock().unwrap()
    }
}

pub struct Lease {
    gate: SessionGate,
    id: u64,
    released: bool,
}

impl Lease {
    pub fn request_id(&self) -> u64 {
        self.id
    }

    pub fn release(&mut self) {
        if self.released {
            return;
        }
        self.released = true;
        self.gate.release_id(self.id);
    }
}

impl Drop for Lease {
    fn drop(&mut self) {
        self.release();
    }
}

pub struct ExclusiveGuard {
    gate: SessionGate,
    released: bool,
}

impl ExclusiveGuard {
    pub fn release(&mut self) {
        self.finish(None);
    }

    pub fn release_with_company(&mut self, company_id: Option<String>) {
        self.finish(Some(company_id));
    }

    fn finish(&mut self, next: Option<Option<String>>) {
        if self.released {
            return;
        }
        self.released = true;
        if let Some(company_id) = next {
            self.gate.commit_transition(company_id);
        } else {
            self.gate.abort_transition();
        }
    }
}

impl Drop for ExclusiveGuard {
    fn drop(&mut self) {
        self.release();
    }
}

/// 一次已准入的任务。完成时若修订号已变，或切换已经取消它，结果被拒绝。
pub struct TaskToken {
    pub session: CompanySession,
    cancelled: Arc<std::sync::atomic::AtomicBool>,
    lease: Lease,
}

impl TaskToken {
    pub fn is_cancelled(&self) -> bool {
        self.cancelled.load(std::sync::atomic::Ordering::SeqCst)
    }

    pub fn request_id(&self) -> u64 {
        self.lease.request_id()
    }

    pub fn release_lease(&mut self) {
        self.lease.release();
    }
}

impl SessionGate {
    pub fn admit_current(&self) -> Result<TaskToken, SessionGateError> {
        let session = self.session();
        let cancelled = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let flag = cancelled.clone();
        let lease = self.enter(
            Some(session.clone()),
            Some(Arc::new(move || flag.store(true, std::sync::atomic::Ordering::SeqCst))),
        )?;
        Ok(TaskToken { session, cancelled, lease })
    }

    pub fn accept_task_result<T>(&self, token: &TaskToken, value: T) -> Result<T, SessionGateError> {
        if token.is_cancelled() && self.is_transitioning() {
            return Err(SessionGateError::switching(self.session(), Some(token.session.clone())));
        }
        self.assert_current(Some(&token.session))?;
        if token.is_cancelled() {
            return Err(SessionGateError::stale(self.session(), Some(token.session.clone())));
        }
        Ok(value)
    }
}
