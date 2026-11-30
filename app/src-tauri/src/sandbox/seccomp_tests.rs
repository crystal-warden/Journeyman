//! Tests for `seccomp.rs`.

use crate::test_support::*;

#[test]
fn test_escape_forbidden_syscall_is_blocked() {
  if !bwrap_available() {
    eprintln!("SKIP: bwrap unavailable; namespace isolation not under test");
    return;
  }
  #[cfg(target_os = "linux")]
  if super::seccomp::filter_program().is_none() {
    eprintln!("SKIP: no seccomp syscall table for this architecture");
    return;
  }
  if !std::path::Path::new("/usr/bin/unshare").exists() {
    eprintln!("SKIP: /usr/bin/unshare not installed; no probe binary for the filter");
    return;
  }

  let temp = tempfile::tempdir().unwrap();
  let ws = temp.path().join("workspace");
  std::fs::create_dir_all(&ws).unwrap();

  // `unshare(2)` is on the deny-list: nesting a new namespace is how sandboxed code tries to
  // build itself a more privileged view. The syscall must fail with EPERM — which the filter
  // does, and which bwrap's namespaces alone do NOT (an unprivileged user namespace is
  // ordinarily creatable inside the sandbox). That difference is why this probe is evidence
  // about SECCOMP specifically rather than about confinement in general.
  let res = run_attack_in_sandbox(
    &ws,
    "/usr/bin/unshare --user true 2>/dev/null && echo SYSCALL_ALLOWED || echo SYSCALL_BLOCKED",
  );

  assert!(
    !res.stdout.contains("SYSCALL_ALLOWED"),
    "SANDBOX ESCAPE: a denied syscall succeeded — the seccomp filter is not installed. \
     stdout={} stderr={}",
    res.stdout,
    res.stderr
  );
  assert!(
    res.stdout.contains("SYSCALL_BLOCKED"),
    "expected the syscall probe to report blocked, got stdout={} stderr={}",
    res.stdout,
    res.stderr
  );
}

/// The filter must not break the thing it protects: ordinary work still runs.
///
/// A syscall filter that breaks compiling gets switched off, and a switched-off filter protects
/// nothing — so "the deny-list is narrow enough" is a property worth asserting, not assuming.
#[test]
fn test_seccomp_does_not_break_ordinary_execution() {
  if !bwrap_available() {
    eprintln!("SKIP: bwrap unavailable");
    return;
  }
  let temp = tempfile::tempdir().unwrap();
  let ws = temp.path().join("workspace");
  std::fs::create_dir_all(&ws).unwrap();

  // Threads, file I/O, subprocesses, pipes — the syscall families a compile actually needs.
  let res = run_attack_in_sandbox(
    &ws,
    "echo hello > f.txt && cat f.txt && ls -1 . | wc -l && echo WORK_OK",
  );
  assert!(
    res.stdout.contains("WORK_OK") && res.stdout.contains("hello"),
    "the seccomp filter broke ordinary sandboxed work. stdout={} stderr={}",
    res.stdout,
    res.stderr
  );
}
