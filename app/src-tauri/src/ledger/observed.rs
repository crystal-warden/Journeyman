//! What the backend saw for itself: the outcome of every toolchain command it ran.
//!
//! The webview used to report "the compile passed" to the ledger, so the record said what the interface
//! said (2026-10-12). Now the runner records each finished command here, and the
//! next session the webview appends takes these events, marked `observed`; compile outcomes the webview
//! sends itself are dropped. What only the interface can know (a quiz answer, a lesson step) is still
//! accepted, marked `reported`.

use super::chain::WorkEvent;
use std::sync::Mutex;

static PENDING: Mutex<Vec<WorkEvent>> = Mutex::new(Vec::new());

/// Bound on events waiting for a session: a webview that never appends cannot grow this without limit.
const MAX_PENDING: usize = 5_000;

/// The event kinds only the backend may record: the webview's claims of these are dropped.
pub const WITNESSED_KINDS: [&str; 2] = ["compile_ok", "compile_failed"];

fn now_ms() -> f64 {
  std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as f64).unwrap_or(0.0)
}

/// Record a finished toolchain command. `add` edits a manifest; it is not compile evidence.
pub fn observe(command: &str, success: bool) {
  observe_in_mode(command, success, false);
}

/// As [`observe`], for a run that may have been in host mode (no sandbox): the record says so in its detail, so the
/// ledger never presents a run without the sandbox as a confined one.
pub fn observe_in_mode(command: &str, success: bool, host: bool) {
  if command == "add" {
    return;
  }
  let mut pending = PENDING.lock().unwrap_or_else(|e| e.into_inner());
  if pending.len() >= MAX_PENDING {
    pending.remove(0);
  }
  pending.push(WorkEvent {
    kind: if success { "compile_ok" } else { "compile_failed" }.into(),
    t: now_ms(),
    chapter_id: None,
    artifact_hash: None,
    detail: Some(if host { format!("{command} (host mode)") } else { command.into() }),
    source: Some("observed".into()),
  });
}

/// Every observation not yet in a session, oldest first; the buffer is empty afterwards.
pub fn take() -> Vec<WorkEvent> {
  std::mem::take(&mut *PENDING.lock().unwrap_or_else(|e| e.into_inner()))
}

/// Put observations back (an append that failed must not lose them).
pub fn restore(mut events: Vec<WorkEvent>) {
  let mut pending = PENDING.lock().unwrap_or_else(|e| e.into_inner());
  events.append(&mut pending);
  *pending = events;
}

/// Forget every observation ("Delete My Data", clearing the ledger).
pub fn clear() {
  PENDING.lock().unwrap_or_else(|e| e.into_inner()).clear();
}

/// The session's events as the ledger stores them: the webview's, minus any compile outcome it claimed,
/// marked `reported`; then the backend's own observations; in time order. The span grows to cover both.
pub fn witnessed(mut reported: Vec<WorkEvent>, observed: Vec<WorkEvent>, started: &mut f64, ended: &mut f64) -> Vec<WorkEvent> {
  reported.retain(|e| !WITNESSED_KINDS.contains(&e.kind.as_str()));
  for e in &mut reported {
    e.source = Some("reported".into());
  }
  let mut events: Vec<WorkEvent> = reported.into_iter().chain(observed).collect();
  events.sort_by(|a, b| a.t.total_cmp(&b.t));
  if let (Some(first), Some(last)) = (events.first(), events.last()) {
    *started = started.min(first.t);
    *ended = ended.max(last.t);
  }
  events
}

#[cfg(test)]
mod tests {
  use super::*;

  /// A run without the sandbox is recorded as such: the ledger never shows it as an ordinary confined run.
  #[test]
  fn a_host_mode_run_is_marked_in_its_record() {
    clear();
    observe_in_mode("probe-host-xyz", true, true);
    observe_in_mode("probe-conf-xyz", true, false);
    let events = take();
    let detail = |c: &str| events.iter().filter_map(|e| e.detail.as_deref()).find(|d| d.starts_with(c)).map(str::to_string);
    assert_eq!(detail("probe-host-xyz").as_deref(), Some("probe-host-xyz (host mode)"));
    assert_eq!(detail("probe-conf-xyz").as_deref(), Some("probe-conf-xyz"));
  }
}
