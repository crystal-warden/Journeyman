//! Tests for `first_run.rs`.

use super::capabilities::Device;
use super::first_run::*;

fn device(ram: f64, vram: f64, cores: u32) -> Device {
  Device { ram_gb: ram, ram_source: "host".into(), vram_gb: vram, vram_source: "none".into(), cpu_cores: cores, cpu_threads: cores * 2, unified: false }
}

#[test]
fn the_record_holds_the_profile_and_no_path() {
  let r = build("0.1.0", device(16.0, 0.0, 8), "Qwen3-4B-Instruct-2507-Q4_K_M.gguf", false);
  let json = serde_json::to_value(&r).unwrap();
  for key in [
    "schema", "app_version", "build_flavor", "os", "arch", "device", "budget_params", "tier", "local_model_allowed",
    "local_model_reason", "model_file", "model_present", "sidecar", "pack_mentor", "first_answer_tokens_per_second", "override",
  ] {
    assert!(json.get(key).is_some(), "the record must have {key}");
  }
  assert_eq!(json["device"]["ram_source"], "host");
  assert_eq!(json["device"]["cpu_cores"], 8);
  assert_eq!(json["device"]["cpu_threads"], 16, "the record keeps the logical count beside the physical one");
  assert_eq!(json["device"]["vram_source"], "none");
  assert_eq!(json["tier"], "mid");
  assert_eq!(json["local_model_allowed"], true);
  assert_eq!(json["sidecar"]["started"], false);
  assert!(json["pack_mentor"].is_null() && json["first_answer_tokens_per_second"].is_null());
  let text = json.to_string();
  assert!(!text.contains('/') && !text.contains('\\'), "no path in the record: {text}");
}

#[test]
fn a_floor_device_says_why_it_has_no_local_model() {
  let r = build("0.1.0", device(8.0, 0.0, 4), "m.gguf", false);
  assert!(!r.local_model_allowed);
  assert!(r.local_model_reason.starts_with("Floor tier"), "{}", r.local_model_reason);
  assert!(r.local_model_reason.contains("8 GB"));
}

#[test]
fn each_launch_keeps_the_one_before_it() {
  let d = crate::test_support::unique_dir("first_run_rotate");
  let mut first = build("0.1.0", device(8.0, 0.0, 4), "m.gguf", false);
  first.app_version = "first".into();
  write_rotating(&d, &first).unwrap();
  assert!(!d.join("first-run.prev.json").exists(), "nothing before the first launch");
  let mut second = first.clone();
  second.app_version = "second".into();
  write_rotating(&d, &second).unwrap();
  assert_eq!(read_current(&d).unwrap().app_version, "second");
  let prev: FirstRun = serde_json::from_str(&std::fs::read_to_string(d.join("first-run.prev.json")).unwrap()).unwrap();
  assert_eq!(prev.app_version, "first");
  let _ = std::fs::remove_dir_all(&d);
}

#[test]
fn the_sidecar_the_pack_and_the_first_answer_are_added_to_the_record() {
  let d = crate::test_support::unique_dir("first_run_update");
  begin(d.clone(), build("0.1.0", device(16.0, 0.0, 8), "m.gguf", true));
  sidecar_started(true);
  gpu_start_failed();
  sidecar_started(false);
  pack_mentor(false);
  record_first_answer_speed(18.04);
  record_first_answer_speed(99.0); // a later answer leaves the first one
  record_first_answer_speed(f64::NAN);
  let r = read_current(&d).unwrap();
  assert!(r.sidecar.started && r.sidecar.gpu_start_failed);
  assert_eq!(r.sidecar.backend.as_deref(), Some("cpu"));
  assert_eq!(r.pack_mentor, Some(false));
  assert_eq!(r.first_answer_tokens_per_second, Some(18.0));
  assert_eq!(first_run_record().unwrap(), r, "the command and the file say the same");
  let _ = std::fs::remove_dir_all(&d);
}
