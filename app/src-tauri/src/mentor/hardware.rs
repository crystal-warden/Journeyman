//! What the device profile reads from the hardware beyond memory: physical processor cores and graphics memory.
//!
//! `std::thread::available_parallelism` counts logical processors, so a 4 core laptop with hyperthreads looked like 8
//! cores and passed the threshold for serving a model from the processor (16 GB and 8 cores) that its real cores fail.
//! The physical count is read per platform here, and `capabilities::probe_device` keeps the smaller of it and the
//! logical limit, since a container quota or an affinity mask can allow fewer processors than the machine has.
//!
//! Graphics memory came only from `nvidia-smi`, so a 24 GB AMD card counted as no card at all, though the model server
//! is a Vulkan build that runs on it. AMD and Intel cards are read here from a cheap platform source (sysfs on Linux,
//! the display adapter class key in the registry on Windows). Every reader returns None when its source is missing, and
//! the caller then keeps what `nvidia-smi` said, which is the behaviour before this module.
//!
//! The parsers take text or bytes so they are tested on any host with fixtures; only the thin readers touch the machine.

use std::collections::BTreeSet;
use std::path::Path;

// ------------------------------------------------------------------------------------------ cores

/// Physical cores from Linux sysfs: one core per distinct `core_cpus_list` (the logical processors that share a core),
/// falling back to the older `thread_siblings_list`. Present on x86 and on ARM, where /proc/cpuinfo has no core ids.
#[cfg_attr(any(windows, target_os = "macos"), allow(dead_code))] // read on Linux, tested everywhere
pub(crate) fn physical_cores_from_sysfs(cpu_root: &Path) -> Option<u32> {
  let mut cores = BTreeSet::new();
  for entry in std::fs::read_dir(cpu_root).ok()?.flatten() {
    let name = entry.file_name();
    let name = name.to_string_lossy();
    let Some(n) = name.strip_prefix("cpu") else { continue };
    if n.is_empty() || !n.bytes().all(|b| b.is_ascii_digit()) {
      continue;
    }
    let topo = entry.path().join("topology");
    let siblings = std::fs::read_to_string(topo.join("core_cpus_list"))
      .or_else(|_| std::fs::read_to_string(topo.join("thread_siblings_list")));
    if let Ok(s) = siblings {
      cores.insert(s.trim().to_string());
    }
  }
  (!cores.is_empty()).then_some(cores.len() as u32)
}

/// Physical cores from the text of /proc/cpuinfo: the distinct (`physical id`, `core id`) pairs. None when the file
/// names no core ids (ARM, and some virtual machines), so the caller can fall back to the logical count.
#[cfg_attr(any(windows, target_os = "macos"), allow(dead_code))] // read on Linux, tested everywhere
pub(crate) fn physical_cores_from_cpuinfo(text: &str) -> Option<u32> {
  let mut cores = BTreeSet::new();
  for block in text.split("\n\n") {
    let mut package = None;
    let mut core = None;
    for line in block.lines() {
      let Some((key, value)) = line.split_once(':') else { continue };
      match key.trim() {
        "physical id" => package = Some(value.trim().to_string()),
        "core id" => core = Some(value.trim().to_string()),
        _ => {}
      }
    }
    if let Some(core) = core {
      cores.insert((package.unwrap_or_default(), core));
    }
  }
  (!cores.is_empty()).then_some(cores.len() as u32)
}

/// Count the processor core records in the buffer `GetLogicalProcessorInformationEx(RelationProcessorCore, ..)`
/// fills: a run of variable length records, each starting with its relationship (i32) and its size in bytes (u32).
#[cfg_attr(not(windows), allow(dead_code))] // read on Windows, tested everywhere
pub(crate) fn count_core_records(buf: &[u8]) -> u32 {
  const RELATION_PROCESSOR_CORE: i32 = 0;
  let mut offset = 0usize;
  let mut count = 0u32;
  while offset + 8 <= buf.len() {
    let relation = i32::from_ne_bytes(buf[offset..offset + 4].try_into().unwrap());
    let size = u32::from_ne_bytes(buf[offset + 4..offset + 8].try_into().unwrap()) as usize;
    if size < 8 {
      break;
    }
    if relation == RELATION_PROCESSOR_CORE {
      count += 1;
    }
    offset += size;
  }
  count
}

#[cfg(windows)]
fn windows_physical_cores() -> Option<u32> {
  use windows_sys::Win32::System::SystemInformation::{
    GetLogicalProcessorInformationEx, RelationProcessorCore, SYSTEM_LOGICAL_PROCESSOR_INFORMATION_EX,
  };
  let mut len: u32 = 0;
  // SAFETY: a null buffer with length 0 asks only for the length the answer needs, written into `len`.
  unsafe { GetLogicalProcessorInformationEx(RelationProcessorCore, std::ptr::null_mut(), &mut len) };
  if len == 0 {
    return None;
  }
  // u64 storage keeps the records 8 byte aligned, as the API expects.
  let mut storage = vec![0u64; (len as usize).div_ceil(8)];
  // SAFETY: the buffer is at least `len` bytes; the call writes no more than `len` and updates it to what it wrote.
  let ok = unsafe {
    GetLogicalProcessorInformationEx(
      RelationProcessorCore,
      storage.as_mut_ptr() as *mut SYSTEM_LOGICAL_PROCESSOR_INFORMATION_EX,
      &mut len,
    )
  };
  if ok == 0 {
    return None;
  }
  // SAFETY: reading the same storage as bytes, within the `len` bytes the call filled.
  let bytes = unsafe { std::slice::from_raw_parts(storage.as_ptr() as *const u8, (len as usize).min(storage.len() * 8)) };
  Some(count_core_records(bytes)).filter(|n| *n > 0)
}

#[cfg(target_os = "macos")]
fn macos_physical_cores() -> Option<u32> {
  let out = std::process::Command::new("sysctl").args(["-n", "hw.physicalcpu"]).output().ok()?;
  String::from_utf8(out.stdout).ok()?.trim().parse::<u32>().ok().filter(|n| *n > 0)
}

/// The machine's physical processor cores, or None when no source answers.
pub fn physical_cores() -> Option<u32> {
  #[cfg(windows)]
  {
    windows_physical_cores()
  }
  #[cfg(target_os = "macos")]
  {
    macos_physical_cores()
  }
  #[cfg(not(any(windows, target_os = "macos")))]
  {
    physical_cores_from_sysfs(Path::new("/sys/devices/system/cpu"))
      .or_else(|| std::fs::read_to_string("/proc/cpuinfo").ok().as_deref().and_then(physical_cores_from_cpuinfo))
  }
}

/// The cores a model may count on: the physical cores, capped by the logical processors this process may use (a cgroup
/// quota or an affinity mask, which `available_parallelism` honours). Without a physical count, the logical one.
pub fn usable_cores(physical: Option<u32>, logical_limit: u32) -> u32 {
  match physical {
    Some(p) if p > 0 => p.min(logical_limit),
    _ => logical_limit,
  }
}

// -------------------------------------------------------------------------------------- graphics

/// Below this a card's memory is an integrated part's small reservation (an Intel iGPU reports 128 MB, an AMD APU a
/// few hundred MB), not memory a model can live in. Ignoring it keeps such a machine on today's CPU rules.
#[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
const MIN_DISCRETE_BYTES: u64 = 2 * 1024 * 1024 * 1024;

/// One card's dedicated memory and where it was read.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct GpuMemory {
  pub bytes: u64,
  /// "amdgpu-sysfs", "xe-sysfs" or "windows-registry".
  pub source: &'static str,
}

impl GpuMemory {
  pub fn gb(&self) -> f64 {
    self.bytes as f64 / (1024.0 * 1024.0 * 1024.0)
  }
}

/// The largest card worth counting, of those read.
#[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
fn largest(cards: impl IntoIterator<Item = GpuMemory>) -> Option<GpuMemory> {
  cards.into_iter().filter(|c| c.bytes >= MIN_DISCRETE_BYTES).max_by_key(|c| c.bytes)
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))] // read on Linux, tested everywhere
fn read_u64(path: &Path) -> Option<u64> {
  std::fs::read_to_string(path).ok()?.trim().parse::<u64>().ok()
}

/// Dedicated graphics memory of AMD and Intel cards under a Linux /sys/class/drm. AMD (vendor 0x1002, the amdgpu
/// driver) reports `device/mem_info_vram_total` in bytes. Intel (0x8086) with the xe driver reports
/// `device/tile<N>/physical_vram_size_bytes`; the older i915 driver publishes no size outside debugfs, so an Arc card
/// on i915 is not found. NVIDIA cards are left to `nvidia-smi`.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))] // read on Linux, tested everywhere
pub(crate) fn linux_drm_vram(drm_root: &Path) -> Option<GpuMemory> {
  let mut cards = Vec::new();
  for entry in std::fs::read_dir(drm_root).ok()?.flatten() {
    let name = entry.file_name();
    let name = name.to_string_lossy();
    // card0, card1 ... and not the connectors (card0-HDMI-A-1) or render nodes.
    let Some(n) = name.strip_prefix("card") else { continue };
    if n.is_empty() || !n.bytes().all(|b| b.is_ascii_digit()) {
      continue;
    }
    let dev = entry.path().join("device");
    let vendor = std::fs::read_to_string(dev.join("vendor")).unwrap_or_default();
    match vendor.trim() {
      "0x1002" => {
        if let Some(bytes) = read_u64(&dev.join("mem_info_vram_total")) {
          cards.push(GpuMemory { bytes, source: "amdgpu-sysfs" });
        }
      }
      "0x8086" => {
        let tiles = std::fs::read_dir(&dev).into_iter().flatten().flatten().filter(|t| t.file_name().to_string_lossy().starts_with("tile"));
        let bytes: u64 = tiles.filter_map(|t| read_u64(&t.path().join("physical_vram_size_bytes"))).sum();
        if bytes > 0 {
          cards.push(GpuMemory { bytes, source: "xe-sysfs" });
        }
      }
      _ => {}
    }
  }
  largest(cards)
}

/// The PCI vendor in a display adapter's `MatchingDeviceId` (`pci\ven_1002&dev_744c`), lowercased: "1002" AMD,
/// "8086" Intel, "10de" NVIDIA. None for an adapter that is not a PCI card (the Microsoft Basic Display driver).
#[cfg_attr(not(windows), allow(dead_code))] // read on Windows, tested everywhere
pub(crate) fn pci_vendor(matching_device_id: &str) -> Option<String> {
  let id = matching_device_id.to_ascii_lowercase();
  let at = id.find("ven_")? + 4;
  let ven = id.get(at..at + 4)?;
  ven.bytes().all(|b| b.is_ascii_hexdigit()).then(|| ven.to_string())
}

/// From the adapters in the registry (each its `MatchingDeviceId` and `HardwareInformation.qwMemorySize`), the largest
/// AMD or Intel card. NVIDIA is skipped here only because `nvidia-smi` already answers for it.
#[cfg_attr(not(windows), allow(dead_code))] // read on Windows, tested everywhere
pub(crate) fn registry_vram(adapters: &[(String, u64)]) -> Option<GpuMemory> {
  largest(adapters.iter().filter_map(|(id, bytes)| {
    let ven = pci_vendor(id)?;
    matches!(ven.as_str(), "1002" | "8086").then_some(GpuMemory { bytes: *bytes, source: "windows-registry" })
  }))
}

#[cfg(windows)]
fn windows_registry_adapters() -> Vec<(String, u64)> {
  use windows_sys::Win32::System::Registry::{RegGetValueW, HKEY_LOCAL_MACHINE, RRF_RT_QWORD, RRF_RT_REG_SZ};
  fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
  }
  // The display adapter device class. Each adapter is a four digit subkey (0000, 0001 ...) written by its driver.
  const CLASS: &str = r"SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}";
  let mut adapters = Vec::new();
  for i in 0..16 {
    let key = wide(&format!(r"{CLASS}\{i:04}"));
    let mut bytes: u64 = 0;
    let mut size = std::mem::size_of::<u64>() as u32;
    let name = wide("HardwareInformation.qwMemorySize");
    // SAFETY: `key` and `name` are NUL terminated UTF-16; the call writes at most `size` (8) bytes into `bytes`.
    let status = unsafe {
      RegGetValueW(HKEY_LOCAL_MACHINE, key.as_ptr(), name.as_ptr(), RRF_RT_QWORD, std::ptr::null_mut(), &mut bytes as *mut u64 as *mut _, &mut size)
    };
    if status != 0 {
      continue;
    }
    let mut id = vec![0u16; 512];
    let mut id_size = (id.len() * 2) as u32;
    let name = wide("MatchingDeviceId");
    // SAFETY: as above; the call writes at most `id_size` bytes, NUL terminated, into `id`.
    let status = unsafe {
      RegGetValueW(HKEY_LOCAL_MACHINE, key.as_ptr(), name.as_ptr(), RRF_RT_REG_SZ, std::ptr::null_mut(), id.as_mut_ptr() as *mut _, &mut id_size)
    };
    if status != 0 {
      continue;
    }
    let end = id.iter().position(|c| *c == 0).unwrap_or(id.len());
    adapters.push((String::from_utf16_lossy(&id[..end]), bytes));
  }
  adapters
}

/// The largest AMD or Intel card's dedicated memory, from this platform's cheap source, or None. macOS needs none:
/// Apple silicon is unified memory, which `capabilities::detect_unified` handles.
pub fn non_nvidia_vram() -> Option<GpuMemory> {
  #[cfg(windows)]
  {
    registry_vram(&windows_registry_adapters())
  }
  #[cfg(target_os = "linux")]
  {
    linux_drm_vram(Path::new("/sys/class/drm"))
  }
  #[cfg(not(any(windows, target_os = "linux")))]
  {
    None
  }
}
