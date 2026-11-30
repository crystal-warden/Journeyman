//! What the wincage integration tests share: the built cage, a program found on `PATH`, and a fresh workspace.

use std::path::PathBuf;

/// The built `wincage.exe`, which cargo hands to integration tests.
pub fn cage() -> &'static str {
    env!("CARGO_BIN_EXE_wincage")
}

/// The first `exe` found in a folder on `PATH`, if any.
pub fn find_on_path(exe: &str) -> Option<PathBuf> {
    std::env::var_os("PATH").and_then(|p| std::env::split_paths(&p).map(|d| d.join(exe)).find(|c| c.is_file()))
}

/// A new, empty workspace folder in the temp directory, named for the suite (`prefix`), the test (`name`) and this
/// process, so tests running side by side never share one.
pub fn workspace(prefix: &str, name: &str) -> PathBuf {
    let ws = std::env::temp_dir().join(format!("{}-{}-{}", prefix, name, std::process::id()));
    let _ = std::fs::remove_dir_all(&ws);
    std::fs::create_dir_all(&ws).expect("create workspace");
    ws
}
