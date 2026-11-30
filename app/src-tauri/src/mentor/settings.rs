//! The learner's persisted mentor settings, in one implementation.
//!
//! A setting is one JSON file in the app data folder plus a copy held in memory. It is read at start, saved when the
//! learner changes it, and forgotten when Delete My Data removes the file. Each setting is declared once, in the
//! `persisted_settings!` list below, and `ALL` is built from that same list. Delete My Data removes everything in
//! `ALL` (`erase_all`), so a setting that is declared here cannot be left behind.

use super::enabled::Saved;
use super::model_choice::ModelChoice;
use super::user_override::UserOverride;
use serde::{de::DeserializeOwned, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

struct State<T> {
  dir: PathBuf,
  current: Option<T>,
}

/// One persisted setting. `valid` rejects a record that parses but does not hold a usable value, which then reads as
/// no setting at all.
pub struct PersistedSetting<T> {
  file: &'static str,
  valid: fn(&T) -> bool,
  state: Mutex<Option<State<T>>>,
}

fn not_known_yet() -> String {
  "The app data folder is not known yet.".to_string()
}

impl<T: Serialize + DeserializeOwned + Clone> PersistedSetting<T> {
  pub const fn new(file: &'static str, valid: fn(&T) -> bool) -> Self {
    PersistedSetting { file, valid, state: Mutex::new(None) }
  }

  /// The name of the file, inside the app data folder.
  pub fn file(&self) -> &'static str {
    self.file
  }

  /// The value saved in `dir`, if there is one and it is valid.
  pub fn load(&self, dir: &Path) -> Option<T> {
    let v: T = serde_json::from_str(&std::fs::read_to_string(dir.join(self.file)).ok()?).ok()?;
    (self.valid)(&v).then_some(v)
  }

  pub fn save(&self, dir: &Path, value: &T) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let json = serde_json::to_string_pretty(value).map_err(|e| e.to_string())?;
    std::fs::write(dir.join(self.file), json).map_err(|e| e.to_string())
  }

  /// Remove the file (a missing file is already removed).
  pub fn remove(&self, dir: &Path) -> Result<(), String> {
    crate::fsutil::remove_file_if_present(&dir.join(self.file))
  }

  fn lock(&self) -> std::sync::MutexGuard<'_, Option<State<T>>> {
    self.state.lock().unwrap_or_else(|e| e.into_inner())
  }

  /// Read the saved value at start from `dir`.
  pub fn init(&self, dir: PathBuf) {
    let current = self.load(&dir);
    *self.lock() = Some(State { dir, current });
  }

  /// Read the saved value at start and let `initial` decide what applies, given what was saved.
  pub fn init_with(&self, dir: PathBuf, initial: impl FnOnce(Option<T>) -> Option<T>) {
    let current = initial(self.load(&dir));
    *self.lock() = Some(State { dir, current });
  }

  /// The value in force, if any (None before `init`, and in tests).
  pub fn current(&self) -> Option<T> {
    self.lock().as_ref().and_then(|s| s.current.clone())
  }

  /// Save a value and put it in force.
  pub fn set(&self, value: T) -> Result<(), String> {
    let mut guard = self.lock();
    let state = guard.as_mut().ok_or_else(not_known_yet)?;
    self.save(&state.dir, &value)?;
    state.current = Some(value);
    Ok(())
  }

  /// Remove the value: the file goes and so does the copy in memory.
  pub fn clear(&self) -> Result<(), String> {
    let mut guard = self.lock();
    let state = guard.as_mut().ok_or_else(not_known_yet)?;
    self.remove(&state.dir)?;
    state.current = None;
    Ok(())
  }

  /// Delete My Data removed the file: the copy in memory goes too. Only the state read from `dir` is forgotten.
  pub fn forget(&self, dir: &Path) {
    if let Some(state) = self.lock().as_mut().filter(|s| s.dir == dir) {
      state.current = None;
    }
  }
}

/// What Delete My Data needs of a setting, whatever its type.
pub trait Setting: Sync {
  fn file(&self) -> &'static str;
  fn erase(&self, dir: &Path) -> Result<(), String>;
}

impl<T: Serialize + DeserializeOwned + Clone + Send> Setting for PersistedSetting<T> {
  fn file(&self) -> &'static str {
    self.file
  }

  fn erase(&self, dir: &Path) -> Result<(), String> {
    self.remove(dir)?;
    self.forget(dir);
    Ok(())
  }
}

/// Remove each of `settings` from `dir` and forget it in memory.
pub fn erase(settings: &[&dyn Setting], dir: &Path) -> Result<(), String> {
  settings.iter().try_for_each(|s| s.erase(dir))
}

/// Declare settings, and `ALL`, the list of everything declared. A setting is declared in one place and is in `ALL`
/// from that line, so there is no second list to keep in step.
macro_rules! persisted_settings {
  ($( $(#[$meta:meta])* $vis:vis $name:ident: $t:ty = ($file:expr, $valid:expr); )*) => {
    $( $(#[$meta])* $vis static $name: PersistedSetting<$t> = PersistedSetting::new($file, $valid); )*
    /// Every setting declared above.
    pub static ALL: &[&dyn Setting] = &[ $( &$name ),* ];
  };
}

persisted_settings! {
  /// A model the learner picked from the offered ones (model_choice.rs).
  pub MODEL_CHOICE: ModelChoice = ("mentor-model-choice.json", |c| c.model().is_some());
  /// The model the learner chose after a test of this computer (user_override.rs).
  pub USER_OVERRIDE: UserOverride = ("mentor-override.json", |o| o.model().is_some());
  /// Whether the learner turned the mentor on (enabled.rs).
  pub ENABLED: Saved = ("mentor-enabled.json", |_| true);
}

/// Delete My Data: remove every mentor setting from `dir` and forget it in memory.
pub fn erase_all(dir: &Path) -> Result<(), String> {
  erase(ALL, dir)
}

#[cfg(test)]
mod tests {
  use super::*;
  use serde::Deserialize;

  #[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
  struct Preference {
    colour: String,
  }

  // A setting declared the way a new one would be, with its own `ALL`.
  mod added {
    use super::*;
    persisted_settings! {
      pub FIRST: Preference = ("first.json", |p| !p.colour.is_empty());
      pub SECOND: Preference = ("second.json", |_| true);
    }
  }

  #[test]
  fn the_real_settings_are_declared_in_all_and_name_distinct_files() {
    let files: Vec<&str> = ALL.iter().map(|s| s.file()).collect();
    assert_eq!(files, ["mentor-model-choice.json", "mentor-override.json", "mentor-enabled.json"]);
  }

  #[test]
  fn a_newly_declared_setting_is_cleared_by_delete_my_data() {
    let t = tempfile::TempDir::new().unwrap();
    let dir = t.path();
    added::FIRST.init(dir.to_path_buf());
    added::SECOND.init(dir.to_path_buf());
    added::FIRST.set(Preference { colour: "blue".into() }).unwrap();
    added::SECOND.set(Preference { colour: "red".into() }).unwrap();
    let other = dir.join("kept.json");
    std::fs::write(&other, "{}").unwrap();
    assert!(dir.join("first.json").exists() && dir.join("second.json").exists());

    erase(added::ALL, dir).unwrap();

    assert!(!dir.join("first.json").exists() && !dir.join("second.json").exists(), "both files are gone");
    assert_eq!(added::FIRST.current(), None, "the copy in memory is forgotten too");
    assert_eq!(added::SECOND.current(), None);
    assert!(other.exists(), "a file that is not a setting stays");
    erase(added::ALL, dir).unwrap();
  }

  #[test]
  fn only_the_state_read_from_that_folder_is_forgotten() {
    let a = tempfile::TempDir::new().unwrap();
    let b = tempfile::TempDir::new().unwrap();
    let s: PersistedSetting<Preference> = PersistedSetting::new("p.json", |_| true);
    s.init(a.path().to_path_buf());
    s.set(Preference { colour: "blue".into() }).unwrap();
    s.forget(b.path());
    assert!(s.current().is_some());
    s.forget(a.path());
    assert_eq!(s.current(), None);
  }

  #[test]
  fn a_value_reads_back_survives_a_bad_file_and_is_refused_before_init() {
    let t = tempfile::TempDir::new().unwrap();
    let s: PersistedSetting<Preference> = PersistedSetting::new("p.json", |p| p.colour != "bad");
    assert_eq!(s.set(Preference { colour: "x".into() }), Err(not_known_yet()), "nothing is saved before init");
    assert_eq!(s.load(t.path()), None);
    s.save(t.path(), &Preference { colour: "blue".into() }).unwrap();
    assert_eq!(s.load(t.path()), Some(Preference { colour: "blue".into() }));
    s.save(t.path(), &Preference { colour: "bad".into() }).unwrap();
    assert_eq!(s.load(t.path()), None, "a record that fails the check is no setting");
    std::fs::write(t.path().join("p.json"), "not json").unwrap();
    assert_eq!(s.load(t.path()), None);
    s.remove(t.path()).unwrap();
    s.remove(t.path()).unwrap();
    s.init(t.path().to_path_buf());
    s.set(Preference { colour: "red".into() }).unwrap();
    s.clear().unwrap();
    assert_eq!(s.current(), None);
    assert!(!t.path().join("p.json").exists());
  }
}
