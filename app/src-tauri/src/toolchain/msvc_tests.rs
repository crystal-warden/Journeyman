//! Tests for `msvc.rs`: the linker lookup reads folders only, so a made-up install tree exercises it on every OS.

use super::msvc::*;
use crate::test_support::unique_dir;
use std::path::Path;

fn touch(p: &Path) {
  std::fs::create_dir_all(p.parent().unwrap()).unwrap();
  std::fs::write(p, "").unwrap();
}

/// A Build Tools install with two MSVC versions (only the older has a linker) and a Windows SDK with two versions.
fn fake_machine(name: &str) -> (std::path::PathBuf, std::path::PathBuf) {
  let root = unique_dir(name);
  let (install, kits) = (root.join("BuildTools"), root.join("Windows Kits/10"));
  touch(&install.join("VC/Tools/MSVC/14.44.35207/bin/Hostx64/x64/link.exe"));
  std::fs::create_dir_all(install.join("VC/Tools/MSVC/14.9.1/bin")).unwrap();
  std::fs::create_dir_all(install.join("VC/Tools/MSVC/14.50.0/bin")).unwrap(); // newer, but no linker inside
  for v in ["10.0.19041.0", "10.0.26100.0"] {
    std::fs::create_dir_all(kits.join("Lib").join(v).join("um/x64")).unwrap();
  }
  (install, kits)
}

#[test]
fn the_newest_install_with_a_linker_and_the_newest_sdk_are_named() {
  let (install, kits) = fake_machine("msvc_locate");
  let t = locate_in(&install, &kits, "x64").expect("found");
  assert_eq!(t.bin, install.join("VC/Tools/MSVC/14.44.35207/bin/Hostx64/x64"));
  assert_eq!(t.path_dirs(), vec![t.bin.clone()]);
  let sdk = kits.join("Lib/10.0.26100.0");
  assert_eq!(
    t.lib,
    vec![install.join("VC/Tools/MSVC/14.44.35207/lib/x64"), sdk.join("ucrt/x64"), sdk.join("um/x64")]
  );
  assert_eq!(t.include.len(), 4);
  assert!(t.include.contains(&kits.join("Include/10.0.26100.0/um")));
}

#[test]
fn the_environment_lists_lib_and_include_with_semicolons() {
  let (install, kits) = fake_machine("msvc_env");
  let env = locate_in(&install, &kits, "x64").unwrap().env();
  let get = |k: &str| env.iter().find(|(n, _)| n == k).map(|(_, v)| v.clone()).unwrap();
  assert_eq!(get("LIB").split(';').count(), 3);
  assert_eq!(get("INCLUDE").split(';').count(), 4);
  assert!(get("LIB").contains("ucrt") && get("LIB").contains("um"));
}

#[test]
fn a_machine_without_a_linker_finds_nothing_and_a_missing_sdk_still_gives_the_linker() {
  let empty = unique_dir("msvc_none");
  assert!(locate_in(&empty.join("none"), &empty.join("kits"), "x64").is_none());
  let (install, _) = fake_machine("msvc_nosdk");
  let t = locate_in(&install, &empty.join("kits"), "x64").unwrap();
  assert_eq!(t.lib.len(), 1);
  assert!(locate_in(&install, &empty.join("kits"), "arm64").is_none(), "no arm64 linker was installed");
}

#[test]
fn only_a_missing_linker_on_a_machine_without_one_gets_the_install_note() {
  let raw = "error: linker `link.exe` not found\n  = note: program not found\n";
  let note = missing_linker_note(raw, false).expect("names what to install");
  assert!(note.contains("Build Tools for Visual Studio") && note.contains("Desktop development with C++"));
  assert!(missing_linker_note(raw, true).is_none(), "with the tools found the failure is something else");
  assert!(missing_linker_note("error[E0308]: mismatched types", false).is_none());
}

#[test]
fn nothing_is_found_on_a_machine_that_is_not_windows() {
  if !cfg!(windows) {
    assert!(host_tools().is_none());
  }
}
