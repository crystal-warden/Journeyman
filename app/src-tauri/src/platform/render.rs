//! Linux: how the window is drawn on a computer with no graphics device.
//!
//! WebKitGTK composites the page on the GPU through EGL. On a machine with no DRM render node (a virtual machine
//! without a virtual GPU, a remote desktop, a container with X) Mesa falls back to llvmpipe, which draws every frame
//! on the processor. Every blink of a text caret (the editor's every 0.6 s, the terminal input's) is a frame, and
//! the web process then held 14 to 19 percent of a core at rest, 24 to 26 percent for the whole window on the floor
//! VM (measured 2026-11-06). `WEBKIT_DISABLE_COMPOSITING_MODE=1` has WebKit paint without the compositor: the same
//! caret costs 0.5 percent. A machine that has a render node keeps its compositor, and a person who set the variable
//! themselves keeps their choice.

use std::path::Path;

/// Whether `dir` (normally `/dev/dri`) holds a render node: `renderD128` and so on. A card node alone (`card0`) is a
/// display device that applications are not meant to render through.
pub fn has_render_node(dir: &Path) -> bool {
  std::fs::read_dir(dir)
    .map(|entries| entries.flatten().any(|e| e.file_name().to_string_lossy().starts_with("renderD")))
    .unwrap_or(false)
}

/// Whether to turn the compositor off: no render node and the variable not already set (to anything, including `0`).
pub fn should_disable_compositing(render_node: bool, already_set: bool) -> bool {
  !render_node && !already_set
}

/// Set `WEBKIT_DISABLE_COMPOSITING_MODE=1` when the computer has no render node. Call at the top of `run()`, before
/// any other thread, GTK or WebKit call: WebKit reads the variable when it starts its web process. Returns whether it
/// was set.
pub fn prefer_cpu_compositing_without_gpu() -> bool {
  let set = should_disable_compositing(
    has_render_node(Path::new("/dev/dri")),
    std::env::var_os("WEBKIT_DISABLE_COMPOSITING_MODE").is_some(),
  );
  if set {
    // Edition 2021: set_var is safe, and `run()` calls this before it starts a thread.
    std::env::set_var("WEBKIT_DISABLE_COMPOSITING_MODE", "1");
    log::info!("No GPU render node: the window is painted without WebKit's compositor (WEBKIT_DISABLE_COMPOSITING_MODE=1).");
  }
  set
}

#[cfg(test)]
mod tests {
  use super::*;

  fn dir_with(tag: &str, names: &[&str]) -> std::path::PathBuf {
    let dir = crate::test_support::unique_dir(tag);
    for n in names {
      std::fs::write(dir.join(n), "").unwrap();
    }
    dir
  }

  #[test]
  fn only_a_render_node_counts_as_a_gpu() {
    let none = std::path::PathBuf::from("/nonexistent/dri-for-journeyman-tests");
    assert!(!has_render_node(&none), "no /dev/dri at all (the floor VM)");
    let card_only = dir_with("render_card", &["card0", "controlD64"]);
    assert!(!has_render_node(&card_only), "a display device alone is not a render node");
    let with_render = dir_with("render_node", &["card0", "renderD128"]);
    assert!(has_render_node(&with_render));
    let _ = std::fs::remove_dir_all(card_only);
    let _ = std::fs::remove_dir_all(with_render);
  }

  #[test]
  fn the_compositor_is_turned_off_only_without_a_render_node_and_only_if_the_person_did_not_choose() {
    assert!(should_disable_compositing(false, false));
    assert!(!should_disable_compositing(true, false), "a GPU keeps its compositor");
    assert!(!should_disable_compositing(false, true), "a value the person set stays, even 0");
    assert!(!should_disable_compositing(true, true));
  }

  /// The variable must be in the process's environment before the first webview exists, so `run()` sets it first,
  /// ahead of the reaper's fork, the cgroup switch and `tauri::Builder`.
  #[test]
  fn run_sets_it_before_anything_else_starts() {
    let source = include_str!("../lib.rs");
    let run = &source[source.find("pub fn run() {").unwrap()..];
    let at = run.find("prefer_cpu_compositing_without_gpu()").expect("run() must call it");
    for later in ["sandbox::lifetime::start()", "tauri::Builder::default()"] {
      assert!(at < run.find(later).unwrap(), "{later} comes before the compositor choice");
    }
    assert!(run[..at].contains("#[cfg(target_os = \"linux\")]"), "Linux only");
  }
}
