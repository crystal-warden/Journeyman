//! Tests for `hardware.rs`, with fixture text standing in for the machine.

use super::capabilities::{nvidia_vram_gb, pick_discrete};
use super::hardware::*;
use std::path::Path;

fn write(root: &Path, rel: &str, text: &str) {
  let p = root.join(rel);
  std::fs::create_dir_all(p.parent().unwrap()).unwrap();
  std::fs::write(p, text).unwrap();
}

/// A 4 core, 8 thread x86 laptop: two logical processors per core id.
const CPUINFO_4C_8T: &str = "\
processor\t: 0\nphysical id\t: 0\ncore id\t\t: 0\ncpu cores\t: 4\n\n\
processor\t: 1\nphysical id\t: 0\ncore id\t\t: 1\ncpu cores\t: 4\n\n\
processor\t: 2\nphysical id\t: 0\ncore id\t\t: 2\ncpu cores\t: 4\n\n\
processor\t: 3\nphysical id\t: 0\ncore id\t\t: 3\ncpu cores\t: 4\n\n\
processor\t: 4\nphysical id\t: 0\ncore id\t\t: 0\ncpu cores\t: 4\n\n\
processor\t: 5\nphysical id\t: 0\ncore id\t\t: 1\ncpu cores\t: 4\n\n\
processor\t: 6\nphysical id\t: 0\ncore id\t\t: 2\ncpu cores\t: 4\n\n\
processor\t: 7\nphysical id\t: 0\ncore id\t\t: 3\ncpu cores\t: 4\n";

#[test]
fn cpuinfo_counts_cores_not_hyperthreads() {
  assert_eq!(physical_cores_from_cpuinfo(CPUINFO_4C_8T), Some(4));
}

#[test]
fn cpuinfo_counts_the_same_core_id_on_two_sockets_twice() {
  let two_sockets = "physical id\t: 0\ncore id\t: 0\n\nphysical id\t: 0\ncore id\t: 1\n\n\
                     physical id\t: 1\ncore id\t: 0\n\nphysical id\t: 1\ncore id\t: 1\n";
  assert_eq!(physical_cores_from_cpuinfo(two_sockets), Some(4));
}

#[test]
fn cpuinfo_without_core_ids_gives_no_answer() {
  // ARM's /proc/cpuinfo names no cores, so the caller falls back to sysfs or the logical count.
  let arm = "processor\t: 0\nBogoMIPS\t: 2000.00\nCPU implementer\t: 0x41\n\nprocessor\t: 1\nBogoMIPS\t: 2000.00\n";
  assert_eq!(physical_cores_from_cpuinfo(arm), None);
  assert_eq!(physical_cores_from_cpuinfo(""), None);
}

#[test]
fn sysfs_counts_one_core_per_sibling_set() {
  let root = crate::test_support::unique_dir("hw_sysfs_cores");
  // cpu0 and cpu2 share a core, as do cpu1 and cpu3; cpu4 has the older file name only.
  write(&root, "cpu0/topology/core_cpus_list", "0,2\n");
  write(&root, "cpu2/topology/core_cpus_list", "0,2\n");
  write(&root, "cpu1/topology/core_cpus_list", "1,3\n");
  write(&root, "cpu3/topology/core_cpus_list", "1,3\n");
  write(&root, "cpu4/topology/thread_siblings_list", "4\n");
  // Not processors.
  write(&root, "cpufreq/topology/core_cpus_list", "9\n");
  write(&root, "cpuidle/x", "");
  assert_eq!(physical_cores_from_sysfs(&root), Some(3));
  assert_eq!(physical_cores_from_sysfs(&root.join("missing")), None);
}

#[test]
fn the_usable_cores_are_the_physical_ones_capped_by_the_logical_limit() {
  assert_eq!(usable_cores(Some(4), 8), 4, "hyperthreads do not count");
  assert_eq!(usable_cores(Some(16), 4), 4, "a cgroup quota or affinity mask of 4 caps a 16 core machine");
  assert_eq!(usable_cores(None, 8), 8, "no physical count keeps the logical one");
  assert_eq!(usable_cores(Some(0), 8), 8);
}

#[test]
fn windows_core_records_are_counted_by_relationship() {
  // Two core records (relationship 0) of 48 bytes and one cache record (2) of 32, as the API lays them out.
  let mut buf = Vec::new();
  for (relation, size) in [(0i32, 48u32), (2, 32), (0, 48)] {
    buf.extend_from_slice(&relation.to_ne_bytes());
    buf.extend_from_slice(&size.to_ne_bytes());
    buf.resize(buf.len() + size as usize - 8, 0);
  }
  assert_eq!(count_core_records(&buf), 2);
  assert_eq!(count_core_records(&[]), 0);
  // A zero size would loop for ever; it stops instead.
  assert_eq!(count_core_records(&[0, 0, 0, 0, 0, 0, 0, 0]), 0);
}

const GIB: u64 = 1024 * 1024 * 1024;

#[test]
fn an_amd_card_is_read_from_amdgpu_sysfs() {
  let root = crate::test_support::unique_dir("hw_drm_amd");
  // An integrated Intel part with no VRAM file, a 24 GB AMD card, and a connector that is not a card.
  write(&root, "card0/device/vendor", "0x8086\n");
  write(&root, "card1/device/vendor", "0x1002\n");
  write(&root, "card1/device/mem_info_vram_total", "25753026560\n");
  write(&root, "card1-DP-1/device/vendor", "0x1002\n");
  write(&root, "card1-DP-1/device/mem_info_vram_total", "99999999999999\n");
  let card = linux_drm_vram(&root).expect("the AMD card is found");
  assert_eq!(card.source, "amdgpu-sysfs");
  assert_eq!(card.bytes, 25753026560);
  assert_eq!((card.gb() * 10.0).round() / 10.0, 24.0, "a 24 GB card rounds to the 24 GB threshold");
}

#[test]
fn an_intel_xe_card_sums_its_tiles_and_an_apu_reservation_is_ignored() {
  let root = crate::test_support::unique_dir("hw_drm_intel");
  write(&root, "card0/device/vendor", "0x8086\n");
  write(&root, "card0/device/tile0/physical_vram_size_bytes", &format!("{}\n", 16 * GIB));
  // An AMD APU's 512 MB carve out is not a card a model can live in.
  write(&root, "card1/device/vendor", "0x1002\n");
  write(&root, "card1/device/mem_info_vram_total", &format!("{}\n", GIB / 2));
  let card = linux_drm_vram(&root).unwrap();
  assert_eq!((card.source, card.bytes), ("xe-sysfs", 16 * GIB));
}

#[test]
fn nvidia_and_missing_sysfs_give_no_platform_answer() {
  let root = crate::test_support::unique_dir("hw_drm_nvidia");
  write(&root, "card0/device/vendor", "0x10de\n");
  assert_eq!(linux_drm_vram(&root), None, "NVIDIA is left to nvidia-smi");
  assert_eq!(linux_drm_vram(&root.join("missing")), None);
}

#[test]
fn the_registry_vendor_is_read_from_the_matching_device_id() {
  assert_eq!(pci_vendor(r"pci\ven_1002&dev_744c").as_deref(), Some("1002"));
  assert_eq!(pci_vendor(r"PCI\VEN_8086&DEV_56A0&SUBSYS_1020").as_deref(), Some("8086"));
  assert_eq!(pci_vendor("root\\basicdisplay"), None);
  assert_eq!(pci_vendor(r"pci\ven_zz"), None);
}

#[test]
fn the_registry_answer_is_the_largest_amd_or_intel_card() {
  let adapters = vec![
    (r"pci\ven_8086&dev_a780".to_string(), 128 * 1024 * 1024), // integrated Intel: too small
    (r"pci\ven_1002&dev_744c".to_string(), 24 * GIB),
    (r"pci\ven_10de&dev_2684".to_string(), 48 * GIB), // NVIDIA: nvidia-smi answers for it
    ("root\\basicdisplay".to_string(), 64 * GIB),
  ];
  assert_eq!(registry_vram(&adapters), Some(GpuMemory { bytes: 24 * GIB, source: "windows-registry" }));
  assert_eq!(registry_vram(&adapters[..1]), None);
}

#[test]
fn the_larger_of_nvidia_and_the_platform_card_wins() {
  let amd = GpuMemory { bytes: 24 * GIB, source: "amdgpu-sysfs" };
  assert_eq!(pick_discrete(0.0, Some(amd)), (24.0, "amdgpu-sysfs"));
  assert_eq!(pick_discrete(12.0, Some(amd)), (24.0, "amdgpu-sysfs"));
  assert_eq!(pick_discrete(48.0, Some(amd)), (48.0, "nvidia-smi"));
  assert_eq!(pick_discrete(8.0, None), (8.0, "nvidia-smi"));
  assert_eq!(pick_discrete(0.0, None), (0.0, "none"), "no source keeps today's answer");
  assert_eq!(nvidia_vram_gb(Some("24564\n8192\n")), 24564.0 / 1024.0);
  assert_eq!(nvidia_vram_gb(Some("[N/A]\n")), 0.0);
  assert_eq!(nvidia_vram_gb(None), 0.0);
}
