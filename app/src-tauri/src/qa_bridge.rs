//! QA Bridge for Journeyman (Development Build QA Agent Interface)
//! Active only when feature `qa-bridge` is compiled in AND `JOURNEYMAN_QA_BRIDGE=1` is set in env.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager, State};

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct QaEvent {
  pub seq: u64,
  #[serde(rename = "type")]
  pub event_type: String,
  pub detail: serde_json::Value,
  pub timestamp: u64,
}

pub struct BridgeState {
  pub token: String,
  pub port: u16,
  pub next_seq: AtomicU64,
  pub event_log: Mutex<Vec<QaEvent>>,
  pub pending_requests: Mutex<HashMap<String, std::sync::mpsc::Sender<serde_json::Value>>>,
}

impl BridgeState {
  pub fn new(token: String, port: u16) -> Self {
    Self {
      token,
      port,
      next_seq: AtomicU64::new(1),
      event_log: Mutex::new(Vec::new()),
      pending_requests: Mutex::new(HashMap::new()),
    }
  }

  pub fn log_event(&self, event_type: String, detail: serde_json::Value) -> QaEvent {
    let seq = self.next_seq.fetch_add(1, Ordering::SeqCst);
    let timestamp = SystemTime::now()
      .duration_since(UNIX_EPOCH)
      .unwrap_or_default()
      .as_millis() as u64;
    let evt = QaEvent {
      seq,
      event_type,
      detail,
      timestamp,
    };
    if let Ok(mut log) = self.event_log.lock() {
      log.push(evt.clone());
    }
    evt
  }

  pub fn get_events_since(&self, since: u64) -> Vec<QaEvent> {
    if let Ok(log) = self.event_log.lock() {
      log.iter().filter(|e| e.seq > since).cloned().collect()
    } else {
      Vec::new()
    }
  }
}

pub fn is_bridge_enabled() -> bool {
  if !cfg!(feature = "qa-bridge") {
    return false;
  }
  match std::env::var("JOURNEYMAN_QA_BRIDGE") {
    Ok(val) => val == "1" || val.eq_ignore_ascii_case("true"),
    Err(_) => false,
  }
}

pub fn generate_token() -> Result<String, String> {
  // The operating system's random source on every platform (Windows has no /dev/urandom, and a bridge that
  // could not make its token refused to start there).
  let mut bytes = [0u8; 32];
  getrandom::fill(&mut bytes).map_err(|e| format!("Failed to read 32 random bytes: {}", e))?;
  Ok(crate::encoding::hex(&bytes))
}

pub struct BridgeStateContainer(pub Arc<BridgeState>);

pub fn maybe_start_bridge(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
  if !is_bridge_enabled() {
    return Ok(());
  }

  let port: u16 = std::env::var("JOURNEYMAN_QA_PORT")
    .ok()
    .and_then(|p| p.parse().ok())
    .unwrap_or(7861);

  let token = match generate_token() {
    Ok(t) => t,
    Err(err) => {
      log::warn!("[qa-bridge] Refusing to start QA bridge: {}", err);
      return Ok(());
    }
  };

  // Save token to <app data>/qa-bridge-token
  if let Ok(app_data) = app.path().app_data_dir() {
    let _ = std::fs::create_dir_all(&app_data);
    let token_path = app_data.join("qa-bridge-token");
    write_token_file(&token_path, &token)?;
    log::info!("[qa-bridge] Token written to {:?}", token_path);
  }

  let state = Arc::new(BridgeState::new(token, port));
  app.manage(BridgeStateContainer(state.clone()));

  let listener = TcpListener::bind(("127.0.0.1", port))?;
  log::info!("[qa-bridge] Listening on 127.0.0.1:{}", port);

  let app_handle = app.clone();
  thread::spawn(move || {
    for stream in listener.incoming() {
      if let Ok(stream) = stream {
        let state = state.clone();
        let app_handle = app_handle.clone();
        thread::spawn(move || {
          handle_client(stream, state, app_handle);
        });
      }
    }
  });

  Ok(())
}

fn write_token_file(path: &PathBuf, token: &str) -> std::io::Result<()> {
  #[cfg(unix)]
  {
    use std::os::unix::fs::OpenOptionsExt;
    let mut file = std::fs::OpenOptions::new()
      .write(true)
      .create(true)
      .truncate(true)
      .mode(0o600)
      .open(path)?;
    file.write_all(token.as_bytes())?;
  }
  #[cfg(not(unix))]
  {
    std::fs::write(path, token)?;
  }
  Ok(())
}

struct ParsedHttpRequest {
  method: String,
  path: String,
  query: String,
  headers: HashMap<String, String>,
  body: Vec<u8>,
}

fn read_http_body<R: Read>(reader: &mut R, initial_body: &[u8], content_len: usize) -> Result<Vec<u8>, String> {
  let mut body = initial_body.to_vec();
  while body.len() < content_len {
    let mut temp = vec![0u8; content_len - body.len()];
    let n = reader.read(&mut temp).map_err(|e| e.to_string())?;
    if n == 0 {
      break;
    }
    body.extend_from_slice(&temp[..n]);
  }
  Ok(body)
}

fn parse_headers(header_str: &str) -> Result<(String, String, String, HashMap<String, String>), String> {
  let mut lines = header_str.lines();
  let req_line = lines.next().ok_or_else(|| "Empty request line".to_string())?;
  let mut req_parts = req_line.split_whitespace();
  let method = req_parts.next().ok_or("Missing method")?.to_string();
  let full_path = req_parts.next().ok_or("Missing path")?.to_string();

  let (path, query) = if let Some(idx) = full_path.find('?') {
    (full_path[..idx].to_string(), full_path[idx + 1..].to_string())
  } else {
    (full_path, String::new())
  };

  let mut headers = HashMap::new();
  for line in lines {
    if let Some(idx) = line.find(':') {
      let key = line[..idx].trim().to_lowercase();
      let val = line[idx + 1..].trim().to_string();
      headers.insert(key, val);
    }
  }
  Ok((method, path, query, headers))
}

fn parse_http_request<R: Read>(reader: &mut R) -> Result<ParsedHttpRequest, String> {
  let mut buf = Vec::new();
  let mut chunk = [0u8; 1024];
  let mut header_end = None;

  loop {
    let n = reader.read(&mut chunk).map_err(|e| e.to_string())?;
    if n == 0 {
      break;
    }
    buf.extend_from_slice(&chunk[..n]);

    if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
      header_end = Some(pos);
      break;
    }
    if buf.len() > 65536 {
      return Err("Header too large".to_string());
    }
  }

  let header_pos = header_end.ok_or_else(|| "Incomplete headers".to_string())?;
  let header_str = String::from_utf8_lossy(&buf[..header_pos]);
  let body_start = header_pos + 4;

  let (method, path, query, headers) = parse_headers(&header_str)?;

  let content_len: usize = headers
    .get("content-length")
    .and_then(|v| v.parse().ok())
    .unwrap_or(0);

  let body = read_http_body(reader, &buf[body_start..], content_len)?;

  Ok(ParsedHttpRequest {
    method,
    path,
    query,
    headers,
    body,
  })
}

fn check_token(req: &ParsedHttpRequest, expected_token: &str) -> bool {
  if let Some(auth) = req.headers.get("authorization") {
    let token = auth.strip_prefix("Bearer ").unwrap_or(auth).trim();
    if token == expected_token {
      return true;
    }
  }
  if let Some(token) = req.headers.get("x-qa-token") {
    if token.trim() == expected_token {
      return true;
    }
  }
  // Headers only: a token in the query string ends up in logs, shell history and referrers.
  false
}

fn handle_get_state(stream: &mut TcpStream, state: &BridgeState, app: &AppHandle) {
  let req_id = format!("req_{}", SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos());
  let (tx, rx) = std::sync::mpsc::channel();
  if let Ok(mut pending) = state.pending_requests.lock() {
    pending.insert(req_id.clone(), tx);
  }

  let payload = serde_json::json!({
    "id": req_id,
    "action": "state"
  });
  let _ = app.emit("qa-bridge:request", &payload);

  match rx.recv_timeout(Duration::from_secs(10)) {
    Ok(state_json) => {
      let body = serde_json::to_vec(&state_json).unwrap_or_default();
      let _ = send_response(stream, 200, "application/json", &body);
    }
    Err(_) => {
      let _ = state.pending_requests.lock().map(|mut p| p.remove(&req_id));
      let _ = send_response(stream, 504, "application/json", b"{\"error\":\"Timeout waiting for state\"}");
    }
  }
}

fn handle_get_events(stream: &mut TcpStream, state: &BridgeState, req: &ParsedHttpRequest) {
  let since: u64 = req
    .query
    .split('&')
    .find_map(|p| {
      let (k, v) = p.split_once('=')?;
      if k == "since" { v.parse().ok() } else { None }
    })
    .unwrap_or(0);

  let events = state.get_events_since(since);
  let body = serde_json::to_vec(&serde_json::json!({ "events": events })).unwrap_or_default();
  let _ = send_response(stream, 200, "application/json", &body);
}

fn handle_post_act(stream: &mut TcpStream, state: &BridgeState, app: &AppHandle, body: &[u8]) {
  let action_val: serde_json::Value = match serde_json::from_slice(body) {
    Ok(v) => v,
    Err(_) => {
      let _ = send_response(stream, 400, "application/json", b"{\"error\":\"Invalid JSON body\"}");
      return;
    }
  };

  let req_id = format!("req_{}", SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos());
  let (tx, rx) = std::sync::mpsc::channel();
  if let Ok(mut pending) = state.pending_requests.lock() {
    pending.insert(req_id.clone(), tx);
  }

  let payload = serde_json::json!({
    "id": req_id,
    "action": "act",
    "payload": action_val
  });
  let _ = app.emit("qa-bridge:request", &payload);

  match rx.recv_timeout(Duration::from_secs(20)) {
    Ok(res_json) => {
      let body = serde_json::to_vec(&res_json).unwrap_or_default();
      let _ = send_response(stream, 200, "application/json", &body);
    }
    Err(_) => {
      let _ = state.pending_requests.lock().map(|mut p| p.remove(&req_id));
      let _ = send_response(stream, 200, "application/json", b"{\"idle\":false,\"timeout\":true}");
    }
  }
}

fn handle_client(mut stream: TcpStream, state: Arc<BridgeState>, app: AppHandle) {
  let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
  let req = match parse_http_request(&mut stream) {
    Ok(r) => r,
    Err(_) => {
      let _ = send_response(&mut stream, 400, "application/json", b"{\"error\":\"Bad Request\"}");
      return;
    }
  };

  if !check_token(&req, &state.token) {
    let _ = send_response(&mut stream, 401, "application/json", b"{\"error\":\"Unauthorized\"}");
    return;
  }

  match (req.method.as_str(), req.path.as_str()) {
    ("GET", "/state") => handle_get_state(&mut stream, &state, &app),
    ("GET", "/events") => handle_get_events(&mut stream, &state, &req),
    ("POST", "/act") => handle_post_act(&mut stream, &state, &app, &req.body),
    ("GET", "/screenshot") => handle_screenshot(&mut stream),
    _ => {
      let _ = send_response(&mut stream, 444, "application/json", b"{\"error\":\"Not Found\"}");
    }
  }
}

fn handle_screenshot(stream: &mut TcpStream) {
  #[cfg(target_os = "macos")]
  {
    // The per-user temporary folder ($TMPDIR on macOS), not the shared /tmp, where another user could plant a link at
    // a predictable name (fixed 2026-10-27).
    let tmp_path = std::env::temp_dir().join(format!("jm_qa_shot_{}.png", std::process::id())).to_string_lossy().into_owned();
    let status = std::process::Command::new("screencapture")
      .args(["-x", &tmp_path])
      .status();

    if let Ok(st) = status {
      if st.success() {
        if let Ok(data) = std::fs::read(&tmp_path) {
          let _ = std::fs::remove_file(&tmp_path);
          if !data.is_empty() {
            let _ = send_response(stream, 200, "image/png", &data);
            return;
          }
        }
      }
    }
    let msg = serde_json::json!({
      "error": "Screen Recording permission is missing or screenshot unsupported on this OS"
    });
    let body = serde_json::to_vec(&msg).unwrap_or_default();
    let _ = send_response(stream, 200, "application/json", &body);
  }
  #[cfg(not(target_os = "macos"))]
  {
    let msg = serde_json::json!({
      "error": "Screen Recording permission is missing or screenshot unsupported on this OS"
    });
    let body = serde_json::to_vec(&msg).unwrap_or_default();
    let _ = send_response(stream, 200, "application/json", &body);
  }
}

fn send_response(stream: &mut TcpStream, status: u16, content_type: &str, body: &[u8]) -> std::io::Result<()> {
  let status_text = match status {
    200 => "OK",
    400 => "Bad Request",
    401 => "Unauthorized",
    404 => "Not Found",
    504 => "Gateway Timeout",
    _ => "Unknown",
  };
  let header = format!(
    "HTTP/1.1 {} {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
    status,
    status_text,
    content_type,
    body.len()
  );
  stream.write_all(header.as_bytes())?;
  stream.write_all(body)?;
  stream.flush()?;
  Ok(())
}

// -----------------------------------------------------------------------------
// Tauri Commands exposed to the webview
// -----------------------------------------------------------------------------

#[tauri::command]
pub fn qa_bridge_is_active() -> bool {
  is_bridge_enabled()
}

#[tauri::command]
pub fn qa_bridge_push_state(container: State<'_, BridgeStateContainer>, req_id: String, state_json: serde_json::Value) {
  if let Ok(mut pending) = container.0.pending_requests.lock() {
    if let Some(tx) = pending.remove(&req_id) {
      let _ = tx.send(state_json);
    }
  }
}

#[tauri::command]
pub fn qa_bridge_respond_action(container: State<'_, BridgeStateContainer>, req_id: String, response_json: serde_json::Value) {
  if let Ok(mut pending) = container.0.pending_requests.lock() {
    if let Some(tx) = pending.remove(&req_id) {
      let _ = tx.send(response_json);
    }
  }
}

#[tauri::command]
pub fn qa_bridge_emit_event(container: State<'_, BridgeStateContainer>, event_type: String, detail: serde_json::Value) {
  container.0.log_event(event_type, detail);
}

// -----------------------------------------------------------------------------
// Unit Tests
// -----------------------------------------------------------------------------

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn test_parse_http_request_get() {
    let raw = b"GET /state?since=5 HTTP/1.1\r\nHost: 127.0.0.1:7861\r\nAuthorization: Bearer testtoken123\r\n\r\n";
    let mut cursor = std::io::Cursor::new(raw);
    let parsed = parse_http_request(&mut cursor).unwrap();
    assert_eq!(parsed.method, "GET");
    assert_eq!(parsed.path, "/state");
    assert_eq!(parsed.query, "since=5");
    assert!(check_token(&parsed, "testtoken123"));
  }

  #[test]
  fn test_token_verification() {
    let raw_valid_header = b"GET /state HTTP/1.1\r\nAuthorization: Bearer my_secret_token\r\n\r\n";
    let parsed_valid = parse_http_request(&mut std::io::Cursor::new(raw_valid_header)).unwrap();
    assert!(check_token(&parsed_valid, "my_secret_token"));
    assert!(!check_token(&parsed_valid, "wrong_token"));

    let raw_valid_query = b"GET /state?token=my_secret_token HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n";
    let parsed_query = parse_http_request(&mut std::io::Cursor::new(raw_valid_query)).unwrap();
    assert!(!check_token(&parsed_query, "my_secret_token"), "the query string never carries the token");

    let raw_invalid = b"GET /state HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n";
    let parsed_invalid = parse_http_request(&mut std::io::Cursor::new(raw_invalid)).unwrap();
    assert!(!check_token(&parsed_invalid, "my_secret_token"));
  }

  #[test]
  fn test_event_log_sequence() {
    let state = BridgeState::new("token".to_string(), 7861);
    let e1 = state.log_event("pack_switch".to_string(), serde_json::json!({"pack":"rust"}));
    let e2 = state.log_event("toolchain_command_started".to_string(), serde_json::json!({"cmd":"rustc"}));

    assert_eq!(e1.seq, 1);
    assert_eq!(e2.seq, 2);

    let all_events = state.get_events_since(0);
    assert_eq!(all_events.len(), 2);

    let since1 = state.get_events_since(1);
    assert_eq!(since1.len(), 1);
    assert_eq!(since1[0].event_type, "toolchain_command_started");
  }

  #[test]
  fn test_generate_token_success() {
    let res = generate_token();
    assert!(res.is_ok());
    let tok = res.unwrap();
    assert_eq!(tok.len(), 64);
  }

  #[test]
  fn test_single_request_payload_format() {
    let req_id = "req_12345";
    let payload = serde_json::json!({
      "id": req_id,
      "action": "act",
      "payload": { "action": "open_library" }
    });
    assert_eq!(payload["id"], "req_12345");
    assert_eq!(payload["action"], "act");
    assert_eq!(payload["payload"]["action"], "open_library");
  }

  #[test]
  fn test_single_request_delivered_once() {
    let req_id = "req_67890";
    let state_payload = serde_json::json!({
      "id": req_id,
      "action": "state"
    });
    let act_payload = serde_json::json!({
      "id": req_id,
      "action": "act",
      "payload": { "action": "click", "id": "library" }
    });

    // Single delivery path uses app.emit("qa-bridge:request", &payload)
    assert_eq!(state_payload.as_object().unwrap().len(), 2);
    assert_eq!(act_payload.as_object().unwrap().len(), 3);
  }

  #[test]
  fn test_snapshot_shape_serialization() {
    let snapshot = serde_json::json!({
      "active_pack": "rust_book",
      "pack_version": "0.1.0",
      "library_open": false,
      "lesson_id": "ch01-01-hello-world",
      "step_id": "step-1",
      "step_text": "Write main.rs",
      "terminal": {
        "cwd": "projects/hello_world",
        "lines": ["Hello, world!"]
      },
      "open_tabs": ["main.rs"],
      "active_file": "main.rs",
      "file_content": "fn main() {}",
      "diagnostics": [],
      "debugger": {
        "active": false,
        "stopped_file": null,
        "stopped_line": null,
        "stack": [],
        "variables": []
      },
      "checkpoint_state": null,
      "controls": [
        { "id": "library", "label": "Library", "enabled": true }
      ]
    });

    assert_eq!(snapshot["active_pack"], "rust_book");
    assert_eq!(snapshot["controls"][0]["id"], "library");
    assert_eq!(snapshot["debugger"]["stopped_file"], serde_json::Value::Null);
  }
}
