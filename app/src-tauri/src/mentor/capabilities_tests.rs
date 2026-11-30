//! Tests for `capabilities.rs`.

use super::*;

#[test]
fn capability_resolution_is_not_hardcoded_to_the_floor() {
  // Guards the #4 regression directly: if capability resolution ever stops probing the device,
  // every machine silently gets the floor set again and the product thesis quietly stops working.
  let floor = capabilities::resolve_for(
    capabilities::Device {
      ram_gb: 8.0,
      ram_source: "forced".into(),
      vram_gb: 0.0,
      vram_source: "forced".into(),
      cpu_cores: 4,
      cpu_threads: 4,
      unified: false,
    },
    "adult",
    "individual",
  )
  .unwrap();
  let big = capabilities::resolve_for(
    capabilities::Device {
      ram_gb: 128.0,
      ram_source: "forced".into(),
      vram_gb: 96.0,
      vram_source: "forced".into(),
      cpu_cores: 64,
      cpu_threads: 64,
      unified: true,
    },
    "adult",
    "individual",
  )
  .unwrap();
  assert_ne!(
    floor.enabled, big.enabled,
    "an 8GB laptop and a 128GB workstation must not resolve to the same capability set"
  );
}

#[test]
fn the_resolution_reports_the_build_flavor() {
  let res = capabilities::resolve_for(
    capabilities::Device { ram_gb: 8.0, ram_source: "forced".into(), vram_gb: 0.0, vram_source: "forced".into(), cpu_cores: 4, cpu_threads: 4, unified: false },
    "adult",
    "individual",
  )
  .unwrap();
  assert_eq!(res.store_build, crate::flavor::STORE_BUILD);
  let json = serde_json::to_value(&res).unwrap();
  assert_eq!(json["store_build"], serde_json::Value::Bool(cfg!(feature = "app-store")));
}

/// The webview shows no activation or purchase UI, and locks no pack, unless this says the build has the paid pack code.
#[test]
fn the_resolution_reports_whether_the_build_has_paid_packs() {
  let res = capabilities::resolve_for(
    capabilities::Device { ram_gb: 8.0, ram_source: "forced".into(), vram_gb: 0.0, vram_source: "forced".into(), cpu_cores: 4, cpu_threads: 4, unified: false },
    "adult",
    "individual",
  )
  .unwrap();
  assert_eq!(res.paid_packs, crate::flavor::PAID_PACKS);
  assert_eq!(res.paid_packs, cfg!(feature = "paid-packs"));
  let json = serde_json::to_value(&res).unwrap();
  assert_eq!(json["paid_packs"], serde_json::Value::Bool(cfg!(feature = "paid-packs")));
}

/// One realistic machine and what the device profile makes of it.
struct Profile {
  name: &'static str,
  device: capabilities::Device,
  tier: &'static str,
  local_model: bool,
  /// The catalogue file `mentor_model_for` picks (what would be downloaded, if a download is allowed).
  model_file: &'static str,
  /// Capabilities that matter to the learner, by bare id, and whether each is enabled.
  caps: &'static [(&'static str, bool)],
}

fn dev(ram: f64, source: &str, vram: f64, cores: u32, unified: bool) -> capabilities::Device {
  capabilities::Device { ram_gb: ram, ram_source: source.into(), vram_gb: vram, vram_source: "forced".into(), cpu_cores: cores, cpu_threads: cores, unified }
}

/// What `probe_device` makes of a unified machine's VRAM, so a unified profile is built the way the app builds it.
fn unified(ram: f64, cores: u32) -> capabilities::Device {
  dev(ram, "host", ram * 0.75, cores, true)
}

const QWEN: &str = "Qwen3-4B-Instruct-2507-Q4_K_M.gguf";
const GEMMA: &str = "gemma-4-31B_q4_0-it.gguf";
/// The capabilities that decide what the learner sees of the mentor: book Q&A, the basic and the full chat, and the agent.
const NONE: &[(&str, bool)] = &[("book_qa", false), ("chat_mentor_basic", false), ("chat_mentor_full", false), ("agentic_mentor", false)];
const BASIC: &[(&str, bool)] = &[("book_qa", true), ("chat_mentor_basic", true), ("chat_mentor_full", false), ("agentic_mentor", false)];
const ALL: &[(&str, bool)] = &[("book_qa", true), ("chat_mentor_basic", true), ("chat_mentor_full", true), ("agentic_mentor", true)];

fn profiles() -> Vec<Profile> {
  vec![
    Profile { name: "4 GB, 2 cores", device: dev(4.0, "host", 0.0, 2, false), tier: "floor", local_model: false, model_file: QWEN, caps: NONE },
    // questionable: a typical 8 GB Windows laptop gets no mentor at all. By design (the model would take the memory the
    // learner's own programs need), but it is the most common learner machine, and the same 8 GB on an Apple chip is mid.
    Profile { name: "8 GB, 4 cores, no GPU", device: dev(8.0, "host", 0.0, 4, false), tier: "floor", local_model: false, model_file: QWEN, caps: NONE },
    Profile { name: "8 GB Apple silicon", device: unified(8.0, 8), tier: "mid", local_model: true, model_file: QWEN, caps: BASIC },
    // questionable: 16 GB with 8 cores and no GPU serves the 4B model on its processor, though its own budget is 3B
    // (mentor_model_for falls back to the smallest catalogue entry), so the budget and the model disagree.
    // A 4 core laptop with hyperthreads shows 8 logical processors; the threshold counts the 4 physical cores.
    Profile { name: "16 GB, 4 cores / 8 threads, no GPU", device: capabilities::Device { cpu_threads: 8, ..dev(16.0, "host", 0.0, 4, false) }, tier: "floor", local_model: false, model_file: QWEN, caps: NONE },
    Profile { name: "16 GB, 8 cores, no GPU", device: dev(16.0, "host", 0.0, 8, false), tier: "mid", local_model: true, model_file: QWEN, caps: BASIC },
    // questionable: tier "full" and the full chat and agent unlock on 16 GB Apple silicon (12 GB of shared memory counts as
    // a 14B budget), yet the model downloaded is the same 4B the 8 GB Mac gets, because the catalogue has nothing between
    // 4B and 31B. Full means the 8B-class model the app's wording for that tier promises, and none is served.
    Profile { name: "16 GB Apple silicon", device: unified(16.0, 10), tier: "full", local_model: true, model_file: QWEN, caps: ALL },
    // questionable: same mismatch as above, a 12 GB card is budgeted 14B and unlocks everything, and serves the 4B.
    Profile { name: "32 GB, 12 GB NVIDIA card", device: dev(32.0, "host", 12.0, 16, false), tier: "full", local_model: true, model_file: QWEN, caps: ALL },
    // The model server is a Vulkan build, so a 24 GB AMD card (read from amdgpu sysfs or the registry) is a 24 GB card.
    Profile { name: "32 GB, 24 GB AMD card", device: capabilities::Device { vram_source: "amdgpu-sysfs".into(), ..dev(32.0, "host", 24.0, 16, false) }, tier: "full", local_model: true, model_file: GEMMA, caps: ALL },
    Profile { name: "32 GB, 24 GB NVIDIA card", device: dev(32.0, "host", 24.0, 16, false), tier: "full", local_model: true, model_file: GEMMA, caps: ALL },
    // questionable: a 128 GB unified machine is budgeted 32B and tier full, but a unified machine never gets the 31B
    // model (shared memory is read too slowly, measured on the GB10), so it also serves the 4B.
    Profile { name: "128 GB unified", device: unified(128.0, 20), tier: "full", local_model: true, model_file: QWEN, caps: ALL },
    // A container limited to 4 GB on a big host reports the limit (ram_source cgroup-limit), and the cores of the host do not rescue it.
    Profile { name: "4 GB cgroup limit, 64 cores", device: dev(4.0, "cgroup-limit", 0.0, 64, false), tier: "floor", local_model: false, model_file: QWEN, caps: NONE },
  ]
}

#[test]
fn realistic_devices_resolve_to_the_expected_tier_model_and_capabilities() {
  for p in profiles() {
    let r = capabilities::resolve_for(p.device.clone(), "adult", "individual").unwrap();
    assert_eq!(r.tier, p.tier, "{}: tier", p.name);
    assert_eq!(capabilities::device_tier(&r.budget_params) != "floor", p.local_model, "{}: local model allowed", p.name);
    let vram = if p.device.unified { 0.0 } else { p.device.vram_gb };
    assert_eq!(model::mentor_model_for(r.budget_params.interactive, vram).file, p.model_file, "{}: model", p.name);
    for (id, want) in p.caps {
      assert_eq!(r.enabled.contains(&id.to_string()), *want, "{}: {id}", p.name);
    }
    // Whatever the device, the panels that need no model stay on.
    for id in ["book_reader", "terminal", "ide_syntax", "guided_path"] {
      assert!(r.enabled.contains(&id.to_string()), "{}: {id} must stay on", p.name);
    }
  }
}

#[test]
fn a_memory_limit_on_the_process_own_cgroup_or_a_parent_is_found() {
  let root = std::env::temp_dir().join(format!("jm-cgroup-{}", std::process::id()));
  let own = root.join("user.slice/app.scope");
  std::fs::create_dir_all(&own).unwrap();
  std::fs::write(root.join("memory.max"), "max\n").unwrap();
  std::fs::write(root.join("user.slice/memory.max"), "8589934592\n").unwrap();
  std::fs::write(own.join("memory.max"), "4294967296\n").unwrap();
  let got = cgroup_mem_limit_under(&root, "0::/user.slice/app.scope\n").unwrap();
  assert!((got - 4.294967296).abs() < 1e-9, "the tightest limit wins: {got}");
  // A parent's limit counts when the process's own cgroup has none.
  std::fs::write(own.join("memory.max"), "max\n").unwrap();
  assert!((cgroup_mem_limit_under(&root, "0::/user.slice/app.scope\n").unwrap() - 8.589934592).abs() < 1e-9);
  // No limit anywhere: none.
  std::fs::write(root.join("user.slice/memory.max"), "max\n").unwrap();
  assert!(cgroup_mem_limit_under(&root, "0::/user.slice/app.scope\n").is_none());
  std::fs::remove_dir_all(&root).ok();
}
