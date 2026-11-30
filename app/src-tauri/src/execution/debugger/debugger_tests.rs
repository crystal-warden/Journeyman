//! Unit tests for debugger DAP framer.

use super::dap::DapFramer;

/// A breakpoint's file comes from the webview: only a file in the session's workspace is handed to lldb-dap.
#[test]
fn a_breakpoint_names_only_a_file_in_the_workspace() {
  use super::commands::breakpoint_source;
  let ws = std::path::Path::new("/w/ws");
  assert_eq!(breakpoint_source(ws, "src/main.rs").unwrap(), ws.join("src/main.rs"));
  assert_eq!(breakpoint_source(ws, "/w/ws/src/main.rs").unwrap(), ws.join("src/main.rs"));
  for bad in ["/etc/passwd", "../other/main.rs", "/w/ws/../x.rs", "/w/wsx/main.rs", "/w/ws"] {
    assert!(breakpoint_source(ws, bad).is_err(), "{bad}");
  }
}

#[test]
fn dap_framer_parses_normal_message() {
  let mut framer = DapFramer::new();
  let body = r#"{"seq":1,"type":"request","command":"initialize"}"#;
  let raw = format!("Content-Length: {}\r\n\r\n{}", body.len(), body);
  framer.accept_bytes(raw.as_bytes());

  let msg = framer.poll_message().unwrap().expect("should parse message");
  assert_eq!(msg["command"], "initialize");
  assert_eq!(msg["seq"], 1);
}

#[test]
fn dap_framer_handles_split_messages() {
  let mut framer = DapFramer::new();
  let body = r#"{"seq":2,"type":"response","success":true}"#;
  let raw = format!("Content-Length: {}\r\n\r\n{}", body.len(), body);
  let bytes = raw.as_bytes();

  framer.accept_bytes(&bytes[..10]);
  assert!(framer.poll_message().unwrap().is_none());

  framer.accept_bytes(&bytes[10..bytes.len() - 5]);
  assert!(framer.poll_message().unwrap().is_none());

  framer.accept_bytes(&bytes[bytes.len() - 5..]);
  let msg = framer.poll_message().unwrap().expect("should parse when complete");
  assert_eq!(msg["seq"], 2);
  assert_eq!(msg["success"], true);
}

#[test]
fn dap_framer_handles_coalesced_messages() {
  let mut framer = DapFramer::new();
  let body1 = r#"{"seq":1,"type":"event","event":"initialized"}"#;
  let body2 = r#"{"seq":2,"type":"event","event":"stopped"}"#;

  let raw = format!(
    "Content-Length: {}\r\n\r\n{}Content-Length: {}\r\n\r\n{}",
    body1.len(),
    body1,
    body2.len(),
    body2
  );

  framer.accept_bytes(raw.as_bytes());

  let msg1 = framer.poll_message().unwrap().expect("should parse first message");
  assert_eq!(msg1["event"], "initialized");

  let msg2 = framer.poll_message().unwrap().expect("should parse second message");
  assert_eq!(msg2["event"], "stopped");

  assert!(framer.poll_message().unwrap().is_none());
}
