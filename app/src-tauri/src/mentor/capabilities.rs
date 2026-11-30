//! Device capability resolution — "ship everything; the gate is the device."
//!
//! Probes the real machine (RAM including a container cgroup cap, VRAM, cores), computes a model-size
//! budget per latency class, and resolves the capability manifest into the feature set THIS device
//! unlocks. Compliance obligations are attached unconditionally: weak hardware loses features, never
//! compliance (manifest invariant `inv.obligations_hw_independent`).
//!
//! This is a port of a Python prototype, since removed, which was real code that nothing ever called.
//! The frontend fetched capabilities from `http://127.0.0.1:8080` (a Python server that is not shipped
//! and not started), fell back to `/src/capabilities.floor.json` (a Vite **dev-server** path that does
//! not exist in a packaged build), and finally landed on a hardcoded list — so every device, on every
//! platform, silently resolved to the floor tier. Running this in the backend removes the network hop,
//! the unshipped dependency, and the dev-only path in one go.
//!
//! The manifest is compiled to JSON from its YAML source and embedded at build time, so there is no
//! file to locate at runtime. A check in the company's build keeps the two from drifting.

use serde::{Deserialize, Serialize};

/// A q4_K_M model needs roughly this much memory per billion parameters.
const Q4_GB_PER_B: f64 = 0.6;

const MANIFEST_JSON: &str = include_str!("../../manifest/capability_manifest.json");

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Device {
    pub ram_gb: f64,
    /// "host", "cgroup-limit", or "forced" — surfaced so the UI can explain a surprising tier.
    pub ram_source: String,
    pub vram_gb: f64,
    /// Where `vram_gb` came from: "nvidia-smi", "amdgpu-sysfs", "xe-sysfs", "windows-registry", "unified" (a share of
    /// system memory), "forced" or "none".
    #[serde(default)]
    pub vram_source: String,
    /// Physical cores, capped by the logical processors this process may use (`hardware::usable_cores`). This is the
    /// count the CPU threshold for serving a model is measured against.
    pub cpu_cores: u32,
    /// Logical processors this process may use (`available_parallelism`: hyperthreads included, a cgroup quota or an
    /// affinity mask honoured), kept beside `cpu_cores` so a report shows both.
    #[serde(default)]
    pub cpu_threads: u32,
    pub unified: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Budget {
    pub realtime: f64,
    pub interactive: f64,
    pub batch: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CapabilityStatus {
    pub id: String,
    pub enabled: bool,
    /// Why — shown in the UI so a locked feature explains itself instead of just being greyed out.
    pub reason: String,
    pub panel: Option<String>,
    pub tier: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Obligation {
    pub id: String,
    pub label: Option<String>,
    pub mandated_by: Vec<String>,
    pub tier: String,
}

/// The shape the frontend consumes. `enabled`/`locked` carry **bare** ids (`book_reader`), not the
/// manifest's `cap.` prefixed ones, which is how the webview looks them up (`capabilities.locked.includes(..)`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Resolution {
    pub enabled: Vec<String>,
    pub locked: Vec<String>,
    pub device: Device,
    pub budget_params: Budget,
    /// "floor", "mid" or "full" (`device_tier`), with the learner's own choice of model honoured.
    pub tier: String,
    /// The tier the device estimate alone gives, before any choice of the learner's.
    #[serde(default)]
    pub estimated_tier: String,
    /// The model file the learner chose after a test (user_override.rs), which `tier` honours; None for the estimate.
    #[serde(default, rename = "override")]
    pub user_override: Option<String>,
    pub capabilities: Vec<CapabilityStatus>,
    pub obligations_active: Vec<Obligation>,
    pub posture: String,
    /// This is the Mac App Store build (`flavor::STORE_BUILD`). Not a device capability but a build
    /// fact the webview needs the same way: that build has no debugger, no Gumroad activation and no
    /// "install the Command Line Tools" button (it shows the instruction instead), because the
    /// commands behind them are compiled out.
    #[serde(default)]
    pub store_build: bool,
    /// This build has the updater (`flavor::UPDATER`). Without it the webview offers no Check for Updates, because the
    /// command behind it is compiled out.
    #[serde(default)]
    pub updater: bool,
    /// This build has the paid pack code (`flavor::PAID_PACKS`). Without it the webview shows no activation, purchase or
    /// sold separately UI and locks no pack, because the commands behind them are compiled out.
    #[serde(default)]
    pub paid_packs: bool,
}

// ---------------------------------------------------------------------------------------- probing

/// Honor a container `--memory` limit (cgroup v2, then v1). Without this, `docker run --memory=8g`
/// would report host RAM and resolve the wrong tier — which is also how we exercise the floor tier
/// on developer hardware.
fn cgroup_mem_limit_gb() -> Option<f64> {
    let own = std::fs::read_to_string("/proc/self/cgroup").unwrap_or_default();
    cgroup_mem_limit_under(std::path::Path::new("/sys/fs/cgroup"), &own)
}

/// The tightest memory limit on this process's cgroup or any cgroup above it. Reading only the root's `memory.max`
/// found a container's limit (where the root is the container) but missed a limit set on the process's own cgroup
/// or a parent: a systemd scope with MemoryMax=4G probed as the host's 130 GB (2026-10-29). cgroup v2 is walked from
/// the path in /proc/self/cgroup up to the root; cgroup v1 keeps its single `memory.limit_in_bytes`.
pub(crate) fn cgroup_mem_limit_under(root: &std::path::Path, proc_self_cgroup: &str) -> Option<f64> {
    let parse = |raw: &str| -> Option<u64> {
        let v = raw.trim();
        if v.is_empty() || v == "max" {
            return None;
        }
        // cgroup v1 reports a sentinel near u64::MAX for "unlimited".
        v.parse::<u64>().ok().filter(|n| *n > 0 && *n < (1u64 << 62))
    };
    let mut tightest: Option<u64> = None;
    let mut keep = |n: u64| tightest = Some(tightest.map_or(n, |t| t.min(n)));
    if let Some(rel) = proc_self_cgroup.lines().find_map(|l| l.strip_prefix("0::")) {
        let mut dir = root.join(rel.trim().trim_start_matches('/'));
        loop {
            if let Some(n) = std::fs::read_to_string(dir.join("memory.max")).ok().as_deref().and_then(parse) {
                keep(n);
            }
            if dir == root || !dir.pop() || !dir.starts_with(root) {
                break;
            }
        }
    }
    if let Some(n) = std::fs::read_to_string(root.join("memory/memory.limit_in_bytes")).ok().as_deref().and_then(parse) {
        keep(n);
    }
    tightest.map(|n| n as f64 / 1e9)
}

fn proc_mem_gb() -> Option<f64> {
    let meminfo = std::fs::read_to_string("/proc/meminfo").ok()?;
    for line in meminfo.lines() {
        let Some(rest) = line.strip_prefix("MemTotal:") else { continue; };
        let Some(kb_str) = rest.split_whitespace().next() else { continue; };
        if let Ok(kb) = kb_str.parse::<f64>() {
            return Some(kb * 1024.0 / 1e9);
        }
    }
    None
}

fn sysctl_mem_gb() -> Option<f64> {
    let out = std::process::Command::new("sysctl").args(["-n", "hw.memsize"]).output().ok()?;
    let s = String::from_utf8(out.stdout).ok()?;
    let bytes = s.trim().parse::<f64>().ok()?;
    Some(bytes / 1e9)
}

fn host_mem_gb() -> f64 {
    #[cfg(windows)]
    {
        // Win32 directly: no /proc, and no subprocess (a script-running powershell.exe can be killed
        // by endpoint security on the very machines this probe matters on).
        use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
        // SAFETY: MEMORYSTATUSEX is a C struct of integers, so all-zero is a valid value; dwLength is set to its size
        // as the API requires, and the call writes only into that struct for its duration.
        let mut st: MEMORYSTATUSEX = unsafe { std::mem::zeroed() };
        st.dwLength = std::mem::size_of::<MEMORYSTATUSEX>() as u32;
        if unsafe { GlobalMemoryStatusEx(&mut st) } != 0 {
            return st.ullTotalPhys as f64 / 1e9;
        }
    }
    if let Some(gb) = proc_mem_gb() {
        return gb;
    }
    // macOS / other: ask sysctl for the physical memory size.
    if let Some(gb) = sysctl_mem_gb() {
        return gb;
    }
    0.0
}

/// Discrete VRAM in GB and where it was read, or 0 and "none" when there is no dedicated accelerator memory.
///
/// Returns 0 on unified-memory machines too — an Apple Silicon Mac has no discrete VRAM, and an
/// NVIDIA integrated part (GB10/Jetson) reports a literal `[N/A]` here. `detect_unified` handles
/// those; this function is strictly about *dedicated* memory. NVIDIA cards are read from `nvidia-smi`, AMD and Intel
/// cards from the platform (`hardware::non_nvidia_vram`), and the larger answer wins.
fn discrete_vram() -> (f64, &'static str) {
    static OUT: std::sync::OnceLock<(f64, &'static str)> = std::sync::OnceLock::new();
    *OUT.get_or_init(|| pick_discrete(nvidia_vram_gb(nvidia_memory_total()), super::hardware::non_nvidia_vram()))
}

/// The largest number `nvidia-smi` printed (MiB per GPU), in GB.
pub(crate) fn nvidia_vram_gb(memory_total: Option<&str>) -> f64 {
    match memory_total {
        Some(s) => s.split_whitespace().filter_map(|x| x.parse::<f64>().ok()).fold(0.0, f64::max) / 1024.0,
        None => 0.0,
    }
}

/// The larger of the NVIDIA card and the AMD or Intel card, with its source.
pub(crate) fn pick_discrete(nvidia_gb: f64, other: Option<super::hardware::GpuMemory>) -> (f64, &'static str) {
    match other {
        Some(card) if card.gb() > nvidia_gb => (card.gb(), card.source),
        _ if nvidia_gb > 0.0 => (nvidia_gb, "nvidia-smi"),
        _ => (0.0, "none"),
    }
}

/// Logical processors this process may use, and the cores a model may count on. Read once per run.
fn cpu_counts() -> (u32, u32) {
    static OUT: std::sync::OnceLock<(u32, u32)> = std::sync::OnceLock::new();
    *OUT.get_or_init(|| {
        let threads = std::thread::available_parallelism().map(|n| n.get() as u32).unwrap_or(1);
        (threads, super::hardware::usable_cores(super::hardware::physical_cores(), threads))
    })
}

/// What `nvidia-smi` reports as the GPUs' total memory, or None without the tool. Asked once per run: the hardware
/// does not change, and every model check used to start the tool twice.
fn nvidia_memory_total() -> Option<&'static str> {
    static OUT: std::sync::OnceLock<Option<String>> = std::sync::OnceLock::new();
    OUT.get_or_init(|| {
        let mut cmd = std::process::Command::new("nvidia-smi");
        cmd.args(["--query-gpu=memory.total", "--format=csv,noheader,nounits"]);
        // Without it a console window flashes up while the app checks the GPU.
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(crate::sandbox::process::CREATE_NO_WINDOW);
        }
        cmd.output()
            .ok()
            .filter(|o| o.status.success())
            .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
    })
    .as_deref()
}

/// Does this machine share one memory pool between CPU and accelerator?
///
/// This matters more than it looks. Without it, every unified-memory machine reports VRAM 0, falls
/// into the CPU-only branch of `budget_params`, and is capped at a 3B interactive model — so an
/// Apple Silicon Mac or a 128GB GB10 resolves to exactly the same tier as an 8GB budget laptop, and
/// the premium mentor features stay locked on hardware that runs them comfortably.
fn detect_unified() -> bool {
    // Apple Silicon is unified by construction.
    if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
        return true;
    }

    // NVIDIA integrated (GB10, Jetson): the tool is present but there is no discrete pool to
    // report, so memory.total comes back as "[N/A]" rather than a number.
    if let Some(s) = nvidia_memory_total() {
        let has_number = s.split_whitespace().any(|x| x.parse::<f64>().is_ok());
        if !has_number && s.contains("N/A") {
            return true;
        }
    }

    false
}

/// Memory the accelerator can actually address, in GB.
///
/// Discrete VRAM when there is a dedicated card; on unified machines, a conservative share of system
/// RAM (the rest stays available for the OS and the app itself). This is a heuristic, in the spirit
/// of the surrounding v0 budgets — it should be tuned against real per-tier measurements.
const UNIFIED_ACCELERATOR_SHARE: f64 = 0.75;

/// Pure in its inputs: the caller passes this host's discrete VRAM (`discrete_vram_gb()`), so the
/// unified-memory rule can be tested on a machine that happens to have a discrete GPU.
fn accelerator_gb(ram_gb: f64, unified: bool, discrete: f64) -> f64 {
    if discrete > 0.0 {
        return discrete;
    }
    if unified {
        return ram_gb * UNIFIED_ACCELERATOR_SHARE;
    }
    0.0
}

/// The force knobs preview a tier without owning the hardware, which is for development and QA. A release build
/// ignores them: a learner who set one (or inherited one from a shell profile) would bypass the floor tier's refusal
/// of a local model on a machine that cannot carry it.
const FORCE_KNOBS_HONOURED: bool = cfg!(debug_assertions) || cfg!(feature = "qa-bridge");

/// The knob's value when knobs are honoured and it holds a number.
fn forced_value(honoured: bool, raw: Option<&str>) -> Option<f64> {
    if !honoured {
        return None;
    }
    raw.and_then(|v| v.trim().parse::<f64>().ok())
}

fn env_f64(key: &str) -> Option<f64> {
    forced_value(FORCE_KNOBS_HONOURED, std::env::var(key).ok().as_deref())
}

pub fn probe_device() -> Device {
    let host = host_mem_gb();
    let cg = cgroup_mem_limit_gb();
    let (mut ram, mut source) = match cg {
        Some(c) if c < host || host == 0.0 => (c, "cgroup-limit"),
        _ => (host, "host"),
    };

    // Override knobs (same names as the Python resolver): preview any tier without owning the
    // hardware. This is how the floor tier gets exercised in CI and on a workstation.
    if let Some(forced) = env_f64("JOURNEYMAN_FORCE_RAM_GB") {
        ram = forced;
        source = "forced";
    }

    let unified = detect_unified();
    let (discrete, discrete_source) = discrete_vram();
    let mut vram = accelerator_gb(ram, unified, discrete);
    let mut vram_source = if discrete > 0.0 {
        discrete_source
    } else if unified {
        "unified"
    } else {
        "none"
    };

    if let Some(forced) = env_f64("JOURNEYMAN_FORCE_VRAM_GB") {
        vram = forced;
        vram_source = "forced";
    }
    let (threads, cores) = cpu_counts();

    Device {
        ram_gb: (ram * 10.0).round() / 10.0,
        ram_source: source.to_string(),
        vram_gb: (vram * 10.0).round() / 10.0,
        vram_source: vram_source.to_string(),
        cpu_cores: cores,
        cpu_threads: threads,
        unified,
    }
}

// --------------------------------------------------------------------------------------- budgets

fn gpu_params(vram: f64) -> f64 {
    for (thresh, params) in [(24.0, 32.0), (16.0, 24.0), (12.0, 14.0), (8.0, 8.0), (6.0, 4.0)] {
        if vram >= thresh {
            return params;
        }
    }
    0.0
}

/// A machine with no usable accelerator serves a model from its CPU only with this much memory and
/// these many cores; below that, a local model would take the memory and cores the learner's own
/// programs need, so the device is the floor tier and runs no model at all.
const CPU_MODEL_MIN_RAM_GB: f64 = 16.0;
const CPU_MODEL_MIN_CORES: u32 = 8;

/// Model size (billions of params, q4) achievable per latency class. Zero means no local model.
pub fn budget_params(dev: &Device) -> Budget {
    let cpu_can_serve = dev.ram_gb >= CPU_MODEL_MIN_RAM_GB && dev.cpu_cores >= CPU_MODEL_MIN_CORES;
    let mut realtime = gpu_params(dev.vram_gb);
    if realtime == 0.0 && cpu_can_serve {
        realtime = 1.5;
    }

    let interactive = if dev.vram_gb >= 6.0 {
        gpu_params(dev.vram_gb)
    } else if cpu_can_serve {
        3.0
    } else {
        0.0
    };

    let pool = dev.ram_gb.max(dev.vram_gb);
    let batch = if interactive == 0.0 { 0.0 } else { interactive.max((0.55 * pool / Q4_GB_PER_B).round()) };

    Budget { realtime, interactive, batch }
}

/// The device tier: *floor* runs no local model, so every model capability is
/// locked and the mentor's model is neither downloaded nor started; *mid* serves the basic mentor;
/// *full* serves an 8B-class model or larger.
pub fn device_tier(bud: &Budget) -> &'static str {
    if bud.interactive >= 8.0 {
        "full"
    } else if bud.interactive > 0.0 {
        "mid"
    } else {
        "floor"
    }
}

/// The budget with the learner's own choice of model honoured (user_override.rs): the estimate when there is none.
pub fn effective_budget(dev: &Device, chosen: Option<&super::model::MentorModel>) -> Budget {
    super::user_override::apply(budget_params(dev), chosen)
}

/// Whether this machine may download and serve a local model at all: not the floor tier, or the learner chose a model
/// after testing it (user_override.rs).
pub fn local_model_allowed() -> bool {
    device_tier(&effective_budget(&probe_device(), super::user_override::current_model())) != "floor"
}

// -------------------------------------------------------------------------------------- resolving

#[derive(Deserialize)]
struct ManifestCapability {
    id: String,
    #[serde(default)]
    always_available: bool,
    #[serde(default)]
    requires: serde_json::Value,
    panel: Option<String>,
    routing_tier: Option<String>,
}

#[derive(Deserialize)]
struct ManifestObligation {
    id: String,
    label: Option<String>,
    #[serde(default)]
    always: bool,
    #[serde(default)]
    applies_when: String,
    #[serde(default)]
    mandated_by: Vec<String>,
    #[serde(default)]
    routing_tier: String,
}

#[derive(Deserialize)]
struct Manifest {
    #[serde(default)]
    meta: serde_json::Value,
    capabilities: Vec<ManifestCapability>,
    obligations: Vec<ManifestObligation>,
}

fn cap_ok(cap: &ManifestCapability, dev: &Device, bud: &Budget) -> (bool, String) {
    let req = &cap.requires;

    if let Some(need) = req.get("ram_gb").and_then(|v| v.as_f64()) {
        if dev.ram_gb < need {
            return (false, format!("needs {need}GB RAM, have {}", dev.ram_gb));
        }
    }

    if let Some(need) = req.get("model_params").and_then(|v| v.as_f64()) {
        let latency = req.get("latency").and_then(|v| v.as_str()).unwrap_or("interactive");
        let have = match latency {
            "realtime" => bud.realtime,
            "batch" => bud.batch,
            _ => bud.interactive,
        };
        if have < need {
            return (false, format!("needs {need}B @ {latency}, budget {have}B"));
        }
    }

    (true, "ok".to_string())
}

/// Strip the manifest's `cap.` prefix — the frontend addresses features by bare id.
fn bare_id(id: &str) -> String {
    id.strip_prefix("cap.").unwrap_or(id).to_string()
}

fn resolve_capabilities(manifest: &Manifest, dev: &Device, bud: &Budget) -> (Vec<CapabilityStatus>, Vec<String>, Vec<String>) {
    let mut capabilities = Vec::new();
    let mut enabled = Vec::new();
    let mut locked = Vec::new();

    for cap in &manifest.capabilities {
        let (ok, reason) = if cap.always_available {
            (true, "always available".to_string())
        } else {
            cap_ok(cap, dev, bud)
        };

        let id = bare_id(&cap.id);
        if ok {
            enabled.push(id.clone());
        } else {
            locked.push(id.clone());
        }

        capabilities.push(CapabilityStatus {
            id,
            enabled: ok,
            reason,
            panel: cap.panel.clone(),
            tier: cap.routing_tier.clone(),
        });
    }
    (capabilities, enabled, locked)
}

fn resolve_obligations(manifest: &Manifest, mode: &str, consequential: bool) -> Vec<Obligation> {
    manifest
        .obligations
        .iter()
        .filter(|ob| {
            ob.always
                || (ob.applies_when.contains("minor") && mode == "minor")
                || (ob.applies_when.contains("consequential") && consequential)
        })
        .map(|ob| Obligation {
            id: ob.id.clone(),
            label: ob.label.clone(),
            mandated_by: ob.mandated_by.clone(),
            tier: ob.routing_tier.clone(),
        })
        .collect()
}

/// Resolve the embedded manifest against a device. `mode` is "adult" | "minor"; `context` is
/// "individual" | "institutional" (institutional would make the tutor consequential, which the
/// manifest locks against — it only ever turns additional obligations ON).
pub fn resolve_for(dev: Device, mode: &str, context: &str) -> Result<Resolution, String> {
    resolve_with(dev, mode, context, super::user_override::current_model())
}

/// `resolve_for` with the learner's chosen model given, rather than read from the saved choice.
pub fn resolve_with(
    dev: Device,
    mode: &str,
    context: &str,
    chosen: Option<&super::model::MentorModel>,
) -> Result<Resolution, String> {
    let manifest: Manifest =
        serde_json::from_str(MANIFEST_JSON).map_err(|e| format!("embedded manifest is invalid: {e}"))?;
    let estimated_tier = device_tier(&budget_params(&dev)).to_string();
    let bud = effective_budget(&dev, chosen);

    let (capabilities, enabled, locked) = resolve_capabilities(&manifest, &dev, &bud);
    let consequential = context == "institutional";
    let obligations_active = resolve_obligations(&manifest, mode, consequential);

    let posture = manifest
        .meta
        .get("posture")
        .and_then(|v| v.as_str())
        .unwrap_or("assistive")
        .to_string();

    Ok(Resolution {
        enabled,
        locked,
        device: dev,
        tier: device_tier(&bud).to_string(),
        estimated_tier,
        user_override: chosen.map(|m| m.file.to_string()),
        budget_params: bud,
        capabilities,
        obligations_active,
        posture,
        store_build: crate::flavor::STORE_BUILD,
        updater: crate::flavor::UPDATER,
        paid_packs: crate::flavor::PAID_PACKS,
    })
}

/// Probe this machine and resolve against it.
pub fn resolve(mode: &str, context: &str) -> Result<Resolution, String> {
    resolve_for(probe_device(), mode, context)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn device(ram: f64, vram: f64, cores: u32) -> Device {
        Device {
            ram_gb: ram,
            ram_source: "forced".into(),
            vram_gb: vram,
            vram_source: "forced".into(),
            cpu_cores: cores,
            cpu_threads: cores,
            unified: false,
        }
    }

    #[test]
    fn the_force_knobs_are_honoured_only_in_debug_and_qa_builds() {
        assert_eq!(forced_value(true, Some(" 8 ")), Some(8.0));
        assert_eq!(forced_value(true, Some("lots")), None);
        assert_eq!(forced_value(true, None), None);
        assert_eq!(forced_value(false, Some("8")), None, "a release build ignores the knob");
        assert_eq!(FORCE_KNOBS_HONOURED, cfg!(debug_assertions) || cfg!(feature = "qa-bridge"));
    }

    #[test]
    fn embedded_manifest_parses() {
        let m: Manifest = serde_json::from_str(MANIFEST_JSON).expect("embedded manifest must parse");
        assert!(!m.capabilities.is_empty(), "manifest must declare capabilities");
        assert!(!m.obligations.is_empty(), "manifest must declare obligations");
    }

    #[test]
    fn floor_device_gets_the_base_panels_and_no_local_model() {
        // The 8GB / no-GPU target, as measured on the floor VM (8.3 GB, 4 cores): everything P0 works,
        // and nothing that needs a local model is offered, the basic mentor and book Q&A included.
        for dev in [device(8.0, 0.0, 4), device(8.3, 0.0, 4), device(8.0, 0.0, 8), device(32.0, 0.0, 4)] {
            let r = resolve_for(dev.clone(), "adult", "individual").unwrap();
            assert_eq!(r.tier, "floor", "{dev:?}");
            for id in ["book_reader", "terminal", "ide_syntax", "guided_path"] {
                assert!(r.enabled.contains(&id.to_string()), "floor tier must keep {id}");
            }
            for id in ["book_qa", "fim_autocomplete", "chat_mentor_basic", "chat_mentor_full", "code_review", "agentic_mentor"] {
                assert!(r.locked.contains(&id.to_string()), "floor tier must lock {id} ({dev:?})");
            }
            assert_eq!(r.budget_params.batch, 0.0, "the floor runs no model, not even in the background");
        }
    }

    #[test]
    fn a_cpu_with_room_to_spare_serves_the_basic_mentor() {
        let r = resolve_for(device(16.0, 0.0, 8), "adult", "individual").unwrap();
        assert_eq!(r.tier, "mid");
        assert!(r.enabled.contains(&"chat_mentor_basic".to_string()));
        assert!(r.locked.contains(&"chat_mentor_full".to_string()));
    }

    #[test]
    fn an_8gb_apple_silicon_mac_is_not_the_floor() {
        let mac = Device { unified: true, ..device(8.0, accelerator_gb(8.0, true, 0.0), 8) };
        assert_eq!(resolve_for(mac, "adult", "individual").unwrap().tier, "mid");
    }

    #[test]
    fn a_capable_device_unlocks_more_than_the_floor() {
        // This is the whole product thesis: a better machine must actually unlock features. The bug
        // this module fixes made every device look like the floor, so assert the difference.
        let floor = resolve_for(device(8.0, 0.0, 4), "adult", "individual").unwrap();
        let workstation = resolve_for(device(64.0, 24.0, 32), "adult", "individual").unwrap();

        assert!(
            workstation.enabled.len() > floor.enabled.len(),
            "a 64GB/24GB-VRAM machine must unlock more than an 8GB laptop \
             (floor={:?}, workstation={:?})",
            floor.enabled,
            workstation.enabled
        );
        assert!(workstation.enabled.contains(&"agentic_mentor".to_string()));
        assert!(workstation.locked.is_empty(), "top tier should unlock everything");
    }

    #[test]
    fn obligations_are_hardware_independent() {
        // manifest invariant: weak hardware loses features, never compliance.
        let floor = resolve_for(device(4.0, 0.0, 2), "adult", "individual").unwrap();
        let ceiling = resolve_for(device(128.0, 96.0, 64), "adult", "individual").unwrap();
        assert_eq!(
            floor.obligations_active.len(),
            ceiling.obligations_active.len(),
            "obligations must not scale with hardware"
        );
        assert!(!floor.obligations_active.is_empty());
    }

    #[test]
    fn minor_mode_only_adds_obligations() {
        let adult = resolve_for(device(16.0, 0.0, 8), "adult", "individual").unwrap();
        let minor = resolve_for(device(16.0, 0.0, 8), "minor", "individual").unwrap();
        assert!(
            minor.obligations_active.len() >= adult.obligations_active.len(),
            "minor mode must never REMOVE an obligation"
        );
    }

    #[test]
    fn every_capability_is_either_enabled_or_locked() {
        let r = resolve_for(device(16.0, 8.0, 8), "adult", "individual").unwrap();
        assert_eq!(r.enabled.len() + r.locked.len(), r.capabilities.len());
    }

    #[test]
    fn budgets_scale_with_the_accelerator() {
        let cpu_only = budget_params(&device(16.0, 0.0, 8));
        let gpu = budget_params(&device(16.0, 24.0, 8));
        assert!(gpu.interactive > cpu_only.interactive);
    }

    #[test]
    fn probing_this_machine_reports_something_plausible() {
        let dev = probe_device();
        assert!(dev.ram_gb > 0.0, "should detect some RAM on any real machine");
        assert!(dev.cpu_cores >= 1);
        assert!(dev.cpu_cores <= dev.cpu_threads, "physical cores are capped by the logical limit");
    }

    #[test]
    fn unified_memory_machines_are_not_treated_as_cpu_only() {
        // The Mac-mini / GB10 case. Unified machines report no DISCRETE VRAM, which used to drop
        // them into the CPU-only branch and cap them at a 3B interactive model — so a 64GB Apple
        // Silicon box resolved identically to an 8GB budget laptop and kept the premium mentor
        // features locked. The accelerator pool is a share of system RAM instead.
        assert_eq!(accelerator_gb(64.0, false, 0.0), 0.0);
        assert_eq!(accelerator_gb(64.0, false, 8.0), 8.0, "a discrete GPU's VRAM is the pool");
        assert_eq!(accelerator_gb(64.0, true, 8.0), 8.0, "discrete wins even on a unified host");
        assert!(
            accelerator_gb(64.0, true, 0.0) >= 32.0,
            "a 64GB unified machine should expose a substantial accelerator pool"
        );

        let unified_64 = device_unified(64.0, accelerator_gb(64.0, true, 0.0), 10);
        let floor = device(8.0, 0.0, 4);
        let a = resolve_for(unified_64, "adult", "individual").unwrap();
        let b = resolve_for(floor, "adult", "individual").unwrap();
        assert!(
            a.enabled.len() > b.enabled.len(),
            "a 64GB unified machine must unlock more than the 8GB floor (got {:?} vs {:?})",
            a.enabled,
            b.enabled
        );
    }

    fn device_unified(ram: f64, vram: f64, cores: u32) -> Device {
        Device {
            ram_gb: ram,
            ram_source: "forced".into(),
            vram_gb: vram,
            vram_source: "forced".into(),
            cpu_cores: cores,
            cpu_threads: cores,
            unified: true,
        }
    }
}
