//! Tests for `user_override.rs`: the learner's choice is honoured by the tier resolution, and undone.

use super::capabilities::{self, Device};
use super::model::{self, MENTOR_MODELS};
use super::settings::USER_OVERRIDE;
use super::user_override::*;

fn device(ram: f64, vram: f64, cores: u32) -> Device {
  Device { ram_gb: ram, ram_source: "host".into(), vram_gb: vram, vram_source: "none".into(), cpu_cores: cores, cpu_threads: cores * 2, unified: false }
}

const QWEN: &str = "Qwen3-4B-Instruct-2507-Q4_K_M.gguf";
const GEMMA: &str = "gemma-4-31B_q4_0-it.gguf";

#[test]
fn a_saved_choice_is_honoured_by_the_tier_and_undone() {
  let dir = crate::test_support::unique_dir("user_override");
  // A 4 core, 12 GB laptop is the floor tier by the estimate.
  let laptop = device(12.0, 0.0, 4);
  assert_eq!(USER_OVERRIDE.load(&dir), None, "no choice until the learner makes one");
  let before = capabilities::resolve_with(laptop.clone(), "adult", "individual", USER_OVERRIDE.load(&dir).and_then(|o| o.model())).unwrap();
  assert_eq!(before.tier, "floor");
  assert!(before.locked.contains(&"chat_mentor_basic".to_string()));

  USER_OVERRIDE.save(&dir, &UserOverride { model_file: QWEN.into(), tokens_per_second: 4.2, chosen_at: 1 }).unwrap();
  let chosen = USER_OVERRIDE.load(&dir).expect("the choice reads back");
  assert_eq!(chosen.tokens_per_second, 4.2);
  let after = capabilities::resolve_with(laptop.clone(), "adult", "individual", chosen.model()).unwrap();
  assert_eq!(after.tier, "mid", "the choice raises the tier to the chosen model's");
  assert_eq!(after.estimated_tier, "floor", "the estimate is still reported");
  assert_eq!(after.user_override.as_deref(), Some(QWEN));
  assert!(after.enabled.contains(&"chat_mentor_basic".to_string()));
  assert!(after.locked.contains(&"chat_mentor_full".to_string()), "a 4B choice unlocks only what a 4B model serves");
  let json = serde_json::to_value(&after).unwrap();
  assert_eq!(json["override"], QWEN);

  USER_OVERRIDE.remove(&dir).unwrap();
  USER_OVERRIDE.remove(&dir).unwrap(); // undoing twice is still undone
  let undone = capabilities::resolve_with(laptop, "adult", "individual", USER_OVERRIDE.load(&dir).and_then(|o| o.model())).unwrap();
  assert_eq!(undone.tier, "floor", "undone, the estimate decides again");
  assert_eq!(undone.user_override, None);
  let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn a_larger_model_raises_the_budget_to_its_size_and_a_smaller_one_lowers_nothing() {
  let gemma = MENTOR_MODELS.iter().find(|m| m.file == GEMMA).unwrap();
  let qwen = MENTOR_MODELS.iter().find(|m| m.file == QWEN).unwrap();
  let mid = capabilities::budget_params(&device(32.0, 0.0, 16));
  assert_eq!(capabilities::device_tier(&apply(mid.clone(), Some(gemma))), "full");
  assert_eq!(apply(mid.clone(), None), mid);
  let full = capabilities::budget_params(&device(64.0, 24.0, 16));
  assert_eq!(apply(full.clone(), Some(qwen)), full, "a smaller choice never lowers the estimate's budget");
}

#[test]
fn a_file_naming_no_catalogue_model_is_no_choice() {
  let dir = crate::test_support::unique_dir("user_override_unknown");
  USER_OVERRIDE.save(&dir, &UserOverride { model_file: "something-else.gguf".into(), tokens_per_second: 9.0, chosen_at: 1 }).unwrap();
  assert_eq!(USER_OVERRIDE.load(&dir), None);
  std::fs::write(dir.join(USER_OVERRIDE.file()), "not json").unwrap();
  assert_eq!(USER_OVERRIDE.load(&dir), None);
  let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn the_estimate_recommends_a_model_only_where_it_would_give_one_as_large() {
  let gemma = MENTOR_MODELS.iter().find(|m| m.file == GEMMA).unwrap();
  let qwen = MENTOR_MODELS.iter().find(|m| m.file == QWEN).unwrap();
  let floor = device(8.0, 0.0, 4);
  let mid = device(16.0, 0.0, 8);
  let full = device(64.0, 24.0, 16);
  assert!(!model::recommended_for(qwen, &floor) && !model::recommended_for(gemma, &floor));
  assert!(model::recommended_for(qwen, &mid) && !model::recommended_for(gemma, &mid));
  assert!(model::recommended_for(qwen, &full) && model::recommended_for(gemma, &full));
  assert_eq!(model::estimated_model_for(&floor).map(|m| m.file), None);
  // The hard bound: a model that does not fit in memory is not tested at all.
  assert!(model::fits_in_memory(qwen, &floor), "2.5 GB fits in 8 GB");
  assert!(!model::fits_in_memory(gemma, &mid), "17.7 GB does not fit in 16 GB");
  assert!(model::fits_in_memory(gemma, &device(32.0, 0.0, 8)));
  assert!(model::fits_in_memory(gemma, &device(8.0, 24.0, 8)), "a 24 GB card holds it");
}
