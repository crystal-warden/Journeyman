//! Tests for `toolchain_resolver.rs`.

use super::*;
use crate::toolchain::resolver::{dev_checkout_base, scoped_roots_under};
use std::path::Path;
use crate::test_support::*;
use crate::sandbox;
use crate::MAX_OUTPUT_BYTES;

#[test]
fn placeholders_skip_when_a_needed_value_is_absent() {
  let ws = Path::new("/ws");
  let root = Path::new("/tc");
  let vendor = Path::new("/tc/vendor");
  // Fully resolvable.
  assert_eq!(
    resolve_placeholders("--sysroot ${root}", Some(root), Some(vendor), ws).as_deref(),
    Some("--sysroot /tc")
  );
  assert_eq!(
    resolve_placeholders("${vendor}", Some(root), Some(vendor), ws).as_deref(),
    Some("/tc/vendor")
  );
  assert_eq!(resolve_placeholders("${ws}", None, None, ws).as_deref(), Some("/ws"));
  // A missing ${root}/${vendor} means "does not apply here" — the caller SKIPS it.
  assert_eq!(resolve_placeholders("${root}/.cargo", None, None, ws), None);
  assert_eq!(resolve_placeholders("${vendor}", Some(root), None, ws), None);
  // No placeholder ⇒ always present (CARGO_NET_OFFLINE and friends).
  assert_eq!(resolve_placeholders("true", None, None, ws).as_deref(), Some("true"));
}

#[test]
fn prepare_compiles_generously_and_the_program_still_runs_on_a_tight_budget() {
  // The reason `prepare` exists: `cargo run` both compiles and executes. With the compile split off,
  // a learner's infinite loop is stopped by the RUN budget (seconds), not the build budget (minutes).
  let base = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
  let root = resolve_toolchain_in_roots(&[base.join("toolchains/rust-book").join(get_target_triple())], "cargo").1.unwrap_or_default();
  let manifest = base.join("../public/packs/rust-book/manifest.json");
  if !root.join("bin/cargo").exists() || !manifest.exists() {
    eprintln!("[skip] rust-book toolchain not placed");
    return;
  }
  let text = std::fs::read_to_string(&manifest).unwrap();
  let mut spec: toolchain::Toolchain =
    serde_json::from_value(serde_json::from_str::<serde_json::Value>(&text).unwrap()["toolchain"].clone()).unwrap();
  let run = spec.commands.iter_mut().find(|c| c.name == "run").unwrap();
  run.prepare = Some(toolchain::PrepareStep {
    argv: vec!["build".into()],
    limits: Some(toolchain::CommandLimits { wall_secs: Some(300), cpu_secs: Some(120), ..Default::default() }),
    skip_with_flags: vec![],
  });
  run.limits = Some(toolchain::CommandLimits { wall_secs: Some(8), cpu_secs: Some(4), ..Default::default() });

  // The program goes where the pack's scaffold puts the learner's entry file (`receive`, the first
  // member of the portfolio workspace); the run scaffolds the rest around it.
  let ws = unique_dir("prepare_split");
  write_company_repo(&ws);
  std::fs::write(ws.join("receive/src/main.rs"), "fn main() { let mut n: u64 = 0; loop { n = n.wrapping_add(1); std::hint::black_box(n); } }\n").unwrap();

  let started = std::time::Instant::now();
  let out = crate::execution::runner::run_toolchain_in(&ws, &root.join("bin/cargo"), Some(root.clone()), &spec, "run", None, None, None).unwrap();
  let elapsed = started.elapsed();
  assert!(!out.success, "an infinite loop must not succeed");
  assert!(out.stderr.contains("Finished") || out.stderr.contains("Compiling"), "prepare output kept: {}", out.stderr);
  // Compile time is excluded: the loop itself is cut off by the 4 s CPU / 8 s wall run budget.
  assert!(elapsed.as_secs() < 120, "took {elapsed:?}");
  let _ = std::fs::remove_dir_all(&ws);
}

#[test]
fn cargo_build_in_scratch_project_produces_target_debug_binary() {
  let (base, triple) = (std::path::Path::new(env!("CARGO_MANIFEST_DIR")), get_target_triple());
  let root = resolve_toolchain_in_roots(&[base.join("toolchains/rust-book").join(triple)], "cargo").1.unwrap_or_default();
  let manifest = base.join("../public/packs/rust-book/manifest.json");
  if !root.join("bin/cargo").exists() || !manifest.exists() { return; }
  let spec: toolchain::Toolchain = serde_json::from_value(serde_json::from_str::<serde_json::Value>(&std::fs::read_to_string(&manifest).unwrap()).unwrap()["toolchain"].clone()).unwrap();
  let ws = unique_dir("hello_cargo");
  let _ = (std::fs::write(ws.join("Cargo.toml"), "[package]\nname = \"hello_cargo\"\nversion = \"0.1.0\"\nedition = \"2024\"\n"), std::fs::create_dir_all(ws.join("src")), std::fs::write(ws.join("src/main.rs"), "fn main() { println!(\"hello\"); }\n"));
  let out_build = crate::execution::runner::run_toolchain_in(&ws, &root.join("bin/cargo"), Some(root.clone()), &spec, "build", None, None, None).unwrap();
  assert!(out_build.success, "cargo build failed:\n{}", out_build.stderr);
  let target_debug_bin = ws.join("target/debug").join(platform_bin_name("hello_cargo"));
  assert!(target_debug_bin.exists(), "target/debug binary missing: {}", target_debug_bin.display());
  println!("=== SCRATCH CARGO BUILD PROOF ===\n$ cargo build\nBinary exists: {}\n=== END SCRATCH PROOF ===", target_debug_bin.display());
  let _ = std::fs::remove_dir_all(&ws);
}

#[test]
fn test_toolchain_command_runs_in_subdirectory() {
  let (base, triple) = (std::path::Path::new(env!("CARGO_MANIFEST_DIR")), get_target_triple());
  let root = resolve_toolchain_in_roots(&[base.join("toolchains/rust-book").join(triple)], "cargo").1.unwrap_or_default();
  let manifest = base.join("../public/packs/rust-book/manifest.json");
  if !root.join("bin/cargo").exists() || !manifest.exists() { return; }
  let spec: toolchain::Toolchain = serde_json::from_value(serde_json::from_str::<serde_json::Value>(&std::fs::read_to_string(&manifest).unwrap()).unwrap()["toolchain"].clone()).unwrap();
  let ws = unique_dir("subdir_run");
  let sub = ws.join("projects/sub_project");
  std::fs::create_dir_all(sub.join("src")).unwrap();
  let _ = (std::fs::write(sub.join("Cargo.toml"), "[package]\nname = \"sub_project\"\nversion = \"0.1.0\"\nedition = \"2024\"\n"), std::fs::write(sub.join("src/main.rs"), "fn main() { println!(\"hello from sub\"); }\n"));
  let out = crate::execution::runner::run_toolchain_in(&ws, &root.join("bin/cargo"), Some(root.clone()), &spec, "check", None, None, Some("projects/sub_project")).unwrap();
  assert!(out.success, "cargo check in sub_project must succeed:\n{}\n{}", out.stdout, out.stderr);
  let _ = std::fs::remove_dir_all(&ws);
}

#[test]
fn stale_layout_migration_moves_old_layout_to_sysroot_and_leaves_new_layout_untouched() {
  let (cache_dir, bin_name) = (unique_dir("migration_test"), platform_bin_name("rustc"));
  let old_bin = cache_dir.join("bin").join(&bin_name);
  std::fs::create_dir_all(old_bin.parent().unwrap()).unwrap();
  std::fs::write(&old_bin, "fake rustc binary").unwrap();

  let res = place_toolchain_into_cache(&cache_dir, &[], &bin_name).unwrap();
  assert_eq!(res, Some(cache_dir.clone()));
  let new_bin = cache_dir.join(BUNDLE_SYSROOT_SUBDIR).join("bin").join(&bin_name);
  assert!(new_bin.exists(), "binary must be migrated into <triple>/sysroot/bin/");
  assert!(!old_bin.exists(), "old binary location directly under <triple>/bin/ must no longer exist");

  // Calling placement again on a cache already in the new layout must be a no-op (untouched).
  let res2 = place_toolchain_into_cache(&cache_dir, &[], &bin_name).unwrap();
  assert_eq!(res2, None);
  assert!(new_bin.exists(), "sysroot binary must remain untouched");
  let _ = std::fs::remove_dir_all(&cache_dir);
}

#[test]
fn rust_book_chapter_1_end_to_end_test() {
  let base = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
  let triple = get_target_triple();
  let mut search_roots = Vec::new();
  if let Ok(home) = std::env::var("HOME") {
    let h = std::path::PathBuf::from(home);
    search_roots.push(h.join(".local/share/com.crystalwarden.journeyman/toolchains/rust-book").join(triple));
    search_roots.push(h.join("Library/Application Support/com.crystalwarden.journeyman/toolchains/rust-book").join(triple));
  }
  search_roots.push(base.join("toolchains/rust-book").join(triple));
  search_roots.push(base.join("../public/packs/rust-book").join(triple));

  let (binary_bin, toolchain_root) = resolve_toolchain_in_roots(&search_roots, "rustc");
  let spec = rust_toolchain_spec();
  if !binary_bin.exists() {
    eprintln!("[skip] rust-book toolchain not placed at {}", binary_bin.display());
    return;
  }
  let ws = unique_dir("ch01_hello_world_e2e");
  let sub = ws.join("projects/hello_world");
  std::fs::create_dir_all(&sub).unwrap();
  std::fs::write(sub.join("main.rs"), "fn main() {\n    println!(\"Hello, world!\");\n}\n").unwrap();

  // 1. Run rustc main.rs in projects/hello_world
  let res = crate::execution::runner::run_toolchain_in(
    &ws,
    &binary_bin,
    toolchain_root.clone(),
    &spec,
    "rustc",
    Some(vec!["main.rs".into()]),
    None,
    Some("projects/hello_world"),
  ).unwrap();
  assert!(res.success, "rustc main.rs in projects/hello_world must succeed:\n{}\n{}", res.stdout, res.stderr);

  let exe_name = if cfg!(windows) { "main.exe" } else { "main" };
  let exe_path = sub.join(exe_name);
  assert!(exe_path.exists(), "executable main must exist at {}", exe_path.display());

  // 2. Run ./main in projects/hello_world
  let profile = sandbox::SandboxProfile::detect(toolchain_root.as_deref());
  let limits = sandbox::ResourceLimits::default();
  let cmd = sandbox::wrap_with_bwrap_in(&exe_path, &[], &ws, &[], &profile.extra_ro_paths, &limits, Some(&sub));
  let out = sandbox::run_sandboxed_command_with(cmd, &limits, MAX_OUTPUT_BYTES).unwrap();
  assert!(out.success, "./main execution in projects/hello_world must succeed:\n{}\n{}", out.stdout, out.stderr);
  assert!(out.stdout.contains("Hello, world!"), "stdout must contain 'Hello, world!', got:\n{}", out.stdout);

  println!("RUST BOOK CH01 E2E OUTPUT:\n{}", out.stdout);
  let _ = std::fs::remove_dir_all(&ws);
}

#[test]
fn bundled_toolchain_does_not_silently_fallback_to_host() {
  let empty = tempfile::tempdir().unwrap();
  let roots = vec![empty.path().join("toolchain").join("nope")];

  // Pack declares "fulfill": "bundled" (allow_host_fallback = false).
  // When no bin/cargo exists in roots, root must resolve to None rather than returning host cargo.
  let (bin, root) = resolve_toolchain_root(&roots, "cargo", true, false);
  assert_eq!(bin, std::path::PathBuf::from("cargo"));
  assert!(root.is_none(), "bundled toolchain without binaries must resolve to root: None");
}

#[test]
fn host_toolchain_allows_host_fallback() {
  let empty = tempfile::tempdir().unwrap();
  let roots = vec![empty.path().to_path_buf()];

  // Pack declares "fulfill": "host" (allow_host_fallback = true).
  let (_bin, root) = resolve_toolchain_root(&roots, "cargo", true, true);
  assert_eq!(root.as_deref(), Some(empty.path()));
}

#[test]
fn resolver_falls_back_to_host_binary_when_no_root_is_bundled() {
  // The packaged-app case: none of the search roots hold `bin/cargo` (a signed .app ships no
  // toolchain in its read-only resource dir, and the writable cache has not been populated). The
  // resolver must fall back to the host binary on PATH — `(cargo, None)`.
  let empty = tempfile::tempdir().unwrap();
  let roots = vec![
    empty.path().join("toolchain").join("nope"),
    std::path::PathBuf::from("src-tauri").join("toolchain").join("nope"),
  ];
  let (bin, root) = resolve_toolchain_in_roots(&roots, "cargo");
  assert_eq!(bin, std::path::PathBuf::from("cargo"), "must be the bare host binary");
  assert!(root.is_none(), "host fallback carries no bundle root");
}

#[test]
fn resolver_prefers_a_bundled_toolchain_over_the_host_and_honors_order() {
  // #34: once the pack's toolchain is placed into the writable cache (the FIRST root), the resolver
  // returns THAT binary rather than falling through to host cargo — the pack, not the host, is the
  // provider. Ordering is authoritative: an earlier root wins even if a later one also matches.
  let cache = tempfile::tempdir().unwrap();
  let dev = tempfile::tempdir().unwrap();
  plant_bin(cache.path(), "cargo");
  plant_bin(dev.path(), "cargo");
  let roots = vec![cache.path().to_path_buf(), dev.path().to_path_buf()];
  let (bin, root) = resolve_toolchain_in_roots(&roots, "cargo");
  assert_eq!(bin, cache.path().join("bin").join(exe("cargo")), "the first bundled root wins");
  assert_eq!(root.as_deref(), Some(cache.path()));
}

#[test]
fn scoped_resolver_keeps_each_pack_in_its_own_toolchain() {
  // The active pack's own root, a legacy shared root holding ANOTHER pack's files.
  let own = tempfile::tempdir().unwrap();
  let other_pack_files = tempfile::tempdir().unwrap();
  std::fs::create_dir_all(other_pack_files.path().join("site-packages")).unwrap();
  let scoped = vec![own.path().join("aarch64"), own.path().to_path_buf()];
  let all: Vec<_> = scoped.iter().cloned().chain([other_pack_files.path().to_path_buf()]).collect();

  // No bundled binary anywhere: the directory fallback is the active pack's own, never the other's.
  let (_bin, root) = resolve_toolchain_root_scoped(&all, &scoped, "cargo", true, true);
  assert_eq!(root.as_deref(), Some(own.path()), "fell back into another pack's toolchain");

  // A real bundled binary in a legacy root still resolves (pre-namespacing installs migrate).
  let legacy = tempfile::tempdir().unwrap();
  plant_bin(legacy.path(), "cargo");
  let all2: Vec<_> = scoped.iter().cloned().chain([legacy.path().to_path_buf()]).collect();
  let (bin, root) = resolve_toolchain_root_scoped(&all2, &scoped, "cargo", true, true);
  assert_eq!(root.as_deref(), Some(legacy.path()));
  assert_eq!(bin, legacy.path().join("bin").join(exe("cargo")));

  // When the pack's own toolchain exists it wins over the legacy one (own roots come first).
  plant_bin(own.path(), "cargo");
  let (_bin, root) = resolve_toolchain_root_scoped(&all2, &scoped, "cargo", true, true);
  assert_eq!(root.as_deref(), Some(own.path()));
}

#[test]
fn resolver_handles_host_fulfillment_with_bundled_library_directory() {
  // (a) A bundled bin/<binary> still wins with its per-triple root.
  let triple_dir = tempfile::tempdir().unwrap();
  plant_bin(triple_dir.path(), "python3");
  let flat_dir = tempfile::tempdir().unwrap();
  let roots_a = vec![triple_dir.path().to_path_buf(), flat_dir.path().to_path_buf()];

  let (bin_a, root_a) = resolve_toolchain_root(&roots_a, "python3", true, true);
  assert_eq!(bin_a, triple_dir.path().join("bin").join(exe("python3")));
  assert_eq!(root_a.as_deref(), Some(triple_dir.path()));

  // (b) When no bin/<binary> exists but a root directory exists, host binary is returned WITH that directory as root.
  let flat_only_dir = tempfile::tempdir().unwrap();
  let non_existent = tempfile::tempdir().unwrap().path().join("nope");
  let roots_b = vec![non_existent, flat_only_dir.path().to_path_buf()];

  let (bin_b, root_b) = resolve_toolchain_root(&roots_b, "python3", true, true);
  if cfg!(windows) {
    // resolve_host_binary: a real interpreter on PATH (python3, or its python fallback), or the bare
    // name when none is installed — never a Microsoft Store execution alias.
    let stem = bin_b.file_stem().and_then(|f| f.to_str()).unwrap_or("").to_string();
    assert!(stem == "python3" || stem == "python", "host fallback resolved to {bin_b:?}");
  } else if cfg!(all(feature = "app-store", target_os = "macos"))
    && std::path::Path::new("/Library/Developer/CommandLineTools/usr/bin/python3").is_file()
  {
    // The Mac App Store build runs under the App Sandbox, where the `/usr/bin/python3` shim refuses to run,
    // so a host-fulfilled interpreter resolves to the Command Line Tools' own (see `resolve_host_binary`).
    assert_eq!(bin_b, std::path::PathBuf::from("/Library/Developer/CommandLineTools/usr/bin/python3"));
  } else {
    assert_eq!(bin_b, std::path::PathBuf::from("python3"));
  }
  assert_eq!(root_b.as_deref(), Some(flat_only_dir.path()));
}

#[test]
fn host_bundle_root_is_the_dir_whose_declared_binds_exist() {
  // A fulfill:host python toolchain (PrismPath): no bin/python3, but a `run` spec that reaches its
  // vendored package through ${root}/site-packages. The root must resolve to the dir that actually
  // holds site-packages — not merely the first directory that exists — so PYTHONPATH is real.
  let spec: toolchain::Toolchain = serde_json::from_str(
    r#"{
      "kind": "python",
      "binary": "python3",
      "fulfill": "host",
      "run": { "ro_binds": ["${root}/site-packages"] }
    }"#,
  )
  .unwrap();

  let wrong = tempfile::tempdir().unwrap(); // exists, but no site-packages
  let right = tempfile::tempdir().unwrap();
  std::fs::create_dir_all(right.path().join("site-packages").join("prismpath")).unwrap();
  let missing = right.path().join("nope");

  // `wrong` comes first and exists, but lacks the bind — the resolver must skip it for `right`.
  let roots = vec![
    missing,
    wrong.path().to_path_buf(),
    right.path().to_path_buf(),
  ];
  assert_eq!(
    resolve_host_bundle_root(&roots, &spec).as_deref(),
    Some(right.path()),
  );

  // A toolchain with no ${root} binds asks for no bundle root.
  let bare: toolchain::Toolchain =
    serde_json::from_str(r#"{ "kind": "none" }"#).unwrap();
  assert!(resolve_host_bundle_root(&roots, &bare).is_none());
}

#[test]
fn find_first_existing_dir_returns_first_matching_directory() {
  let empty = tempfile::tempdir().unwrap();
  let non_existent = empty.path().join("nope");
  let existing = tempfile::tempdir().unwrap();
  let roots = vec![non_existent, existing.path().to_path_buf()];
  assert_eq!(find_first_existing_dir(&roots).as_deref(), Some(existing.path()));
}

#[test]
fn copy_dir_all_promotes_a_toolchain_tree_keeping_the_executable_bit() {
  // The automatic-placement copy: a nested tree lands intact and `bin/cargo` stays executable, so
  // the promoted cache is actually runnable rather than a pile of non-exec bytes.
  let src = tempfile::tempdir().unwrap();
  std::fs::create_dir_all(src.path().join("bin")).unwrap();
  std::fs::create_dir_all(src.path().join("lib").join("rustlib")).unwrap();
  std::fs::write(src.path().join("bin").join(exe("cargo")), b"#!/bin/sh\n").unwrap();
  std::fs::write(src.path().join("lib").join("rustlib").join("marker"), b"x").unwrap();
  #[cfg(unix)]
  {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(
      src.path().join("bin").join(exe("cargo")),
      std::fs::Permissions::from_mode(0o755),
    )
    .unwrap();
  }

  let dst = tempfile::tempdir().unwrap();
  let into = dst.path().join("toolchain");
  copy_dir_all(src.path(), &into).unwrap();

  assert!(into.join("bin").join(exe("cargo")).exists());
  assert!(into.join("lib").join("rustlib").join("marker").exists());
  #[cfg(unix)]
  {
    use std::os::unix::fs::PermissionsExt;
    let mode = std::fs::metadata(into.join("bin").join(exe("cargo"))).unwrap().permissions().mode();
    assert_ne!(mode & 0o111, 0, "the copied cargo must remain executable");
  }
}

#[test]
fn placement_promotes_the_pack_toolchain_into_an_empty_cache_once() {
  // #34 automatic placement, end to end over plain dirs: an empty cache is populated from the first
  // source that carries the toolchain, the copy is real (bin present), it reports the source it
  // used, and a second call is a no-op (idempotent) that does not re-copy.
  let src = tempfile::tempdir().unwrap();
  std::fs::create_dir_all(src.path().join("bin")).unwrap();
  std::fs::write(src.path().join("bin").join(exe("cargo")), b"#!/bin/sh\n").unwrap();
  let cache_parent = tempfile::tempdir().unwrap();
  let cache_root = cache_parent.path().join("toolchain").join("some-triple");
  let sources = vec![src.path().to_path_buf()];

  let placed = place_toolchain_into_cache(&cache_root, &sources, &exe("cargo")).unwrap();
  assert_eq!(placed.as_deref(), Some(src.path()), "reports the source it promoted from");
  assert!(cache_root.join(BUNDLE_SYSROOT_SUBDIR).join("bin").join(exe("cargo")).exists(), "the cache is now runnable");

  // Idempotent: a populated cache short-circuits without touching it.
  let again = place_toolchain_into_cache(&cache_root, &sources, &exe("cargo")).unwrap();
  assert_eq!(again, None, "a second call places nothing");
}

#[test]
fn placement_replaces_a_copy_whose_stamp_differs_from_the_source() {
  // A pack that adds a wheel to its toolchain writes a new stamp; the installed copy, placed before, is replaced.
  // The same stamp, or none, leaves the copy alone.
  let src = tempfile::tempdir().unwrap();
  std::fs::create_dir_all(src.path().join("bin")).unwrap();
  std::fs::write(src.path().join("bin").join(exe("python")), b"#!/bin/sh\n").unwrap();
  std::fs::write(src.path().join(TOOLCHAIN_STAMP), b"cpython-3.14.8 otel-1.45.1\n").unwrap();
  let cache_parent = tempfile::tempdir().unwrap();
  let cache_root = cache_parent.path().join("toolchains").join("python").join("some-triple");
  let sources = vec![src.path().to_path_buf()];

  assert!(place_toolchain_into_cache(&cache_root, &sources, &exe("python")).unwrap().is_some());
  assert_eq!(place_toolchain_into_cache(&cache_root, &sources, &exe("python")).unwrap(), None, "same stamp: kept");

  std::fs::create_dir_all(src.path().join("lib")).unwrap();
  std::fs::write(src.path().join("lib").join("new_wheel.py"), b"x = 1\n").unwrap();
  std::fs::write(src.path().join(TOOLCHAIN_STAMP), b"cpython-3.14.8 otel-1.45.1 graphql-3.2\n").unwrap();
  assert!(place_toolchain_into_cache(&cache_root, &sources, &exe("python")).unwrap().is_some(), "a new stamp: replaced");
  let placed = cache_root.join(BUNDLE_SYSROOT_SUBDIR);
  assert!(placed.join("lib").join("new_wheel.py").exists(), "the copy holds what the pack added");
  assert_eq!(std::fs::read(placed.join(TOOLCHAIN_STAMP)).unwrap(), b"cpython-3.14.8 otel-1.45.1 graphql-3.2\n");
}

#[test]
fn placement_is_a_noop_when_no_source_carries_the_toolchain() {
  // The bare-shell / not-yet-delivered case: nothing to place, so the cache stays absent and
  // resolution falls back to the host binary rather than half-creating a cache.
  let cache_parent = tempfile::tempdir().unwrap();
  let cache_root = cache_parent.path().join("toolchain").join("some-triple");
  let empty_src = tempfile::tempdir().unwrap(); // has no bin/cargo
  let placed =
    place_toolchain_into_cache(&cache_root, &[empty_src.path().to_path_buf()], "cargo").unwrap();
  assert_eq!(placed, None);
  assert!(!cache_root.exists(), "no partial cache is left behind");
}

#[test]
fn a_migrated_legacy_toolchain_cache_is_removed_only_when_the_new_cache_is_complete() {
  let base = crate::test_support::unique_dir("legacy_cache");
  let legacy = base.join("toolchain");
  let cache = base.join("toolchains").join("rust-book");
  let bin = cache.join("aarch64-apple-darwin").join("bin").join("cargo");
  std::fs::create_dir_all(legacy.join("aarch64-apple-darwin")).unwrap();

  // The new cache has the binary but not its vendored sources yet: the legacy copy is still the fallback.
  std::fs::create_dir_all(bin.parent().unwrap()).unwrap();
  std::fs::write(&bin, "").unwrap();
  super::resolver::remove_migrated_legacy_cache(&legacy, &cache, &bin);
  assert!(legacy.exists(), "kept while the new cache has no vendored sources");

  // Complete: the legacy copy goes.
  std::fs::create_dir_all(cache.join("vendor")).unwrap();
  super::resolver::remove_migrated_legacy_cache(&legacy, &cache, &bin);
  assert!(!legacy.exists(), "removed once the pack's cache is complete");

  // A cache that is itself the legacy directory is never removed.
  std::fs::create_dir_all(cache.join("vendor")).unwrap();
  super::resolver::remove_migrated_legacy_cache(&cache, &cache, &bin);
  assert!(cache.exists());
  let _ = std::fs::remove_dir_all(&base);
}

#[test]
fn the_dev_mirror_is_found_from_the_checkout_in_debug_and_qa_builds_only() {
  // A QA build started outside the checkout still finds what `pack:place` mirrored into src-tauri/toolchains/<pack>.
  assert_eq!(dev_checkout_base().is_some(), cfg!(any(debug_assertions, feature = "qa-bridge")));
  let base = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"));
  let roots = scoped_roots_under(std::slice::from_ref(&base), "python", "aarch64-unknown-linux-gnu");
  assert_eq!(roots[0], base.join("toolchains/python/aarch64-unknown-linux-gnu"));
  assert_eq!(roots[1], base.join("toolchains/python"));
  if let Some(dev) = dev_checkout_base() {
    assert_eq!(dev, base);
  }
}

#[test]
fn a_verbatim_windows_root_is_substituted_as_a_plain_path() {
  use super::resolver::{plain_path, resolve_placeholders};
  assert_eq!(plain_path(r"\\?\C:\Users\a\sysroot"), r"C:\Users\a\sysroot");
  assert_eq!(plain_path(r"\\?\UNC\server\share\x"), r"\\server\share\x");
  assert_eq!(plain_path("/home/a/sysroot"), "/home/a/sysroot");
  assert_eq!(plain_path(r"C:\Users\a"), r"C:\Users\a");
  assert_eq!(plain_path(r"\\?\Volume{abc}\x"), r"\\?\Volume{abc}\x");
  let root = std::path::PathBuf::from(r"\\?\C:\Users\a\sysroot");
  let ws = std::path::PathBuf::from(r"C:\ws");
  assert_eq!(resolve_placeholders("${root}/bin/rustc", Some(&root), None, &ws).as_deref(),
             Some(r"C:\Users\a\sysroot/bin/rustc"));
}
