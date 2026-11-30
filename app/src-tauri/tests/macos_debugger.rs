#![cfg(all(target_os = "macos", not(feature = "app-store")))]

use app_lib::execution::debugger::{find_lldb_dap, DapFramer};
use app_lib::sandbox::macos_sandbox_profile;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::process::{Command, Stdio};

#[test]
fn macos_sandbox_launcher_confinement_test() {
  let launcher_bin = PathBuf::from(env!("CARGO_BIN_EXE_jm_sandbox_launch"));
  assert!(
    launcher_bin.exists(),
    "jm_sandbox_launch binary not found at {:?}",
    launcher_bin
  );

  let temp_dir = tempfile::tempdir().expect("tempdir");
  let ws_path = temp_dir.path();

  let target_src = ws_path.join("target_test.rs");
  let target_bin = ws_path.join("target_test");
  std::fs::write(
    &target_src,
    r#"
use std::fs::File;
use std::net::TcpStream;

fn main() {
    let ws_file = std::env::args().nth(1).unwrap();
    if let Err(e) = File::create(&ws_file) {
        eprintln!("Write inside workspace failed: {}", e);
        std::process::exit(1);
    }

    match File::create("/tmp/jm_sandbox_test_outside.txt") {
        Ok(_) => {
            eprintln!("SECURITY FAILURE: write outside workspace succeeded!");
            std::process::exit(101);
        }
        Err(e) => {
            println!("write outside workspace refused: {}", e);
        }
    }

    match TcpStream::connect("1.1.1.1:80") {
        Ok(_) => {
            eprintln!("SECURITY FAILURE: network connection succeeded!");
            std::process::exit(102);
        }
        Err(e) => {
            println!("network connection refused: {}", e);
        }
    }
}
"#,
  )
  .unwrap();

  let status = Command::new("rustc")
    .arg("-g")
    .arg(&target_src)
    .arg("-o")
    .arg(&target_bin)
    .status()
    .expect("rustc compile target");
  assert!(status.success());

  let allowed_file = ws_path.join("allowed.txt");
  let profile = macos_sandbox_profile(ws_path);

  let output = Command::new(&launcher_bin)
    .arg(&profile)
    .arg("--")
    .arg(&target_bin)
    .arg(&allowed_file)
    .output()
    .expect("run launcher");

  let stdout = String::from_utf8_lossy(&output.stdout);
  let stderr = String::from_utf8_lossy(&output.stderr);
  print!("{}", stdout);
  eprint!("{}", stderr);

  assert!(
    output.status.success(),
    "Target failed confinement checks with exit code {:?}\nstdout: {}\nstderr: {}",
    output.status.code(),
    stdout,
    stderr
  );
  assert!(
    allowed_file.exists(),
    "Write inside workspace should have created allowed.txt"
  );
  assert!(
    stdout.contains("write outside workspace refused") && stdout.contains("network connection refused"),
    "Confinement output did not reflect expected refused actions"
  );
}

#[test]
fn macos_full_dap_debug_session_test() {
  let lldb_dap_path = find_lldb_dap().expect(
    "lldb-dap binary not found; Xcode Command Line Tools are required for debugging on macOS"
  );
  let launcher_bin = PathBuf::from(env!("CARGO_BIN_EXE_jm_sandbox_launch"));
  assert!(
    launcher_bin.exists(),
    "jm_sandbox_launch binary not found at {:?}",
    launcher_bin
  );

  let temp_dir = tempfile::tempdir().expect("tempdir");
  let ws_path = temp_dir.path();

  let target_src = ws_path.join("dap_prog.rs");
  let target_bin = ws_path.join("dap_prog");
  std::fs::write(
    &target_src,
    r#"fn main() {
    let secret = 999;
    let next = secret + 1;
    println!("result = {}", next);
}
"#,
  )
  .unwrap();

  let status = Command::new("rustc")
    .arg("-g")
    .arg(&target_src)
    .arg("-o")
    .arg(&target_bin)
    .status()
    .expect("rustc compile target");
  assert!(status.success());

  let profile = macos_sandbox_profile(ws_path);

  let mut child = Command::new(&lldb_dap_path)
    .stdin(Stdio::piped())
    .stdout(Stdio::piped())
    .stderr(Stdio::piped())
    .spawn()
    .expect("spawn lldb-dap");

  let mut child_stdin = child.stdin.take().expect("stdin");
  let mut child_stdout = child.stdout.take().expect("stdout");

  let send_req = move |req: serde_json::Value, stdin: &mut std::process::ChildStdin| {
    let body = serde_json::to_string(&req).unwrap();
    let payload = format!("Content-Length: {}\r\n\r\n{}", body.len(), body);
    stdin.write_all(payload.as_bytes()).unwrap();
    stdin.flush().unwrap();
  };

  let (msg_tx, msg_rx) = std::sync::mpsc::channel::<serde_json::Value>();
  std::thread::spawn(move || {
    let mut framer = DapFramer::new();
    let mut buf = [0u8; 4096];
    loop {
      match child_stdout.read(&mut buf) {
        Ok(0) => break,
        Ok(n) => {
          framer.accept_bytes(&buf[..n]);
          while let Ok(Some(msg)) = framer.poll_message() {
            let _ = msg_tx.send(msg);
          }
        }
        Err(_) => break,
      }
    }
  });

  // 1. initialize
  send_req(
    serde_json::json!({
      "seq": 1,
      "type": "request",
      "command": "initialize",
      "arguments": {
        "clientID": "test",
        "adapterID": "lldb-dap",
        "linesStartAt1": true,
        "columnsStartAt1": true,
        "pathFormat": "path"
      }
    }),
    &mut child_stdin,
  );

  // 2. launch
  send_req(
    serde_json::json!({
      "seq": 2,
      "type": "request",
      "command": "launch",
      "arguments": {
        "program": launcher_bin.to_string_lossy().to_string(),
        "args": [profile, "--", target_bin.to_string_lossy().to_string()],
        "cwd": ws_path.to_string_lossy().to_string(),
        "stopOnEntry": false
      }
    }),
    &mut child_stdin,
  );

  // 3. setBreakpoints on target_src line 3 (let next = secret + 1;)
  send_req(
    serde_json::json!({
      "seq": 3,
      "type": "request",
      "command": "setBreakpoints",
      "arguments": {
        "source": { "path": target_src.to_string_lossy().to_string() },
        "breakpoints": [{ "line": 3 }]
      }
    }),
    &mut child_stdin,
  );

  // 4. configurationDone
  send_req(
    serde_json::json!({
      "seq": 4,
      "type": "request",
      "command": "configurationDone",
      "arguments": {}
    }),
    &mut child_stdin,
  );

  let mut seq_counter = 100;
  let mut stopped_at_bp = false;
  let mut stop_line: Option<i64> = None;
  let mut read_local_var = false;
  let mut step_over_done = false;
  let mut program_output_seen = false;
  let mut exited_seen = false;

  let mut current_thread_id = 1;

  let timeout = std::time::Duration::from_secs(15);
  let start_time = std::time::Instant::now();

  loop {
    if start_time.elapsed() > timeout {
      panic!("DAP debug session test timed out!");
    }

    let msg = match msg_rx.recv_timeout(std::time::Duration::from_millis(500)) {
      Ok(m) => m,
      Err(std::sync::mpsc::RecvTimeoutError::Timeout) => continue,
      Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
    };

    let msg_type = msg.get("type").and_then(|v| v.as_str()).unwrap_or("");
    if msg_type == "event" {
      let event = msg.get("event").and_then(|v| v.as_str()).unwrap_or("");
      match event {
        "stopped" => {
          let body = msg.get("body").cloned().unwrap_or_default();
          let reason = body.get("reason").and_then(|v| v.as_str()).unwrap_or("");
          let thread_id = body.get("threadId").and_then(|v| v.as_i64()).unwrap_or(1);
          current_thread_id = thread_id;

          if reason == "entry" {
            seq_counter += 1;
            send_req(
              serde_json::json!({
                "seq": seq_counter,
                "type": "request",
                "command": "continue",
                "arguments": { "threadId": thread_id }
              }),
              &mut child_stdin,
            );
          } else if !stopped_at_bp {
            stopped_at_bp = true;
            println!("a debug session stopped at the breakpoint line");

            seq_counter += 1;
            send_req(
              serde_json::json!({
                "seq": seq_counter,
                "type": "request",
                "command": "stackTrace",
                "arguments": { "threadId": thread_id }
              }),
              &mut child_stdin,
            );
          } else if !step_over_done {
            step_over_done = true;
            println!("one step over moving to the next line");

            seq_counter += 1;
            send_req(
              serde_json::json!({
                "seq": seq_counter,
                "type": "request",
                "command": "continue",
                "arguments": { "threadId": thread_id }
              }),
              &mut child_stdin,
            );
          }
        }
        "output" => {
          let body = msg.get("body").cloned().unwrap_or_default();
          let text = body.get("output").and_then(|v| v.as_str()).unwrap_or("");
          if text.contains("result =") {
            program_output_seen = true;
            println!("the program's output: {}", text.trim());
          }
        }
        "exited" | "terminated" => {
          if !exited_seen {
            exited_seen = true;
            println!("exit");
          }
        }
        _ => {}
      }
    } else if msg_type == "response" {
      let command = msg.get("command").and_then(|v| v.as_str()).unwrap_or("");
      if command == "stackTrace" {
        if let Some(frames) = msg
          .get("body")
          .and_then(|b| b.get("stackFrames"))
          .and_then(|v| v.as_array())
        {
          if let Some(f0) = frames.first() {
            // The first stack trace is requested at the breakpoint stop: its top frame must BE line 3.
            if stop_line.is_none() {
              stop_line = f0.get("line").and_then(|v| v.as_i64());
            }
            let frame_id = f0.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
            seq_counter += 1;
            send_req(
              serde_json::json!({
                "seq": seq_counter,
                "type": "request",
                "command": "scopes",
                "arguments": { "frameId": frame_id }
              }),
              &mut child_stdin,
            );
          }
        }
      } else if command == "scopes" {
        if let Some(scopes) = msg
          .get("body")
          .and_then(|b| b.get("scopes"))
          .and_then(|v| v.as_array())
        {
          if let Some(s0) = scopes.first() {
            let var_ref = s0
              .get("variablesReference")
              .and_then(|v| v.as_i64())
              .unwrap_or(0);
            seq_counter += 1;
            send_req(
              serde_json::json!({
                "seq": seq_counter,
                "type": "request",
                "command": "variables",
                "arguments": { "variablesReference": var_ref }
              }),
              &mut child_stdin,
            );
          }
        }
      } else if command == "variables" {
        if let Some(vars) = msg
          .get("body")
          .and_then(|b| b.get("variables"))
          .and_then(|v| v.as_array())
        {
          for v in vars {
            let name = v.get("name").and_then(|s| s.as_str()).unwrap_or("");
            let val = v.get("value").and_then(|s| s.as_str()).unwrap_or("");
            if name == "secret" {
              assert_eq!(val, "999", "the debugger must report the local's real value");
              read_local_var = true;
              println!("the local variable's value read: secret = {}", val);
              break;
            }
          }
        }
        // After reading variables, step over
        seq_counter += 1;
        send_req(
          serde_json::json!({
            "seq": seq_counter,
            "type": "request",
            "command": "next",
            "arguments": { "threadId": current_thread_id }
          }),
          &mut child_stdin,
        );
      }
    }

    if exited_seen && program_output_seen {
      break;
    }
  }

  assert!(stopped_at_bp, "Debug session did not stop at breakpoint");
  assert_eq!(stop_line, Some(3), "the session must stop on the breakpoint's line, 3");
  assert!(read_local_var, "Did not read local variable value");
  assert!(step_over_done, "Did not complete step over");
  assert!(program_output_seen, "Did not capture program output");
  assert!(exited_seen, "Did not receive exit event");

  let _ = child.kill();
}
