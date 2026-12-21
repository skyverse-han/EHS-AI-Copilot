use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use vault_session::{CompanySession, SessionGate};

fn session(id: &str, revision: u64) -> CompanySession {
    CompanySession { company_id: Some(id.to_string()), revision }
}

fn enter_err(result: Result<vault_session::Lease, vault_session::SessionGateError>) -> vault_session::SessionGateError {
    match result {
        Ok(_) => panic!("应当拒绝这次进入"),
        Err(error) => error,
    }
}

#[test]
fn admits_only_the_captured_company_revision() {
    let gate = SessionGate::new();
    gate.initialize(Some("company-a".into()), 4).unwrap();
    let mut lease = gate.enter(Some(session("company-a", 4)), None).unwrap();
    let stale = gate.assert_current(Some(&session("company-a", 3))).unwrap_err();
    assert_eq!(stale.code, "SESSION_STALE");
    let other = enter_err(gate.enter(Some(session("company-b", 4)), None));
    assert_eq!(other.code, "SESSION_STALE");
    lease.release();
}

#[test]
fn freezes_admission_and_drains_before_transition() {
    let gate = SessionGate::new();
    gate.initialize(Some("company-a".into()), 1).unwrap();
    let cancelled = Arc::new(AtomicBool::new(false));
    let flag = cancelled.clone();
    let mut lease = gate
        .enter(Some(session("company-a", 1)), Some(Arc::new(move || flag.store(true, Ordering::SeqCst))))
        .unwrap();
    let worker = gate.clone();
    let transition = thread::spawn(move || {
        worker.transition_timeout(Some("company-b".into()), Duration::from_millis(2000), || Ok::<(), String>(()))
    });
    let started = std::time::Instant::now();
    while !cancelled.load(Ordering::SeqCst) {
        if started.elapsed() > Duration::from_secs(2) {
            panic!("切换没有取消已准入的任务");
        }
        thread::yield_now();
    }
    assert!(gate.is_transitioning());
    let blocked = enter_err(gate.enter(Some(session("company-a", 1)), None));
    assert_eq!(blocked.code, "COMPANY_SWITCH_IN_PROGRESS");
    lease.release();
    transition.join().unwrap().unwrap();
    assert_eq!(gate.session(), session("company-b", 2));
    assert!(!gate.is_transitioning());
}

#[test]
fn keeps_the_old_session_when_transition_fails_or_times_out() {
    let gate = SessionGate::new();
    gate.initialize(Some("company-a".into()), 7).unwrap();
    let failed = gate
        .transition_timeout(Some("company-b".into()), Duration::from_millis(100), || Err::<(), _>("open failed".to_string()))
        .unwrap_err();
    assert_eq!(failed.to_string(), "open failed");
    assert_eq!(gate.session(), session("company-a", 7));
    assert!(!gate.is_transitioning());

    let mut lease = gate.enter(Some(session("company-a", 7)), None).unwrap();
    let timed_out = gate
        .transition_timeout(Some("company-b".into()), Duration::from_millis(40), || Ok::<(), String>(()))
        .unwrap_err();
    assert_eq!(timed_out.to_string(), "等待当前请求结束超时，已取消公司切换");
    assert_eq!(gate.session(), session("company-a", 7));
    assert!(!gate.is_transitioning());
    lease.release();
}

#[test]
fn exclusive_owner_drains_peers_without_waiting_on_itself() {
    let gate = SessionGate::new();
    gate.initialize(Some("company-a".into()), 2).unwrap();
    let mut owner = gate.enter(Some(session("company-a", 2)), None).unwrap();
    let calls = Arc::new(AtomicUsize::new(0));
    let slot: Arc<Mutex<Option<vault_session::Lease>>> = Arc::new(Mutex::new(None));
    let calls2 = calls.clone();
    let slot2 = slot.clone();
    let cancel = Arc::new(move || {
        calls2.fetch_add(1, Ordering::SeqCst);
        if let Some(peer) = slot2.lock().unwrap().as_mut() {
            peer.release();
        }
    });
    let peer = gate.enter(Some(session("company-a", 2)), Some(cancel)).unwrap();
    *slot.lock().unwrap() = Some(peer);
    let mut exclusive = gate.begin_exclusive_timeout(owner.request_id(), Duration::from_millis(200)).unwrap();
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    assert!(gate.is_transitioning());
    let blocked = enter_err(gate.enter(Some(session("company-a", 2)), None));
    assert_eq!(blocked.code, "COMPANY_SWITCH_IN_PROGRESS");
    exclusive.release();
    owner.release();
    if let Some(peer) = slot.lock().unwrap().as_mut() {
        peer.release();
    }
    assert_eq!(gate.session(), session("company-a", 2));
    assert!(!gate.is_transitioning());
}
