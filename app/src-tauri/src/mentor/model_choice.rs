//! The learner's choice among the mentor models that passed the mentor evaluation (model.rs `offered_models_for`).
//!
//! A person with concerns about what a model was trained on can pick another offered model; the choice is only ever
//! one of the catalogue's models offered on this device, never a free-form setting. It is saved in the app data
//! folder as `mentor-model-choice.json` (the catalogue file name and when it was made) and honoured by
//! `model::resolved_mentor_model` for as long as that model is still offered here. It is not the choice made after a
//! test of this computer (user_override.rs), which can raise what a device runs: this one never does, and when the
//! learner makes either choice the later one wins.

use super::model::{MentorModel, MENTOR_MODELS};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ModelChoice {
  /// The catalogue model's file name (model.rs MENTOR_MODELS), never a path.
  pub model_file: String,
  /// Seconds since the Unix epoch.
  pub chosen_at: u64,
}

impl ModelChoice {
  pub fn model(&self) -> Option<&'static MentorModel> {
    MENTOR_MODELS.iter().find(|m| m.file == self.model_file)
  }
}

/// The model the learner chose, if there is a choice in force. The saving, the undoing and Delete My Data's removal
/// are the shared setting's (`settings::MODEL_CHOICE`); undoing makes the recommended model decide again.
pub fn current_model() -> Option<&'static MentorModel> {
  super::settings::MODEL_CHOICE.current().and_then(|c| c.model())
}
