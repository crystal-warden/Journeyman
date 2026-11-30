//! macOS sandbox-exec integration.

use std::path::{Path, PathBuf};

/// Locate macOS `sandbox-exec`. `None` off macOS (the whole macOS confinement path is compiled out
/// of the guarantee but the function exists everywhere so callers need no `cfg`).
///
/// Always `None` in the Mac App Store flavor: a process already inside the App Sandbox cannot apply
/// a second sandbox profile to its children, and that flavor is confined by the App Sandbox instead
/// (`IsolationLevel::AppSandbox`).
pub fn find_sandbox_exec() -> Option<PathBuf> {
  #[cfg(all(target_os = "macos", not(feature = "app-store")))]
  {
    let p = PathBuf::from("/usr/bin/sandbox-exec");
    if p.is_file() {
      return Some(p);
    }
  }
  None
}

/// The SBPL profile that confines a child on macOS: allow by default, then subtract what bwrap gives
/// on Linux — **no network** beyond a narrow loopback allowance (below), **writes confined to the
/// workspace** — plus a read-deny of the
/// crown-jewel secret paths (`~/.ssh`, cloud creds, keychains) as defense in depth. Most reads and
/// all exec stay open (the bundled toolchain lives on the read-only host and there is no mount
/// namespace to hide it behind); `/dev` writes stay open so the process can reach null/its own pipes.
/// `TMPDIR` is pointed at the workspace by the runner, so scratch writes land inside the allowed tree.
pub fn macos_sandbox_profile(workspace_dir: &Path) -> String {
  // sandbox-exec matches on the RESOLVED (symlink-free) path, and macOS `/var` is a symlink to
  // `/private/var` — so a workspace under `/var/folders/...` must be allowed by its canonical
  // `/private/var/...` form or even the workspace's own writes are denied. Allow both spellings.
  let raw = workspace_dir.to_string_lossy().to_string();
  let canon = std::fs::canonicalize(workspace_dir)
    .map(|p| p.to_string_lossy().to_string())
    .unwrap_or_else(|_| raw.clone());
  // Subtract the crown-jewel secret paths from reads. With no network and workspace-only writes a
  // read alone cannot be exfiltrated, but denying the obvious targets is cheap defense in depth, and
  // no compiler or interpreter needs them. Everything else stays readable so the toolchain still
  // resolves its libraries and sysroot. Skipped when $HOME is unset (keeps the prior allow-default).
  let deny_reads = std::env::var("HOME")
    .ok()
    .filter(|h| !h.is_empty())
    .map(|h| {
      format!(
        "(deny file-read*\n\
         \x20   (subpath \"{h}/.ssh\")\n\
         \x20   (subpath \"{h}/.aws\")\n\
         \x20   (subpath \"{h}/.gnupg\")\n\
         \x20   (subpath \"{h}/.docker\")\n\
         \x20   (subpath \"{h}/.kube\")\n\
         \x20   (subpath \"{h}/Library/Keychains\")\n\
         \x20   (literal \"{h}/.netrc\")\n\
         \x20   (literal \"{h}/.npmrc\")\n\
         \x20   (literal \"{h}/.git-credentials\"))\n"
      )
    })
    .unwrap_or_default();
  let deny_app_data = app_data_read_denials(workspace_dir, std::env::var("HOME").ok().as_deref());
  // The loopback allowance, the macOS equivalent of Linux's private-namespace `lo`. A learner's server
  // may bind and accept on localhost (the ch17 intake service, the ch21 portal, a test's own server);
  // outbound connections reach only `LOOPBACK_PORTS`, never the internet and never another app's port;
  // unix sockets work only under the workspace (the serve bridge's socket lives there).
  let outbound: String = super::LOOPBACK_PORTS
    .map(|p| format!("\n\x20   (remote ip \"localhost:{p}\")"))
    .collect();
  let loopback = format!(
    "(allow network-bind network-inbound (local ip \"localhost:*\"))\n\
     (allow network-outbound{outbound})\n\
     (allow network-bind network-outbound\n\
     \x20   (local unix-socket (subpath \"{raw}\")) (local unix-socket (subpath \"{canon}\"))\n\
     \x20   (remote unix-socket (subpath \"{raw}\")) (remote unix-socket (subpath \"{canon}\")))\n"
  );
  format!(
    "(version 1)\n\
     (allow default)\n\
     (deny network*)\n\
     {loopback}\
     {deny_reads}\
     {deny_app_data}\
     {LEAVE_THE_SANDBOX_DENIALS}\
     (deny file-write*)\n\
     (allow file-write* (subpath \"{raw}\") (subpath \"{canon}\"))\n\
     (allow file-write-data\n\
     \x20   (literal \"/dev/null\")\n\
     \x20   (literal \"/dev/zero\")\n\
     \x20   (literal \"/dev/random\")\n\
     \x20   (literal \"/dev/urandom\")\n\
     \x20   (subpath \"/dev/fd\"))\n"
  )
}

/// The ways out of a sandbox-exec profile that allows by default, closed: a sandboxed program that asks another process
/// to start something has that something started OUTSIDE the profile, by launchd, with all of the user's rights.
/// `open -a Terminal script.command` (LaunchServices), `osascript -e 'tell application "Terminal" to do script ...'`
/// (Apple Events) and `launchctl submit` (a launchd job) are each a whole escape, and `launchctl` jobs outlive the run
/// and the app. The clipboard (the pasteboard server) is a way to plant text the learner will paste and to read what
/// they copied. Nothing a compiler or an interpreter runs needs any of them. By code reading (2026-11-09): this host had
/// no Mac to run it on, and `macos_sandbox_confines_writes_to_the_workspace` on the Mac also proves the profile still
/// compiles under `sandbox-exec` with these rules in it.
pub const LEAVE_THE_SANDBOX_DENIALS: &str = "(deny appleevent-send)\n\
(deny lsopen)\n\
(deny mach-lookup\n\
\x20   (global-name \"com.apple.coreservices.launchservicesd\")\n\
\x20   (global-name \"com.apple.coreservices.appleevents\")\n\
\x20   (global-name \"com.apple.pasteboard.1\"))\n\
(deny process-exec\n\
\x20   (literal \"/usr/bin/open\")\n\
\x20   (literal \"/usr/bin/osascript\")\n\
\x20   (literal \"/bin/launchctl\")\n\
\x20   (literal \"/usr/bin/pbcopy\")\n\
\x20   (literal \"/usr/bin/pbpaste\"))\n";

/// Read denials for the app's own data beside the workspaces: the practice ledger with its signing keys, the record
/// documents, the pack activations, the crash reports, the log of the mentor's answers, the app's log and its web
/// storage. The profile allows reads by default (the toolchain a pack brings lives outside the system folders), so
/// without these a learner's program could read the keys that sign the learner's own record. Found from the workspace
/// itself, which lives at `<app data>/workspaces/<pack>` (the store flavour keeps its workspaces in a folder the
/// learner chose and does not use this profile). Empty when the layout is not that one.
pub fn app_data_read_denials(workspace_dir: &Path, home: Option<&str>) -> String {
  let canon = std::fs::canonicalize(workspace_dir).unwrap_or_else(|_| workspace_dir.to_path_buf());
  let mut bases: Vec<PathBuf> = Vec::new();
  for ws in [workspace_dir.to_path_buf(), canon] {
    if let Some(root) = ws.parent().filter(|p| p.file_name().is_some_and(|n| n == "workspaces")) {
      if let Some(base) = root.parent() {
        if !bases.contains(&base.to_path_buf()) {
          bases.push(base.to_path_buf());
        }
      }
    }
  }
  if bases.is_empty() {
    return String::new();
  }
  let mut rules = String::from("(deny file-read*");
  for base in &bases {
    let b = base.display();
    for dir in ["ledger", "records", "activations", "crash-reports"] {
      rules.push_str(&format!("\n\x20   (subpath \"{b}/{dir}\")"));
    }
    rules.push_str(&format!("\n\x20   (literal \"{b}/ai-provenance.jsonl\")"));
    if let (Some(home), Some(id)) = (home.filter(|h| !h.is_empty()), base.file_name().and_then(|n| n.to_str())) {
      for dir in ["Library/Logs", "Library/WebKit", "Library/Caches"] {
        rules.push_str(&format!("\n\x20   (subpath \"{home}/{dir}/{id}\")"));
      }
    }
  }
  rules.push_str(")\n");
  rules
}

/// The Rust toolchain's own programs, by file name. A sandboxed program that is not one of them may not start
/// them: on macOS the profile otherwise allows every exec, and a Python lesson's code started the machine's
/// `~/.cargo/bin/cargo` (measured 2026-10-19). Cargo is not run from Python content. Linux refuses it
/// already (Landlock), and the Windows cage is granted the Rust folders for Rust toolchains only.
pub const RUST_TOOLS: [&str; 8] = ["cargo", "rustc", "rustup", "rustdoc", "rustfmt", "clippy-driver", "rust-gdb", "rust-lldb"];

/// Whether `program` is one of [`RUST_TOOLS`] (the Rust pack's commands start cargo itself).
pub fn is_rust_tool(program: &std::path::Path) -> bool {
  program.file_stem().and_then(|n| n.to_str()).is_some_and(|n| RUST_TOOLS.contains(&n) || n.starts_with("cargo-"))
}

/// The rule appended to a profile for any program that is not a Rust tool. SBPL takes the last matching rule,
/// so it overrides the profile's `(allow default)` for these paths only.
pub fn deny_rust_tools_rule() -> String {
  let names = RUST_TOOLS.join("|");
  format!("(deny process-exec (regex #\"/({names}|cargo-[^/]+)$\"))\n")
}


#[cfg(test)]
mod rust_tool_tests {
  use super::*;
  use std::path::Path;

  /// The profile closes the ways a sandboxed program could have something started outside it, and the clipboard.
  /// The rules are checked here as text on every platform; that they hold (and that sandbox-exec still accepts the
  /// profile) needs a run on a Mac.
  #[test]
  fn the_profile_closes_the_ways_out_of_the_sandbox() {
    let profile = macos_sandbox_profile(Path::new("/tmp/jm-ws"));
    for rule in ["(deny appleevent-send)", "(deny lsopen)", "com.apple.coreservices.launchservicesd", "com.apple.pasteboard.1", "(literal \"/usr/bin/osascript\")", "(literal \"/bin/launchctl\")", "(literal \"/usr/bin/open\")"] {
      assert!(profile.contains(rule), "{rule} missing from:\n{profile}");
    }
    // After the allow-default line, so they take precedence (SBPL takes the last matching rule).
    assert!(profile.find("(allow default)").unwrap() < profile.find("(deny lsopen)").unwrap());
  }

  /// The app's own data beside the workspaces (the ledger's keys above all) is not readable from a run.
  #[test]
  fn the_profile_hides_the_apps_own_data_from_a_run() {
    let base = Path::new("/Users/l/Library/Application Support/com.crystalwarden.journeyman");
    let rules = app_data_read_denials(&base.join("workspaces").join("python"), Some("/Users/l"));
    for p in ["ledger", "records", "activations", "crash-reports"] {
      assert!(rules.contains(&format!("(subpath \"{}/{p}\")", base.display())), "{p}: {rules}");
    }
    assert!(rules.contains("ai-provenance.jsonl"), "{rules}");
    assert!(rules.contains("(subpath \"/Users/l/Library/Logs/com.crystalwarden.journeyman\")"), "{rules}");
    assert!(rules.contains("(subpath \"/Users/l/Library/WebKit/com.crystalwarden.journeyman\")"), "{rules}");
    assert!(!rules.contains("workspaces"), "the workspaces themselves stay readable: {rules}");
    assert_eq!(app_data_read_denials(Path::new("/tmp/elsewhere/ws"), Some("/Users/l")), "", "another layout: nothing to deny");
  }

  #[test]
  fn rust_tools_are_known_by_name_and_python_is_not() {
    assert!(is_rust_tool(Path::new("/Users/x/.cargo/bin/cargo")));
    assert!(is_rust_tool(Path::new("/opt/toolchain/bin/rustc")));
    assert!(is_rust_tool(Path::new("/opt/toolchain/bin/cargo-clippy")));
    assert!(!is_rust_tool(Path::new("/opt/toolchain/bin/python3.14")));
    assert!(!is_rust_tool(Path::new("/ws/target/debug/receive")));
  }

  #[test]
  fn the_deny_rule_names_every_rust_tool() {
    let rule = deny_rust_tools_rule();
    assert!(rule.starts_with("(deny process-exec (regex #\"/("));
    for t in RUST_TOOLS {
      assert!(rule.contains(t), "{t} missing from {rule}");
    }
  }
}
