//! Serves installed packs to the webview over the `jmpack` URI scheme.
//!
//! The installer (`install.rs`) extracts a pack into `<app data>/packs/<id>/` and lists it in
//! `<app data>/packs/index.json`. The webview's loader (`content/packLoader.ts`) reads packs by URL,
//! and the webview's own origin serves only what was built into the app (`/packs/...` from `dist`, the
//! developer's placed packs). Without this scheme an installed pack never reached the loader.
//!
//! URLs: `jmpack://localhost/<path>` on macOS and Linux, `http://jmpack.localhost/<path>` on Windows
//! (Tauri's convention for custom schemes; `convertFileSrc(path, "jmpack")` builds either). `<path>`
//! is `index.json` or `<pack id>/<file>`. Every request is checked before the disk is touched: the
//! id must be a valid pack id and the file a safe pack-relative path, and the resolved file must stay
//! inside the packs directory after symlinks are followed. Read-only, GET only, nothing else served.

use std::path::{Path, PathBuf};

/// The custom URI scheme installed packs are served under.
pub const PACK_SCHEME: &str = "jmpack";

/// Percent-decode a URL path. `None` for a malformed escape or bytes that are not UTF-8.
fn percent_decode(s: &str) -> Option<String> {
  let bytes = s.as_bytes();
  let mut out = Vec::with_capacity(bytes.len());
  let mut i = 0;
  while i < bytes.len() {
    if bytes[i] == b'%' {
      let hex = s.get(i + 1..i + 3)?;
      out.push(u8::from_str_radix(hex, 16).ok()?);
      i += 3;
    } else {
      out.push(bytes[i]);
      i += 1;
    }
  }
  String::from_utf8(out).ok()
}

/// The file a request path names under `packs_dir`, or `None` when it names nothing servable.
/// Pure path logic (no disk access), so the rule is testable on its own.
pub fn installed_pack_file(packs_dir: &Path, uri_path: &str) -> Option<PathBuf> {
  let decoded = percent_decode(uri_path.trim_start_matches('/'))?;
  if decoded == "index.json" {
    return Some(packs_dir.join("index.json"));
  }
  let (id, rest) = decoded.split_once('/')?;
  if !crate::workspace::valid_pack_id(id) {
    return None;
  }
  if !crate::toolchain::pack_rel_path_ok(rest) {
    return None;
  }
  Some(packs_dir.join(id).join(rest))
}

fn content_type(path: &Path) -> &'static str {
  match path.extension().and_then(|e| e.to_str()).unwrap_or("") {
    "json" => "application/json",
    "md" => "text/markdown; charset=utf-8",
    "html" | "htm" => "text/html; charset=utf-8",
    "txt" => "text/plain; charset=utf-8",
    "svg" => "image/svg+xml",
    "png" => "image/png",
    "jpg" | "jpeg" => "image/jpeg",
    "gif" => "image/gif",
    "webp" => "image/webp",
    _ => "application/octet-stream",
  }
}

/// Read a servable file: it must exist, be a regular file, and canonicalize to a path inside the
/// canonical packs directory (a symlink planted inside a pack cannot point out of it).
pub fn read_installed_pack_file(packs_dir: &Path, uri_path: &str) -> Result<(Vec<u8>, &'static str), u16> {
  let file = installed_pack_file(packs_dir, uri_path).ok_or(400u16)?;
  let root = std::fs::canonicalize(packs_dir).map_err(|_| 404u16)?;
  let real = std::fs::canonicalize(&file).map_err(|_| 404u16)?;
  if !real.starts_with(&root) || !real.is_file() {
    return Err(404);
  }
  let bytes = std::fs::read(&real).map_err(|_| 404u16)?;
  Ok((bytes, content_type(&real)))
}

fn respond(status: u16, content_type: &str, body: Vec<u8>) -> tauri::http::Response<Vec<u8>> {
  tauri::http::Response::builder()
    .status(status)
    .header("Content-Type", content_type)
    // The webview's own origin (tauri://localhost, http://tauri.localhost) fetches across schemes.
    .header("Access-Control-Allow-Origin", "*")
    .header("Cache-Control", "no-store")
    .body(body)
    .unwrap_or_else(|_| tauri::http::Response::new(Vec::new()))
}

/// The `jmpack` protocol handler, registered on the builder in `lib.rs`.
pub fn serve_installed_pack<R: tauri::Runtime>(
  ctx: tauri::UriSchemeContext<'_, R>,
  request: tauri::http::Request<Vec<u8>>,
) -> tauri::http::Response<Vec<u8>> {
  use tauri::Manager;
  if request.method() != tauri::http::Method::GET {
    return respond(405, "text/plain", b"method not allowed".to_vec());
  }
  let Ok(app_data) = ctx.app_handle().path().app_data_dir() else {
    return respond(404, "text/plain", b"no app data directory".to_vec());
  };
  match read_installed_pack_file(&app_data.join("packs"), request.uri().path()) {
    Ok((bytes, ty)) => respond(200, ty, bytes),
    Err(status) => respond(status, "text/plain", b"not found".to_vec()),
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn only_valid_ids_and_safe_paths_resolve() {
    let packs = Path::new("/data/packs");
    assert_eq!(installed_pack_file(packs, "/index.json"), Some(packs.join("index.json")));
    assert_eq!(
      installed_pack_file(packs, "/rust-book/lessons/ch01-01.md"),
      Some(packs.join("rust-book/lessons/ch01-01.md"))
    );
    assert_eq!(installed_pack_file(packs, "/rust%2Dbook/manifest.json"), Some(packs.join("rust-book/manifest.json")));
    for bad in [
      "/", "/rust-book", "/rust-book/", "/../etc/passwd", "/rust-book/../other/x", "/rust-book/%2E%2E/x",
      "/_hidden/x", "/.staging_extract_1/manifest.json", "/rust-book//x", "/rust-book/a%5Cb", "/rust-book/%ZZ",
      "/rust-book/C:/x",
    ] {
      assert_eq!(installed_pack_file(packs, bad), None, "{bad}");
    }
  }

  #[test]
  fn serves_files_inside_the_packs_dir_and_nothing_outside() {
    let temp = tempfile::TempDir::new().unwrap();
    let packs = temp.path().join("packs");
    std::fs::create_dir_all(packs.join("demo/lessons")).unwrap();
    std::fs::write(packs.join("demo/manifest.json"), "{}").unwrap();
    std::fs::write(packs.join("demo/lessons/a.md"), "# A").unwrap();
    std::fs::write(temp.path().join("secret.txt"), "no").unwrap();

    let (body, ty) = read_installed_pack_file(&packs, "/demo/manifest.json").unwrap();
    assert_eq!((body.as_slice(), ty), (b"{}".as_slice(), "application/json"));
    assert_eq!(read_installed_pack_file(&packs, "/demo/lessons/a.md").unwrap().0, b"# A");
    assert_eq!(read_installed_pack_file(&packs, "/demo/missing.json").unwrap_err(), 404);
    assert_eq!(read_installed_pack_file(&packs, "/demo/lessons").unwrap_err(), 404, "a directory is not served");

    #[cfg(unix)]
    {
      std::os::unix::fs::symlink(temp.path().join("secret.txt"), packs.join("demo/leak.txt")).unwrap();
      assert_eq!(read_installed_pack_file(&packs, "/demo/leak.txt").unwrap_err(), 404, "a symlink out is refused");
    }
  }
}
