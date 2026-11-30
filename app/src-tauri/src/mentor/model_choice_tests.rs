//! Tests for the vetted mentor model choice: the catalogue's facts, the models each tier is offered, the recommended
//! default, the learner's saved choice, and the chat template the OLMo model is served with.

use super::capabilities::{self, Device};
use super::model::*;
use super::model_choice::ModelChoice;
use super::settings::MODEL_CHOICE;

fn device(ram: f64, vram: f64, cores: u32, unified: bool) -> Device {
  Device { ram_gb: ram, ram_source: "host".into(), vram_gb: vram, vram_source: "none".into(), cpu_cores: cores, cpu_threads: cores * 2, unified }
}

const QWEN: &str = "Qwen3-4B-Instruct-2507-Q4_K_M.gguf";
const OLMO: &str = "Olmo-3-7B-Instruct-Q4_K_M.gguf";
const GEMMA: &str = "gemma-4-31B_q4_0-it.gguf";

fn by_file(file: &str) -> &'static MentorModel {
  MENTOR_MODELS.iter().find(|m| m.file == file).unwrap_or_else(|| panic!("{file} is not in the catalogue"))
}

fn files(models: &[&MentorModel]) -> Vec<&'static str> {
  models.iter().map(|m| m.file).collect()
}

/// A catalogue model's facts, as the picker states them: every entry says who made it, under what licence, what is
/// known of its training data and where the maker documents it, and pins its download.
#[test]
fn every_model_states_its_maker_licence_training_data_and_pinned_download() {
  let mut ids = std::collections::HashSet::new();
  for m in MENTOR_MODELS {
    assert!(ids.insert(m.id), "{}: ids are unique", m.id);
    assert!(!m.name.is_empty() && !m.maker.is_empty() && !m.license.is_empty(), "{}: name, maker and licence", m.id);
    assert!(m.training_data.len() > 40 && m.training_data.ends_with('.'), "{}: a sentence about the training data", m.id);
    assert!(m.docs_url.starts_with("https://huggingface.co/"), "{}: the maker's documentation", m.id);
    assert!(m.url.starts_with("https://huggingface.co/") && m.url.ends_with(m.file), "{}: downloads the file it names", m.id);
    assert_eq!(m.sha256.len(), 64, "{}: digest pinned", m.id);
    assert!(m.sha256.chars().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()), "{}: lower-case hex", m.id);
    assert!(m.approx_bytes >= 1_000_000_000, "{}: size", m.id);
  }
}

/// Only models that passed the mentor evaluation are offered: Ministral 3 3B and SmolLM3 3B wrote out solutions or
/// invented the learner's code, and are not in the catalogue.
#[test]
fn only_models_that_passed_the_evaluation_are_in_the_catalogue() {
  let mut names: Vec<&str> = MENTOR_MODELS.iter().map(|m| m.name).collect();
  names.sort();
  assert_eq!(names, ["Gemma 4 31B", "OLMo 3 7B Instruct", "Qwen3-4B-Instruct-2507"]);
  for m in MENTOR_MODELS {
    let all = format!("{} {} {}", m.id, m.file, m.url).to_lowercase();
    assert!(!all.contains("ministral") && !all.contains("smollm"), "{}: failed the evaluation", m.id);
  }
}

#[test]
fn the_olmo_download_is_the_file_the_evaluation_ran() {
  let olmo = by_file(OLMO);
  assert_eq!(olmo.url, "https://huggingface.co/lmstudio-community/Olmo-3-7B-Instruct-GGUF/resolve/893e8b40befaf8a27cadd1349c0a9cbbe529cffd/Olmo-3-7B-Instruct-Q4_K_M.gguf");
  assert_eq!(olmo.sha256, "a87e10578f328b087f888ac7bd1018555e26028a1130980f20312b4de3a10d70");
  assert_eq!(olmo.approx_bytes, 4_471_601_152);
  assert_eq!(olmo.license, "Apache-2.0");
  assert!(olmo.alternative && olmo.training_data.starts_with("Fully published"));
  assert!(olmo.docs_url.contains("allenai/dolma3"), "OLMo's own datasets: {}", olmo.docs_url);
}

/// Each tier's offered list, largest first, and its one recommended default.
#[test]
fn each_tier_is_offered_the_models_it_has_the_budget_for_and_one_recommended_default() {
  let cases = [
    // (name, device, offered, recommended)
    ("floor: 8 GB, 4 cores", device(8.0, 0.0, 4, false), vec![], None),
    ("mid: 16 GB, 8 cores, no card", device(16.0, 0.0, 8, false), vec![QWEN], Some(QWEN)),
    ("full: 8 GB card", device(32.0, 8.0, 8, false), vec![OLMO, QWEN], Some(QWEN)),
    ("full: 12 GB card", device(32.0, 12.0, 8, false), vec![OLMO, QWEN], Some(QWEN)),
    ("full: 24 GB card", device(64.0, 24.0, 16, false), vec![GEMMA, OLMO, QWEN], Some(GEMMA)),
    // Shared memory is read too slowly for the 31B (model.rs min_discrete_vram_gb), so a big Mac or a GB10 is not offered it.
    ("full: unified memory, 64 GB", device(64.0, 48.0, 12, true), vec![OLMO, QWEN], Some(QWEN)),
  ];
  for (name, d, offered, recommended) in cases {
    let got = offered_for(&d, None);
    assert_eq!(files(&got), offered, "{name}: offered");
    let rec = estimated_model_for(&d).map(|m| m.file);
    assert_eq!(rec, recommended, "{name}: recommended");
    if let Some(r) = rec {
      assert!(!by_file(r).alternative, "{name}: the default is never an alternative");
      assert!(offered.contains(&r), "{name}: the default is among the offered");
    }
    // The picker's view agrees with the catalogue, and with nothing chosen it selects the default.
    let c = choices_for(&d, None, None, |_| false);
    assert_eq!(c.offered, offered, "{name}");
    assert_eq!(c.recommended.as_deref(), recommended, "{name}");
    assert_eq!(c.selected.as_deref(), recommended, "{name}: the recommended model is pre-selected");
  }
}

#[test]
fn the_budget_functions_agree_with_the_tiers() {
  assert!(offered_models_for(0.0, 0.0).is_empty(), "the floor tier runs no local model");
  assert_eq!(files(&offered_models_for(3.0, 0.0)), [QWEN], "a CPU-only mid tier gets the floor model, as mentor_model_for does");
  assert_eq!(files(&offered_models_for(8.0, 8.0)), [OLMO, QWEN]);
  assert_eq!(files(&offered_models_for(32.0, 24.0)), [GEMMA, OLMO, QWEN]);
  assert_eq!(files(&offered_models_for(32.0, 0.0)), [OLMO, QWEN], "shared memory is not offered the 31B");
  // An alternative is never the default, however large the budget.
  assert_eq!(mentor_model_for(8.0, 8.0).file, QWEN);
  assert_eq!(mentor_model_for(14.0, 12.0).file, QWEN);
  assert_eq!(mentor_model_for(32.0, 24.0).file, GEMMA);
  for budget in [0.0, 3.0, 4.0, 8.0, 14.0, 32.0, 1000.0] {
    for vram in [0.0, 8.0, 24.0] {
      let rec = mentor_model_for(budget, vram);
      assert!(!rec.alternative);
      if budget > 0.0 {
        assert!(offered_models_for(budget, vram).iter().any(|m| m.file == rec.file), "{budget}/{vram}");
      }
    }
  }
}

#[test]
fn an_alternative_is_offered_but_never_recommended_or_served_on_its_own() {
  let olmo = by_file(OLMO);
  let full = device(32.0, 12.0, 8, false);
  assert!(!recommended_for(olmo, &full));
  assert!(recommended_for(by_file(QWEN), &full));
  assert!(fits_in_memory(olmo, &device(16.0, 0.0, 8, false)), "4.5 GB of file fits in 16 GB");
}

/// The learner's pick wins where it is offered, and only there.
#[test]
fn a_chosen_offered_model_is_resolved_and_one_not_offered_here_is_ignored() {
  let olmo = by_file(OLMO);
  let gemma = by_file(GEMMA);
  let qwen = by_file(QWEN);
  let card12 = device(32.0, 12.0, 8, false);
  let mid = device(16.0, 0.0, 8, false);
  let card24 = device(64.0, 24.0, 16, false);
  assert_eq!(resolve_model_with(&card12, None, None).file, QWEN, "the default");
  assert_eq!(resolve_model_with(&card12, None, Some(olmo)).file, OLMO, "an offered alternative");
  assert_eq!(resolve_model_with(&card24, None, Some(qwen)).file, QWEN, "a smaller offered model than the default");
  assert_eq!(resolve_model_with(&mid, None, Some(olmo)).file, QWEN, "OLMo is not offered on a CPU-only computer");
  assert_eq!(resolve_model_with(&card12, None, Some(gemma)).file, QWEN, "the 31B is not offered on a 12 GB card");
  assert_eq!(resolve_model_with(&device(8.0, 0.0, 4, false), None, Some(olmo)).file, QWEN, "the floor tier offers nothing");
  // A model chosen after a test of this computer stands when no offered model was chosen, and the picker names it.
  assert_eq!(resolve_model_with(&mid, Some(olmo), None).file, OLMO);
  let c = choices_for(&mid, Some(olmo), None, |f| f == OLMO);
  assert_eq!(c.selected.as_deref(), Some(OLMO));
  assert!(c.offered.contains(&OLMO.to_string()) && c.downloaded == [OLMO]);
  // The floor tier shows no picker at all.
  let floor = choices_for(&device(8.0, 0.0, 4, false), None, Some(olmo), |_| true);
  assert!(floor.offered.is_empty() && floor.selected.is_none() && floor.recommended.is_none());
  assert_eq!(floor.tier, "floor");
}

#[test]
fn the_choice_is_saved_read_back_and_undone() {
  let dir = crate::test_support::unique_dir("model_choice");
  assert_eq!(MODEL_CHOICE.load(&dir), None);
  MODEL_CHOICE.save(&dir, &ModelChoice { model_file: OLMO.into(), chosen_at: 7 }).unwrap();
  let read = MODEL_CHOICE.load(&dir).expect("reads back");
  assert_eq!(read.model().map(|m| m.file), Some(OLMO));
  assert_eq!(read.chosen_at, 7);
  MODEL_CHOICE.remove(&dir).unwrap();
  MODEL_CHOICE.remove(&dir).unwrap(); // undoing twice is still undone
  assert_eq!(MODEL_CHOICE.load(&dir), None);
  // A file naming no catalogue model, or not JSON, is no choice.
  MODEL_CHOICE.save(&dir, &ModelChoice { model_file: "Ministral-3-3B-Instruct-2512-Q4_K_M.gguf".into(), chosen_at: 1 }).unwrap();
  assert_eq!(MODEL_CHOICE.load(&dir), None, "a model that failed the evaluation cannot be chosen");
  std::fs::write(dir.join(MODEL_CHOICE.file()), "not json").unwrap();
  assert_eq!(MODEL_CHOICE.load(&dir), None);
  let _ = std::fs::remove_dir_all(&dir);
}

/// The OLMo model is served with Ai2's own template, made undefined-safe, because the one embedded in the GGUF fails
/// to load; no other model is given a template of its own.
#[test]
fn only_olmo_is_served_with_a_chat_template_of_its_own() {
  let dir = crate::test_support::unique_dir("chat_template");
  let olmo_path = dir.join(OLMO);
  let template = by_file(OLMO).chat_template.as_ref().expect("OLMo carries its template");
  assert!(template.text.contains("tools is not defined or tools is none"), "the first test is undefined-safe");
  assert!(template.text.contains("tools is defined and tools is not none"), "the second test is undefined-safe");
  assert!(!template.text.contains("{%- if tools is none -%}") && !template.text.contains("{%- if tools is not none -%}"), "no bare test is left");
  assert!(template.text.contains("<|im_start|>assistant") && template.text.contains("<functions>"), "Ai2's template, not a stub");

  let written = ensure_chat_template(&olmo_path).expect("the template is written beside the model");
  assert_eq!(written, dir.join(template.template_name));
  assert_eq!(std::fs::read_to_string(&written).unwrap(), template.text);
  assert!(!template.template_name.ends_with(".gguf"), "never taken for a model file");
  // Written again only when it differs.
  std::fs::write(&written, "stale").unwrap();
  assert_eq!(ensure_chat_template(&olmo_path), Some(written.clone()));
  assert_eq!(std::fs::read_to_string(&written).unwrap(), template.text, "a stale copy is replaced");

  let args = chat_template_args(&olmo_path);
  assert_eq!(args, ["--chat-template-file".to_string(), written.to_string_lossy().into_owned()]);
  assert_eq!(memory_args(&olmo_path), ["--parallel", "1", "--cache-ram", "0", "--sleep-idle-seconds", "300"]);

  for other in [QWEN, GEMMA, "model.gguf"] {
    assert!(chat_template_args(&dir.join(other)).is_empty(), "{other}: serves with its embedded template");
    assert_eq!(memory_args(&dir.join(other)), ["--parallel", "1", "--cache-ram", "512", "--sleep-idle-seconds", "300"], "{other}");
    assert_eq!(ensure_chat_template(&dir.join(other)), None, "{other}");
  }
  let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn the_test_server_is_given_the_template_too() {
  let dir = crate::test_support::unique_dir("chat_template_trial");
  let olmo_path = dir.join(OLMO);
  ensure_chat_template(&olmo_path).unwrap();
  let args = super::trial::server_args(&olmo_path, 40123, 4, true).join(" ");
  assert!(args.contains("--chat-template-file") && args.contains("olmo-3-7b-instruct.chat-template.jinja"), "{args}");
  assert!(!super::trial::server_args(&dir.join(QWEN), 40123, 4, true).join(" ").contains("--chat-template-file"));
  let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn a_tier_estimate_still_holds_with_the_new_catalogue() {
  // The tier names the picker reports are the capability tiers'.
  assert_eq!(capabilities::device_tier(&capabilities::budget_params(&device(32.0, 8.0, 8, false))), "full");
  assert_eq!(choices_for(&device(32.0, 8.0, 8, false), None, None, |_| false).tier, "full");
  assert_eq!(choices_for(&device(16.0, 0.0, 8, false), None, None, |_| false).tier, "mid");
}

#[test]
fn the_documentation_link_opens_a_catalogue_models_page_and_nothing_else() {
  for m in MENTOR_MODELS {
    assert_eq!(docs_url_for(m.file), Ok(m.docs_url));
  }
  assert!(docs_url_for("https://example.com/").is_err(), "an address is not a model");
  assert!(docs_url_for("Ministral-3-3B-Instruct-2512-Q4_K_M.gguf").is_err());
}
