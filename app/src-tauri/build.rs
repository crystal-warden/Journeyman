#[path = "build_pack_key.rs"]
mod build_pack_key;

fn main() {
  warn_if_release_without_pack_pubkey();
  // The Secure Enclave device key (enclave/enclave.swift) is compiled in on macOS only.
  if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
    build_enclave();
  }
  // tauri_build embeds the Windows application manifest in the app's own executable only, so a unit-test executable has
  // none, and without common controls version 6 the loader fails it (0xC0000139, "DefSubclassProc" not found in
  // comctl32) once a dependency such as the updater's dialog imports it. The dependency is asked of the linker, which
  // writes it to a `.exe.manifest` beside the test executable, where the loader reads it; the app's embedded manifest
  // (the same dependency) wins over that file, so the shipped executable is unchanged. (`/MANIFEST:EMBED` here would
  // clash with the embedded one, and `rustc-link-arg-tests` does not reach a library's own unit tests.)
  if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") && std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc") {
    println!(
      "cargo:rustc-link-arg=/MANIFESTDEPENDENCY:type='win32' name='Microsoft.Windows.Common-Controls' version='6.0.0.0' processorArchitecture='*' publicKeyToken='6595b64144ccf1df' language='*'"
    );
  }
  tauri_build::build()
}

/// Compile enclave/enclave.swift into a static library and link it with the Swift runtime and CryptoKit.
fn build_enclave() {
  use std::path::PathBuf;
  use std::process::Command;
  println!("cargo:rerun-if-changed=enclave/enclave.swift");
  let out = PathBuf::from(std::env::var("OUT_DIR").expect("OUT_DIR"));
  let target = std::env::var("TARGET").expect("TARGET");
  let arch = if target.starts_with("aarch64") { "arm64" } else { "x86_64" };
  let swift_target = format!("{arch}-apple-macosx11.0");
  let lib = out.join("libjm_enclave.a");
  let status = Command::new("swiftc")
    .args(["-emit-library", "-static", "-parse-as-library", "-O", "-module-name", "JmEnclave", "-target", &swift_target])
    .arg("enclave/enclave.swift")
    .arg("-o")
    .arg(&lib)
    .status()
    .expect("swiftc is needed to build the Secure Enclave key on macOS (Xcode or the Command Line Tools)");
  assert!(status.success(), "swiftc failed to build enclave/enclave.swift");
  println!("cargo:rustc-link-search=native={}", out.display());
  println!("cargo:rustc-link-lib=static=jm_enclave");
  for framework in ["CryptoKit", "Foundation", "Security"] {
    println!("cargo:rustc-link-lib=framework={framework}");
  }
  // The Swift runtime's link stubs: the paths swiftc itself reports for this target.
  let info = Command::new("swiftc").args(["-print-target-info", "-target", &swift_target]).output().expect("swiftc -print-target-info");
  let text = String::from_utf8_lossy(&info.stdout);
  if let Some(start) = text.find("\"runtimeLibraryPaths\"") {
    let rest = &text[start..];
    let list = &rest[rest.find('[').unwrap_or(0)..rest.find(']').unwrap_or(0)];
    for path in list.split('"').skip(1).step_by(2) {
      println!("cargo:rustc-link-search=native={path}");
    }
  }
  println!("cargo:rustc-link-search=native=/usr/lib/swift");
}

/// A release build compiles in the pack verification key from `JOURNEYMAN_PACK_PUBKEY` when it is set, else from the
/// committed `pack-pubkey.txt` (build_pack_key.rs). Without a valid key it compiles, then refuses every pack install at
/// run time, so say so at build time. Only a warning: CI and the tests build without the key. A debug build is left
/// alone, so it keeps trusting the developer's local key when the variable is unset.
fn warn_if_release_without_pack_pubkey() {
  println!("cargo:rerun-if-env-changed=JOURNEYMAN_PACK_PUBKEY");
  println!("cargo:rerun-if-changed={}", build_pack_key::KEY_FILE);
  if std::env::var("PROFILE").as_deref() != Ok("release") {
    return;
  }
  let env = std::env::var("JOURNEYMAN_PACK_PUBKEY").ok();
  let file = std::fs::read_to_string(build_pack_key::KEY_FILE).ok();
  let (key, source) = build_pack_key::resolve_release_key(env.as_deref(), file.as_deref());
  if source == build_pack_key::KeySource::File {
    // `option_env!("JOURNEYMAN_PACK_PUBKEY")` in pack/install.rs reads this.
    println!("cargo:rustc-env=JOURNEYMAN_PACK_PUBKEY={key}");
  }
  if !build_pack_key::well_formed(&key) {
    println!(
      "cargo:warning=JOURNEYMAN_PACK_PUBKEY is unset or is not 64 hex characters. This release build will compile, but it will refuse every pack install."
    );
  }
}
