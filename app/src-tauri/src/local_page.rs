//! The Browser tab's pages on Windows, fetched through the cage (`jmlocal` URI scheme).
//!
//! A learner's server runs inside the Windows execution cage (wincage: an AppContainer). Windows keeps processes
//! outside a container off its loopback, so the Browser tab, which lives in the app's webview, cannot reach that
//! server directly (measured 2026-10-16: the request times out). Processes inside the container reach one another,
//! so the page is fetched from inside: the app runs `wincage … -- wincage.exe --fetch <url>`, in the same container,
//! and serves the response it prints to the webview.
//!
//! URLs: `http://jmlocal.localhost/<port>/<path>` (Tauri's form for a custom scheme on Windows). A page's own links
//! to `/other` arrive without the port; it is taken from the page that asked (the Referer). Only 127.0.0.1 is
//! fetched; the request is GET only.
// Registered on Windows only; elsewhere the pure parts are exercised by the tests below.
#![cfg_attr(not(windows), allow(dead_code))]

/// The custom URI scheme the Browser tab uses on Windows.
pub const LOCAL_PAGE_SCHEME: &str = "jmlocal";

/// The port a `jmlocal` path or Referer names: the first path segment, when it is a port number.
fn port_of(path: &str) -> Option<(u16, String)> {
  let rest = path.strip_prefix('/')?;
  let (first, tail) = rest.split_once('/').unwrap_or((rest, ""));
  let port: u16 = first.parse().ok().filter(|p| *p > 0)?;
  Some((port, format!("/{tail}")))
}

/// The learner's URL a `jmlocal` request names: `/7871/a?b` is `http://127.0.0.1:7871/a?b`. A path with no port
/// (a page's own absolute link) takes the port of the page that asked for it, from its Referer.
pub fn target_url(path_and_query: &str, referer: Option<&str>) -> Option<String> {
  if let Some((port, rest)) = port_of(path_and_query) {
    return Some(format!("http://127.0.0.1:{port}{rest}"));
  }
  let referer_path = referer?.split_once("://")?.1.split_once('/').map(|(_, p)| format!("/{p}"))?;
  let (port, _) = port_of(&referer_path)?;
  Some(format!("http://127.0.0.1:{port}{path_and_query}"))
}

/// A redirect's Location, as a `jmlocal` path: `http://127.0.0.1:7871/x` (or localhost) becomes `/7871/x`; a
/// relative location stays as it is.
pub fn local_location(location: &str) -> String {
  for prefix in ["http://127.0.0.1:", "http://localhost:"] {
    if let Some(rest) = location.strip_prefix(prefix) {
      return format!("/{rest}");
    }
  }
  location.to_string()
}

/// An HTTP/1.x response, read from the raw bytes `wincage --fetch` prints: status, headers, body (de-chunked).
#[derive(Debug, PartialEq)]
pub struct Response {
  pub status: u16,
  pub headers: Vec<(String, String)>,
  pub body: Vec<u8>,
}

impl Response {
  pub fn header(&self, name: &str) -> Option<&str> {
    self.headers.iter().find(|(k, _)| k.eq_ignore_ascii_case(name)).map(|(_, v)| v.as_str())
  }
}

fn dechunk(mut data: &[u8]) -> Option<Vec<u8>> {
  let mut out = Vec::new();
  loop {
    let line_end = data.windows(2).position(|w| w == b"\r\n")?;
    let size_text = std::str::from_utf8(&data[..line_end]).ok()?;
    let size = usize::from_str_radix(size_text.split(';').next()?.trim(), 16).ok()?;
    data = &data[line_end + 2..];
    if size == 0 {
      return Some(out);
    }
    out.extend_from_slice(data.get(..size)?);
    data = data.get(size + 2..)?;
  }
}

pub fn parse_response(raw: &[u8]) -> Option<Response> {
  let split = raw.windows(4).position(|w| w == b"\r\n\r\n")?;
  let head = std::str::from_utf8(&raw[..split]).ok()?;
  let mut lines = head.split("\r\n");
  let status: u16 = lines.next()?.split_whitespace().nth(1)?.parse().ok()?;
  let headers: Vec<(String, String)> = lines
    .filter_map(|l| l.split_once(':').map(|(k, v)| (k.trim().to_string(), v.trim().to_string())))
    .collect();
  let mut body = raw[split + 4..].to_vec();
  let chunked = headers
    .iter()
    .any(|(k, v)| k.eq_ignore_ascii_case("transfer-encoding") && v.to_ascii_lowercase().contains("chunked"));
  if chunked {
    body = dechunk(&body)?;
  }
  Some(Response { status, headers, body })
}

/// The policy every page the Browser tab shows through this scheme carries. A learner's page runs in the webview, which
/// no sandbox confines: without it the page's scripts (written by the learner's program, which the cage keeps off the
/// network) could send what the program wrote into the page to any host, or ask another server on this computer for
/// something, because the webview has the network the cage withholds. `'self'` is this scheme, so the page still
/// loads its own styles, scripts and images and still talks to its own server (and the other learner servers) through
/// the cage; inline code and `eval` stay allowed, since lesson pages are small hand-written ones.
pub const LEARNER_PAGE_CSP: &str =
  "default-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob:; connect-src 'self'; form-action 'self'; base-uri 'self'";

fn respond(status: u16, content_type: &str, body: Vec<u8>, location: Option<String>) -> tauri::http::Response<Vec<u8>> {
  let mut b = tauri::http::Response::builder()
    .status(status)
    .header("Content-Type", content_type)
    .header("Cache-Control", "no-store")
    .header("Content-Security-Policy", LEARNER_PAGE_CSP);
  if let Some(loc) = location {
    b = b.header("Location", loc);
  }
  b.body(body).unwrap_or_else(|_| tauri::http::Response::new(Vec::new()))
}

/// A page that says why there is nothing to show, in the Browser tab itself.
fn explain(status: u16, url: &str, why: &str) -> tauri::http::Response<Vec<u8>> {
  respond(status, "text/html; charset=utf-8", explain_html(url, why).into_bytes(), None)
}

/// The words in `s` that HTML would read as markup, written as text. The address is whatever the Browser tab asked for,
/// so it is never put in a page as it is.
fn html_escape(s: &str) -> String {
  s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;").replace('\'', "&#39;")
}

/// `why` is markup the app wrote itself and is kept as it is; the address is escaped.
fn explain_html(url: &str, why: &str) -> String {
  let url = html_escape(url);
  format!(
    "<!doctype html><meta charset=utf-8><title>Nothing at {url}</title>\
     <body style=\"font-family:system-ui;padding:16px\"><h1>Nothing at {url}</h1><p>{why}</p>"
  )
}

/// Fetch `url` from inside the cage: wincage runs itself in its fetch mode as the caged program.
#[cfg(windows)]
fn fetch_through_cage(app: &tauri::AppHandle, url: &str) -> Result<Vec<u8>, String> {
  use std::io::Read;
  let wincage = crate::sandbox::find_wincage().ok_or("the Windows sandbox (wincage.exe) is not installed beside the app")?;
  let ws = crate::workspace::get_workspace_dir(app)?;
  let limits = crate::sandbox::ResourceLimits { wall_secs: 15, cpu_secs: 10, address_space_mb: 256, file_mb: 16, ..Default::default() };
  let mut cmd = crate::sandbox::wrap_sandboxed_command_in(
    &wincage, &["--fetch".to_string(), url.to_string()], &ws, &[], &[], &limits, false, None,
  );
  cmd.stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped());
  let mut child = cmd.spawn().map_err(|e| format!("could not start the fetch: {e}"))?;
  let mut out = Vec::new();
  child.stdout.take().ok_or("no output")?.read_to_end(&mut out).map_err(|e| e.to_string())?;
  let mut err = String::new();
  if let Some(mut e) = child.stderr.take() {
    let _ = e.read_to_string(&mut err);
  }
  let status = child.wait().map_err(|e| e.to_string())?;
  if !status.success() {
    return Err(err.trim().trim_start_matches("wincage --fetch: ").to_string());
  }
  Ok(out)
}

#[cfg(not(windows))]
fn fetch_through_cage(_app: &tauri::AppHandle, _url: &str) -> Result<Vec<u8>, String> {
  Err("pages are fetched through the cage on Windows only".into())
}

/// The `jmlocal` protocol handler (registered on Windows in `lib.rs`).
pub fn serve(app: &tauri::AppHandle, request: &tauri::http::Request<Vec<u8>>) -> tauri::http::Response<Vec<u8>> {
  if request.method() != tauri::http::Method::GET {
    return respond(405, "text/plain", b"the Browser tab fetches pages with GET only".to_vec(), None);
  }
  let path = request.uri().path_and_query().map(|p| p.as_str()).unwrap_or("/");
  let referer = request.headers().get("referer").and_then(|v| v.to_str().ok());
  let Some(url) = target_url(path, referer) else {
    return explain(400, path, "The address names no port. Open a page as http://127.0.0.1:&lt;port&gt;/.");
  };
  match fetch_through_cage(app, &url) {
    Ok(raw) => match parse_response(&raw) {
      Some(r) => {
        let ty = r.header("content-type").unwrap_or("application/octet-stream").to_string();
        let location = r.header("location").map(local_location);
        respond(r.status, &ty, r.body, location)
      }
      None => explain(502, &url, "The server answered, but not with an HTTP response."),
    },
    Err(why) => explain(502, &url, &format!("No page came back: {}. Is your server running in the terminal?", html_escape(&why))),
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn a_path_names_its_port_and_a_bare_path_takes_the_referers() {
    assert_eq!(target_url("/7871/a/b?c=1", None).as_deref(), Some("http://127.0.0.1:7871/a/b?c=1"));
    assert_eq!(target_url("/7871", None).as_deref(), Some("http://127.0.0.1:7871/"));
    assert_eq!(target_url("/style.css", Some("http://jmlocal.localhost/7871/index.html")).as_deref(),
               Some("http://127.0.0.1:7871/style.css"));
    assert_eq!(target_url("/api/x", Some("jmlocal://localhost/8000/")).as_deref(), Some("http://127.0.0.1:8000/api/x"));
    assert_eq!(target_url("/style.css", None), None);
    assert_eq!(target_url("/0/x", None), None);
  }

  /// The page that says nothing came back names the address asked for, which a page in the tab can choose.
  #[test]
  fn the_explanation_page_never_carries_the_address_as_markup() {
    let html = explain_html("/7871/\"><script>alert(1)</script>", "why");
    assert!(!html.contains("<script>"), "{html}");
    assert!(html.contains("&lt;script&gt;") && html.contains("&quot;"), "{html}");
    assert!(html.contains("<p>why</p>"));
  }

  /// A learner page shown through the scheme may reach only the scheme itself: not the internet, not another server on
  /// this computer (the mentor's model server, a database), which the webview, outside every sandbox, could otherwise.
  #[test]
  fn a_learner_page_may_reach_only_its_own_servers() {
    let r = respond(200, "text/html", b"<p>hi</p>".to_vec(), None);
    let csp = r.headers().get("content-security-policy").and_then(|v| v.to_str().ok()).unwrap_or_default();
    assert!(csp.contains("default-src 'self'") && csp.contains("connect-src 'self'") && csp.contains("form-action 'self'"), "{csp}");
    assert!(!csp.contains("http:") && !csp.contains("https:") && !csp.contains('*'), "no host beyond the scheme: {csp}");
    let e = explain(502, "http://127.0.0.1:7871/", "down");
    assert!(e.headers().get("content-security-policy").is_some());
  }

  #[test]
  fn a_redirect_stays_in_the_browser_tab() {
    assert_eq!(local_location("http://127.0.0.1:7871/next"), "/7871/next");
    assert_eq!(local_location("http://localhost:7871/"), "/7871/");
    assert_eq!(local_location("/relative"), "/relative");
  }

  #[test]
  fn reads_plain_and_chunked_responses() {
    let plain = parse_response(b"HTTP/1.0 200 OK\r\nContent-Type: text/html\r\nContent-Length: 2\r\n\r\nhi").unwrap();
    assert_eq!((plain.status, plain.header("content-type"), plain.body.as_slice()), (200, Some("text/html"), &b"hi"[..]));
    let chunked = parse_response(b"HTTP/1.1 404 Not Found\r\nTransfer-Encoding: chunked\r\n\r\n4\r\nnot \r\n5\r\nfound\r\n0\r\n\r\n").unwrap();
    assert_eq!((chunked.status, chunked.body.as_slice()), (404, &b"not found"[..]));
    assert_eq!(parse_response(b"garbage"), None);
  }
}
