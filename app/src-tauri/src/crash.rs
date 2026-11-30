//! Crash reports: written on this computer when the app crashes, and never sent by the app.
//!
//! Two kinds of crash write one: a Rust panic (the hook [`install_panic_hook`] sets in setup) and an error the window
//! did not handle, which the webview reports through [`record_window_crash`] (src/features/app/crashReports.ts). A
//! report is a short text file in `<app data>/crash-reports`: the time, the app version and build, the operating system
//! and processor, the message and a backtrace or stack. It never holds the learner's code or the contents of a file,
//! and every path inside the learner's workspaces is replaced before anything is written (see [`Redactor`]); the home
//! folder is written as `~`, so the user name does not appear either. A window error's quoted text is left out
//! ([`strip_quoted`]), and a long message is cut. At most [`KEEP`] reports are kept, the newest.
//!
//! On the next launch the window offers, once, to add the newest new report to Report a Problem, which shows it to the
//! learner to read before they attach it to an email of their own. Saying no leaves it on disk. Report a Problem lists
//! every report and deletes them, and Delete My Data removes the folder.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

/// The folder in app data that holds the reports.
pub const DIR: &str = "crash-reports";
/// Reports kept; writing one more removes the oldest.
pub const KEEP: usize = 5;
/// The name of the newest report the window has offered, so each is offered once.
const OFFERED: &str = "offered";
/// A message longer than this is cut: a crash's message is a sentence, and a long one may be carrying text that is not
/// the app's own.
const MESSAGE_LIMIT: usize = 2_000;
/// A backtrace or stack longer than this is cut.
const STACK_LIMIT: usize = 24_000;
/// What a workspace path is written as.
pub const WORKSPACE_MARK: &str = "<your workspace>";

/// One crash, before it is redacted and written.
pub struct Crash {
  /// "A Rust panic in thread 'main'", "An unhandled error in the window", and so on.
  pub kind: String,
  pub message: String,
  /// The app's own source position of a panic.
  pub location: Option<String>,
  pub stack: String,
}

/// Replaces the learner's private paths in a report's text: each workspace folder, with the rest of the path that
/// follows it (a file name the learner chose is theirs too), becomes [`WORKSPACE_MARK`], and the home folder `~`.
pub struct Redactor {
  workspaces: Vec<String>,
  home: Option<String>,
}

/// The characters that end a path inside a message: a path runs to the next space, quote, bracket or colon (a colon
/// after the folder is a line number or the message going on; a drive letter's comes only before it).
fn ends_path(c: char) -> bool {
  c.is_whitespace() || matches!(c, ':' | '"' | '\'' | '`' | '(' | ')' | '<' | '>' | '[' | ']' | '{' | '}' | ',' | ';')
}

/// A path in each separator spelling, since a message may carry either on Windows.
fn spellings(path: &Path) -> Vec<String> {
  let text = path.to_string_lossy().trim_end_matches(['/', '\\']).to_string();
  if text.len() < 2 {
    return Vec::new();
  }
  let mut out = vec![text.clone(), text.replace('\\', "/"), text.replace('/', "\\")];
  out.sort();
  out.dedup();
  out
}

impl Redactor {
  pub fn new(workspaces: &[PathBuf], home: Option<&Path>) -> Self {
    let mut workspaces: Vec<String> = workspaces.iter().flat_map(|p| spellings(p)).collect();
    // The longest first, so a folder inside another is matched whole.
    workspaces.sort_by_key(|p| std::cmp::Reverse(p.len()));
    Redactor { workspaces, home: home.map(|h| h.to_string_lossy().trim_end_matches(['/', '\\']).to_string()).filter(|h| h.len() > 1) }
  }

  /// The redactor for this computer: the workspaces under `app_data`, the folder the store build's learner chose, and
  /// the home folder.
  pub fn for_app_data(app_data: &Path) -> Self {
    let mut folders = vec![app_data.join("workspaces"), app_data.join("workspace")];
    if let Some(chosen) = crate::workspace::root::recorded_folder(app_data) {
      folders.push(chosen);
    }
    let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from);
    Redactor::new(&folders, home.as_deref())
  }

  pub fn redact(&self, text: &str) -> String {
    let mut out = text.to_string();
    for folder in &self.workspaces {
      let mut done = String::with_capacity(out.len());
      let mut rest = out.as_str();
      while let Some(at) = rest.find(folder.as_str()) {
        done.push_str(&rest[..at]);
        done.push_str(WORKSPACE_MARK);
        let after = &rest[at + folder.len()..];
        let end = after.find(ends_path).unwrap_or(after.len());
        rest = &after[end..];
      }
      done.push_str(rest);
      out = done;
    }
    if let Some(home) = &self.home {
      for spelling in [home.clone(), home.replace('\\', "/"), home.replace('/', "\\")] {
        out = out.replace(&spelling, "~");
      }
    }
    out
  }
}

/// What quoted text in a window error is written as.
pub const QUOTED_MARK: &str = "\"[quoted text left out]\"";

/// `text` with every double-quoted run left out. A browser engine quotes the input it failed on in its messages (a JSON
/// parse error carries the start of the text it was given, which may be a file of the learner's), so a window error's
/// quotes are never written. An unpaired quote leaves out the rest.
pub fn strip_quoted(text: &str) -> String {
  let mut out = String::with_capacity(text.len());
  let mut parts = text.split('"');
  out.push_str(parts.next().unwrap_or(""));
  let mut inside = true;
  for part in parts {
    if inside {
      out.push_str(QUOTED_MARK);
    } else {
      out.push_str(part);
    }
    inside = !inside;
  }
  out
}

/// `text` cut to `limit` characters, saying so.
fn capped(text: &str, limit: usize) -> String {
  match text.char_indices().nth(limit) {
    Some((at, _)) => format!("{}\n[cut here: the rest was longer than a crash report keeps]", &text[..at]),
    None => text.to_string(),
  }
}

/// The civil date and time of `secs` since the epoch, in UTC: (year, month, day, hour, minute, second).
pub(crate) fn civil(secs: u64) -> (i64, u32, u32, u32, u32, u32) {
  let days = (secs / 86_400) as i64;
  let rem = secs % 86_400;
  // Howard Hinnant's days-to-civil.
  let z = days + 719_468;
  let era = z.div_euclid(146_097);
  let doe = z.rem_euclid(146_097);
  let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
  let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
  let mp = (5 * doy + 2) / 153;
  let day = (doy - (153 * mp + 2) / 5 + 1) as u32;
  let month = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
  let year = yoe + era * 400 + i64::from(month <= 2);
  (year, month, day, (rem / 3_600) as u32, (rem % 3_600 / 60) as u32, (rem % 60) as u32)
}

/// The report's text. Pure, so the suite reads exactly what would be written.
pub fn render(crash: &Crash, version: &str, when: SystemTime, redactor: &Redactor) -> String {
  let secs = when.duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
  let (y, mo, d, h, mi, s) = civil(secs);
  let build = if crate::flavor::STORE_BUILD { "Mac App Store" } else { "direct download" };
  let mut text = format!(
    "Journeyman crash report\n\
     Written: {y:04}-{mo:02}-{d:02} {h:02}:{mi:02}:{s:02} UTC\n\
     Journeyman {version} ({build} build)\n\
     Computer: {} on {}\n\
     What happened: {}\n",
    std::env::consts::OS,
    std::env::consts::ARCH,
    crash.kind,
  );
  if let Some(location) = &crash.location {
    text.push_str(&format!("Where in Journeyman: {}\n", redactor.redact(location)));
  }
  text.push_str(&format!("\nMessage:\n{}\n", redactor.redact(&capped(crash.message.trim(), MESSAGE_LIMIT))));
  let stack = crash.stack.trim();
  text.push_str(&format!(
    "\nBacktrace:\n{}\n",
    if stack.is_empty() { "(none was recorded)".to_string() } else { redactor.redact(&capped(stack, STACK_LIMIT)) }
  ));
  text.push_str(
    "\nThis report was written on this computer and Journeyman has not sent it anywhere. It holds the app's own \
     messages, never your code or the contents of your files; paths inside your workspace are written as \
     <your workspace> and your home folder as ~.\n",
  );
  text
}

/// Whether `name` is a report's file name, and nothing that could name another file.
pub fn is_report_name(name: &str) -> bool {
  name.starts_with("crash-")
    && name.ends_with(".txt")
    && name.len() <= 64
    && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '.')
    && !name.contains("..")
}

/// The reports in `dir`, oldest first (their names sort by time).
pub fn report_names(dir: &Path) -> Vec<String> {
  let mut names: Vec<String> = std::fs::read_dir(dir)
    .into_iter()
    .flatten()
    .flatten()
    .filter_map(|e| e.file_name().into_string().ok())
    .filter(|n| is_report_name(n))
    .collect();
  names.sort();
  names
}

/// Write one report to `dir` and keep only the newest [`KEEP`]. Returns the new report's file name.
pub fn write_report(dir: &Path, crash: &Crash, version: &str, when: SystemTime, redactor: &Redactor) -> std::io::Result<String> {
  std::fs::create_dir_all(dir)?;
  let since = when.duration_since(UNIX_EPOCH).unwrap_or_default();
  let (y, mo, d, h, mi, s) = civil(since.as_secs());
  let stem = format!("crash-{y:04}{mo:02}{d:02}-{h:02}{mi:02}{s:02}-{:03}", since.subsec_millis());
  let mut name = format!("{stem}.txt");
  let mut n = 1;
  while dir.join(&name).exists() {
    name = format!("{stem}-{n}.txt");
    n += 1;
  }
  std::fs::write(dir.join(&name), render(crash, version, when, redactor))?;
  let names = report_names(dir);
  for old in names.iter().take(names.len().saturating_sub(KEEP)) {
    let _ = std::fs::remove_file(dir.join(old));
  }
  Ok(name)
}

/// Where the reports are kept, for this launch. Set in setup.
static REPORTS: OnceLock<(PathBuf, String)> = OnceLock::new();
/// The newest report written before this launch and not yet offered, found in setup.
static PENDING: Mutex<Option<String>> = Mutex::new(None);

/// The newest report in `dir` that was not offered before.
pub fn unoffered(dir: &Path) -> Option<String> {
  let newest = report_names(dir).pop()?;
  let offered = std::fs::read_to_string(dir.join(OFFERED)).unwrap_or_default();
  (newest.as_str() > offered.trim()).then_some(newest)
}

/// Mark `name`, and every report before it, offered.
pub fn mark_offered(dir: &Path, name: &str) -> std::io::Result<()> {
  std::fs::create_dir_all(dir)?;
  std::fs::write(dir.join(OFFERED), name)
}

/// Write crash reports from now on, and find the report a previous launch left, if any. Called first in setup.
pub fn init(app_data: &Path, version: &str) {
  let dir = app_data.join(DIR);
  *PENDING.lock().unwrap_or_else(|e| e.into_inner()) = unoffered(&dir);
  let _ = REPORTS.set((dir.clone(), version.to_string()));
  install_panic_hook(dir, app_data.to_path_buf(), version.to_string());
}

/// The text of a panic's payload: a `&str` or a `String`, as `panic!` makes them.
fn payload_text(payload: &(dyn std::any::Any + Send)) -> String {
  payload
    .downcast_ref::<&str>()
    .map(|s| s.to_string())
    .or_else(|| payload.downcast_ref::<String>().cloned())
    .unwrap_or_else(|| "(the panic carried no message)".into())
}

/// Write a report for every panic, then let the hook that was there before (which prints it) run as it did.
fn install_panic_hook(dir: PathBuf, app_data: PathBuf, version: String) {
  let previous = std::panic::take_hook();
  std::panic::set_hook(Box::new(move |info| {
    let thread = std::thread::current().name().unwrap_or("unnamed").to_string();
    let crash = Crash {
      kind: format!("A Rust panic in thread '{thread}'"),
      message: payload_text(info.payload()),
      location: info.location().map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column())),
      stack: std::backtrace::Backtrace::force_capture().to_string(),
    };
    if let Err(e) = write_report(&dir, &crash, &version, SystemTime::now(), &Redactor::for_app_data(&app_data)) {
      eprintln!("could not write a crash report: {e}");
    }
    previous(info);
  }));
}

/// Window errors written this launch; a window that keeps failing writes a few reports, never enough to push out the
/// report of a real crash.
static WINDOW_REPORTS: AtomicUsize = AtomicUsize::new(0);
const WINDOW_REPORTS_PER_LAUNCH: usize = 3;
/// The messages already written this launch, so one error repeated is one report.
static WINDOW_SEEN: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// The window's report of an error it did not handle: `kind` is "error", "rejection" or "render". Writes a report
/// unless this launch already wrote one for the same message, or wrote its share.
#[tauri::command]
pub fn record_window_crash(app: tauri::AppHandle, kind: String, message: String, stack: Option<String>) -> Result<Option<String>, String> {
  let kind = match kind.as_str() {
    "error" => "An unhandled error in the window",
    "rejection" => "An unhandled promise rejection in the window",
    "render" => "An error while drawing the window",
    _ => return Err("not a kind of crash this app records".into()),
  };
  {
    let mut seen = WINDOW_SEEN.lock().unwrap_or_else(|e| e.into_inner());
    if seen.contains(&message) || WINDOW_REPORTS.load(Ordering::Acquire) >= WINDOW_REPORTS_PER_LAUNCH {
      return Ok(None);
    }
    seen.push(message.clone());
    WINDOW_REPORTS.fetch_add(1, Ordering::AcqRel);
  }
  let app_data = crate::workspace::app_data_base(&app);
  let version = app.package_info().version.to_string();
  // The stack's first line repeats the message, so its quotes go too.
  let crash = Crash { kind: kind.into(), message: strip_quoted(&message), location: None, stack: strip_quoted(&stack.unwrap_or_default()) };
  write_report(&app_data.join(DIR), &crash, &version, SystemTime::now(), &Redactor::for_app_data(&app_data))
    .map(Some)
    .map_err(|e| format!("Could not write the crash report: {e}"))
}

#[derive(serde::Serialize, Clone, Debug, PartialEq)]
pub struct CrashReportFile {
  pub name: String,
  pub text: String,
}

fn reports_dir(app: &tauri::AppHandle) -> PathBuf {
  REPORTS.get().map(|(dir, _)| dir.clone()).unwrap_or_else(|| crate::workspace::app_data_base(app).join(DIR))
}

fn read_report(dir: &Path, name: &str) -> Option<CrashReportFile> {
  if !is_report_name(name) {
    return None;
  }
  std::fs::read_to_string(dir.join(name)).ok().map(|text| CrashReportFile { name: name.into(), text })
}

/// The report a previous launch left, to offer once: `None` when there is none, or it was offered already.
#[tauri::command]
pub fn crash_report_offer(app: tauri::AppHandle) -> Option<CrashReportFile> {
  let name = PENDING.lock().unwrap_or_else(|e| e.into_inner()).clone()?;
  read_report(&reports_dir(&app), &name)
}

/// The learner answered the offer, yes or no: it is not offered again. The report stays on disk either way.
#[tauri::command]
pub fn crash_report_answered(app: tauri::AppHandle) -> Result<(), String> {
  let Some(name) = PENDING.lock().unwrap_or_else(|e| e.into_inner()).take() else { return Ok(()) };
  mark_offered(&reports_dir(&app), &name).map_err(|e| e.to_string())
}

/// Every report on this computer, newest first.
#[tauri::command]
pub fn crash_reports_list(app: tauri::AppHandle) -> Vec<CrashReportFile> {
  let dir = reports_dir(&app);
  report_names(&dir).iter().rev().filter_map(|n| read_report(&dir, n)).collect()
}

/// Delete one report, or every one when `name` is absent.
#[tauri::command]
pub fn crash_reports_delete(app: tauri::AppHandle, name: Option<String>) -> Result<(), String> {
  let dir = reports_dir(&app);
  delete_reports(&dir, name.as_deref())
}

pub fn delete_reports(dir: &Path, name: Option<&str>) -> Result<(), String> {
  match name {
    Some(name) if !is_report_name(name) => Err("not a crash report".into()),
    Some(name) => crate::fsutil::remove_file_if_present(&dir.join(name)),
    None => {
      for n in report_names(dir) {
        std::fs::remove_file(dir.join(n)).map_err(|e| e.to_string())?;
      }
      Ok(())
    }
  }
}

/// Open the reports' folder in the platform's file manager, creating it if no report exists yet.
#[tauri::command]
pub fn reveal_crash_reports(app: tauri::AppHandle) -> Result<String, String> {
  crate::logs::reveal_folder(&reports_dir(&app))
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::time::Duration;

  fn at(secs: u64) -> SystemTime {
    UNIX_EPOCH + Duration::from_secs(secs)
  }

  fn crash(message: &str, stack: &str) -> Crash {
    Crash { kind: "A Rust panic in thread 'main'".into(), message: message.into(), location: Some("src/lib.rs:1:1".into()), stack: stack.into() }
  }

  #[test]
  fn the_time_is_written_in_utc() {
    assert_eq!(civil(0), (1970, 1, 1, 0, 0, 0));
    assert_eq!(civil(1_793_313_667), (2026, 10, 29, 22, 41, 7));
    assert_eq!(civil(951_782_400), (2000, 2, 29, 0, 0, 0), "a leap day");
  }

  #[test]
  fn a_report_never_carries_a_workspace_path_or_the_home_folder() {
    let home = PathBuf::from("/home/alice");
    let data = home.join(".local/share/com.crystalwarden.journeyman");
    let chosen = home.join("Documents/my-secret-project");
    let r = Redactor::new(&[data.join("workspaces"), chosen.clone()], Some(&home));
    let message = format!(
      "could not read {}/python/homework/answer_key.py: denied; then \"{}/notes.txt\" and C:\\Users\\alice ok",
      data.join("workspaces").display(),
      chosen.display(),
    );
    let stack = format!("at {}/python/main.py:3\n  at tauri://localhost/assets/index.js:1:200", data.join("workspaces").display());
    let text = render(&crash(&message, &stack), "0.9.0", at(1_793_313_667), &r);
    assert!(!text.contains("/home/alice"), "{text}");
    assert!(!text.contains("answer_key"), "a file name inside the workspace is the learner's: {text}");
    assert!(!text.contains("homework") && !text.contains("my-secret-project") && !text.contains("notes.txt"), "{text}");
    assert!(!text.contains("main.py"), "{text}");
    assert!(text.contains("could not read <your workspace>: denied"), "{text}");
    assert!(text.contains("index.js:1:200"), "the app's own frames stay");
    assert!(text.contains("Journeyman 0.9.0") && text.contains("2026-10-29 22:41:07 UTC"));
    assert!(text.contains(std::env::consts::OS) && text.contains("Backtrace:"));
    // The app's own folder stays readable, with the home folder as ~.
    let own = Redactor::new(&[data.join("workspaces")], Some(&home)).redact(&format!("{}/packs/python", data.display()));
    // (`home.join` writes `\` on Windows, so the separators are compared as `/`.)
    assert_eq!(own.replace('\\', "/"), "~/.local/share/com.crystalwarden.journeyman/packs/python");
  }

  #[test]
  fn a_window_error_never_carries_the_text_it_quoted() {
    // V8's JSON parse error quotes the start of the input, which may be a file the learner wrote.
    let message = r#"SyntaxError: Unexpected token 'p', "print('my secret answer')" is not valid JSON"#;
    let out = strip_quoted(message);
    assert!(!out.contains("secret"), "{out}");
    assert_eq!(out, format!("SyntaxError: Unexpected token 'p', {QUOTED_MARK} is not valid JSON"));
    assert_eq!(strip_quoted(r#"open "a" and "b"#), format!("open {QUOTED_MARK} and {QUOTED_MARK}"), "an unpaired quote leaves out the rest");
    assert_eq!(strip_quoted("nothing quoted"), "nothing quoted");
  }

  #[test]
  fn a_windows_path_is_redacted_in_either_spelling() {
    let r = Redactor::new(&[PathBuf::from(r"C:\Users\bo\AppData\Roaming\id\workspaces")], Some(Path::new(r"C:\Users\bo")));
    let out = r.redact(r"open C:\Users\bo\AppData\Roaming\id\workspaces\py\main.py and C:/Users/bo/AppData/Roaming/id/workspaces/py/x.py");
    assert_eq!(out, "open <your workspace> and <your workspace>");
  }

  #[test]
  fn a_long_message_is_cut_so_pasted_text_cannot_ride_along() {
    let code = "print('x')\n".repeat(1_000);
    let text = render(&crash(&code, ""), "1", at(0), &Redactor::new(&[], None));
    assert!(text.len() < code.len());
    assert!(text.contains("[cut here") && text.contains("(none was recorded)"));
  }

  #[test]
  fn at_most_five_reports_are_kept_the_newest() {
    let t = tempfile::TempDir::new().unwrap();
    let r = Redactor::new(&[], None);
    let mut written = Vec::new();
    for i in 0..8 {
      written.push(write_report(t.path(), &crash(&format!("panic {i}"), ""), "1", at(1_000 + i), &r).unwrap());
    }
    let kept = report_names(t.path());
    assert_eq!(kept.len(), KEEP);
    assert_eq!(kept, written[3..].to_vec(), "the oldest three went");
    // Two in the same millisecond do not overwrite each other.
    let a = write_report(t.path(), &crash("a", ""), "1", at(5_000), &r).unwrap();
    let b = write_report(t.path(), &crash("b", ""), "1", at(5_000), &r).unwrap();
    assert_ne!(a, b);
    assert_eq!(report_names(t.path()).len(), KEEP);
  }

  #[test]
  fn the_next_launch_offers_a_new_report_once_and_no_leaves_it_on_disk() {
    let t = tempfile::TempDir::new().unwrap();
    let r = Redactor::new(&[], None);
    assert_eq!(unoffered(t.path()), None, "nothing to offer with no report");
    let first = write_report(t.path(), &crash("one", ""), "1", at(10), &r).unwrap();
    assert_eq!(unoffered(t.path()).as_deref(), Some(first.as_str()));
    // Answered (either way): not offered again, and the report is still there.
    mark_offered(t.path(), &first).unwrap();
    assert_eq!(unoffered(t.path()), None);
    assert_eq!(report_names(t.path()), vec![first.clone()]);
    // A later crash is new again; the offer is its, the newest.
    let second = write_report(t.path(), &crash("two", ""), "1", at(20), &r).unwrap();
    assert_eq!(unoffered(t.path()).as_deref(), Some(second.as_str()));
    // Deleting reports by name refuses anything that is not one.
    assert!(delete_reports(t.path(), Some("../network.json")).is_err());
    delete_reports(t.path(), Some(&first)).unwrap();
    assert_eq!(report_names(t.path()), vec![second]);
    delete_reports(t.path(), None).unwrap();
    assert!(report_names(t.path()).is_empty());
  }

  #[test]
  fn report_names_name_reports_only() {
    assert!(is_report_name("crash-20261029-224107-123.txt"));
    assert!(is_report_name("crash-20261029-224107-123-1.txt"));
    assert!(!is_report_name("offered"));
    assert!(!is_report_name("crash-../../x.txt"));
    assert!(!is_report_name("crash-a/b.txt"));
  }
}
