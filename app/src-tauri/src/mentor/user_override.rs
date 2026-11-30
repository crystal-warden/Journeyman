//! The learner's own choice of mentor model, made after a test (trial.rs) and honoured over the device estimate.
//!
//! The estimate (capabilities.rs) is conservative on purpose, so a person whose computer it underrates can test a
//! model and choose it with "Use this model as my mentor". That click, and nothing else, writes this record; Settings
//! shows it and undoes it. It lives in the app data folder as `mentor-override.json`, holds the model's catalogue file
//! name and the speed the test measured, and is copied to the first-run record as `override`.
//!
//! Honouring it means: the mentor serves the chosen model (`model::resolved_mentor_model`), and the device's
//! interactive budget is raised to that model's size, so the tier and the capabilities that need a model of that size
//! follow (`capabilities::effective_budget`). Nothing else about the estimate changes, and the record names both.

use super::capabilities::Budget;
use super::model::{MentorModel, MENTOR_MODELS};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct UserOverride {
  /// The catalogue model's file name (model.rs MENTOR_MODELS), never a path.
  pub model_file: String,
  /// What the test measured when the person chose it.
  pub tokens_per_second: f64,
  /// Seconds since the Unix epoch.
  pub chosen_at: u64,
}

impl UserOverride {
  pub fn model(&self) -> Option<&'static MentorModel> {
    MENTOR_MODELS.iter().find(|m| m.file == self.model_file)
  }
}

/// The budget with the chosen model honoured: the interactive budget is at least that model's size, and the batch
/// budget at least the interactive one. Without a choice the budget is the estimate's.
pub fn apply(budget: Budget, chosen: Option<&MentorModel>) -> Budget {
  let Some(model) = chosen else { return budget };
  let interactive = budget.interactive.max(model.params_b);
  Budget { realtime: budget.realtime, interactive, batch: budget.batch.max(interactive) }
}

/// The model the learner chose after a test, if there is a choice in force. The saving, the undoing and Delete My
/// Data's removal are the shared setting's (`settings::USER_OVERRIDE`); undoing makes the estimate decide again.
pub fn current_model() -> Option<&'static MentorModel> {
  super::settings::USER_OVERRIDE.current().and_then(|o| o.model())
}
