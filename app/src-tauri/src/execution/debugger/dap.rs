//! DAP (Debug Adapter Protocol) framer and messaging utilities.

/// A parser for Content-Length framed DAP messages over stdio.
pub struct DapFramer {
  buffer: Vec<u8>,
}

impl DapFramer {
  #[allow(clippy::new_without_default)] // API intentionally exposes `new()` without a `Default` impl
  pub fn new() -> Self {
    Self { buffer: Vec::new() }
  }

  pub fn accept_bytes(&mut self, bytes: &[u8]) {
    self.buffer.extend_from_slice(bytes);
  }

  pub fn poll_message(&mut self) -> Result<Option<serde_json::Value>, String> {
    let (header_end, delimiter_len) = match self.find_header_delimiter() {
      Some(res) => res,
      None => return Ok(None),
    };

    let header_bytes = &self.buffer[..header_end];
    let header_str = match std::str::from_utf8(header_bytes) {
      Ok(s) => s,
      Err(e) => return Err(format!("Invalid header UTF-8: {}", e)),
    };

    let mut content_length = None;
    for line in header_str.lines() {
      if let Some((k, v)) = line.split_once(':') {
        if k.trim().eq_ignore_ascii_case("content-length") {
          content_length = v.trim().parse::<usize>().ok();
        }
      }
    }

    let length = match content_length {
      Some(l) => l,
      None => return Err("Missing Content-Length header".into()),
    };

    let body_start = header_end + delimiter_len;
    if self.buffer.len() < body_start + length {
      return Ok(None);
    }

    let body_bytes = &self.buffer[body_start..body_start + length];
    let json_val: serde_json::Value = match serde_json::from_slice(body_bytes) {
      Ok(val) => val,
      Err(e) => return Err(format!("Invalid JSON in DAP body: {}", e)),
    };

    self.buffer.drain(..body_start + length);
    Ok(Some(json_val))
  }

  fn find_header_delimiter(&self) -> Option<(usize, usize)> {
    for i in 0..self.buffer.len() {
      if self.buffer[i..].starts_with(b"\r\n\r\n") {
        return Some((i, 4));
      }
      if self.buffer[i..].starts_with(b"\n\n") {
        return Some((i, 2));
      }
    }
    None
  }
}

#[cfg(target_os = "macos")]
pub fn send_dap_request(
  command: &str,
  args: serde_json::Value,
) -> Result<serde_json::Value, String> {
  let (stdin_tx, seq, rx) = {
    let store = super::session::get_session_store().lock().unwrap();
    let session = store.as_ref().ok_or_else(|| "No active debug session".to_string())?;
    let seq = session.seq_counter.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    let (tx, rx) = std::sync::mpsc::channel();
    session.pending_requests.lock().unwrap().insert(seq, tx);
    (session.stdin_tx.clone(), seq, rx)
  };

  let req = serde_json::json!({
    "seq": seq,
    "type": "request",
    "command": command,
    "arguments": args
  });

  stdin_tx.send(req).map_err(|e| format!("Failed to send DAP request: {}", e))?;

  match rx.recv_timeout(std::time::Duration::from_secs(5)) {
    Ok(resp) => Ok(resp),
    Err(_) => Err(format!("DAP request '{}' timed out", command)),
  }
}
