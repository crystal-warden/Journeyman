//! Whether the learner has turned the local AI mentor on.
//!
//! A fresh install starts with the mentor off: nothing downloads and the model server is not started until the
//! reader turns it on in Settings or the mentor panel. The choice is saved in the app data folder as
//! `mentor-enabled.json`. An install made before the app saved this choice has no such file but may already hold the
//! model, which means its owner was using the mentor, so that install keeps it on (`initial`).

use super::settings::ENABLED;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Saved {
  pub enabled: bool,
}

/// What applies at start: the saved choice, else on for an install that already holds the model (it was in use
/// before the choice was saved), else off (a fresh install).
pub fn initial(saved: Option<bool>, model_on_disk: bool) -> bool {
  saved.unwrap_or(model_on_disk)
}

/// Read the choice at start. `model_on_disk` is whether a mentor model is already installed.
pub fn init(dir: std::path::PathBuf, model_on_disk: bool) {
  ENABLED.init_with(dir, |saved| Some(Saved { enabled: initial(saved.map(|s| s.enabled), model_on_disk) }));
}

/// Whether the mentor is on. False before `init`, and after Delete My Data, so nothing starts that nobody asked for.
pub fn is_enabled() -> bool {
  ENABLED.current().is_some_and(|s| s.enabled)
}

/// Save a choice and put it in force.
pub fn set(enabled: bool) -> Result<(), String> {
  ENABLED.set(Saved { enabled })
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn a_fresh_install_starts_with_the_mentor_off() {
    assert!(!initial(None, false));
  }

  #[test]
  fn an_install_that_already_holds_the_model_keeps_its_mentor() {
    assert!(initial(None, true));
  }

  #[test]
  fn a_saved_choice_wins_over_what_is_on_disk() {
    assert!(!initial(Some(false), true));
    assert!(initial(Some(true), false));
  }

  #[test]
  fn the_choice_survives_a_restart_and_delete_my_data_clears_it() {
    let t = tempfile::TempDir::new().unwrap();
    let load = |dir: &std::path::Path| ENABLED.load(dir).map(|s| s.enabled);
    assert_eq!(load(t.path()), None);
    ENABLED.save(t.path(), &Saved { enabled: true }).unwrap();
    assert_eq!(load(t.path()), Some(true));
    ENABLED.save(t.path(), &Saved { enabled: false }).unwrap();
    assert_eq!(load(t.path()), Some(false));
    ENABLED.remove(t.path()).unwrap();
    assert_eq!(load(t.path()), None);
    ENABLED.remove(t.path()).unwrap();
  }

  #[test]
  fn nothing_is_enabled_before_init() {
    // Other tests never call init, so the state here is the unset one.
    assert!(!is_enabled());
  }
}
