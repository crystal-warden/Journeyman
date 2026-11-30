//! Debugger command handlers for breakpoints, execution control, and inspection.

use super::types::*;

/// The file a breakpoint names, as lldb-dap is given it: a workspace-relative path joined to the session's workspace,
/// or an absolute path already inside it. The path comes from the webview (`start_debug_session`'s breakpoints), so
/// anything else (a path outside the workspace, a `..` step) is refused rather than handed on as given.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn breakpoint_source(workspace: &std::path::Path, file_path: &str) -> Result<std::path::PathBuf, String> {
  let p = std::path::Path::new(file_path);
  if p.components().any(|c| matches!(c, std::path::Component::ParentDir)) {
    return Err(format!("{file_path}: a breakpoint names a file in the workspace"));
  }
  let full = if p.is_relative() { workspace.join(p) } else { p.to_path_buf() };
  if full.starts_with(workspace) && full != workspace {
    Ok(full)
  } else {
    Err(format!("{file_path}: a breakpoint names a file in the workspace"))
  }
}

#[tauri::command]
pub async fn debug_continue(thread_id: Option<i64>) -> Result<(), String> {
  if !cfg!(target_os = "macos") {
    return Err("Debugging is macOS only.".into());
  }

  #[cfg(target_os = "macos")]
  {
    let args = if let Some(tid) = thread_id {
      serde_json::json!({ "threadId": tid })
    } else {
      serde_json::json!({})
    };
    super::dap::send_dap_request("continue", args)?;
    Ok(())
  }

  #[cfg(not(target_os = "macos"))]
  {
    let _ = thread_id;
    Err("Debugging is macOS only.".into())
  }
}

#[tauri::command]
pub async fn debug_step_over(thread_id: i64) -> Result<(), String> {
  if !cfg!(target_os = "macos") {
    return Err("Debugging is macOS only.".into());
  }

  #[cfg(target_os = "macos")]
  {
    super::dap::send_dap_request("next", serde_json::json!({ "threadId": thread_id }))?;
    Ok(())
  }

  #[cfg(not(target_os = "macos"))]
  {
    let _ = thread_id;
    Err("Debugging is macOS only.".into())
  }
}

#[tauri::command]
pub async fn debug_step_into(thread_id: i64) -> Result<(), String> {
  if !cfg!(target_os = "macos") {
    return Err("Debugging is macOS only.".into());
  }

  #[cfg(target_os = "macos")]
  {
    super::dap::send_dap_request("stepIn", serde_json::json!({ "threadId": thread_id }))?;
    Ok(())
  }

  #[cfg(not(target_os = "macos"))]
  {
    let _ = thread_id;
    Err("Debugging is macOS only.".into())
  }
}

#[tauri::command]
pub async fn debug_step_out(thread_id: i64) -> Result<(), String> {
  if !cfg!(target_os = "macos") {
    return Err("Debugging is macOS only.".into());
  }

  #[cfg(target_os = "macos")]
  {
    super::dap::send_dap_request("stepOut", serde_json::json!({ "threadId": thread_id }))?;
    Ok(())
  }

  #[cfg(not(target_os = "macos"))]
  {
    let _ = thread_id;
    Err("Debugging is macOS only.".into())
  }
}

#[tauri::command]
pub async fn debug_stack_trace(thread_id: i64) -> Result<Vec<StackFrameInfo>, String> {
  if !cfg!(target_os = "macos") {
    return Ok(Vec::new());
  }

  #[cfg(target_os = "macos")]
  {
    let resp = super::dap::send_dap_request("stackTrace", serde_json::json!({ "threadId": thread_id }))?;
    let mut frames = Vec::new();
    if let Some(raw_frames) = resp
      .get("body")
      .and_then(|b| b.get("stackFrames"))
      .and_then(|v| v.as_array())
    {
      for f in raw_frames {
        let id = f.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
        let name = f
          .get("name")
          .and_then(|v| v.as_str())
          .unwrap_or("unknown")
          .to_string();
        let file = f
          .get("source")
          .and_then(|s| s.get("path"))
          .and_then(|v| v.as_str())
          .map(|s| s.to_string());
        let line = f.get("line").and_then(|v| v.as_u64()).map(|l| l as u32);
        let column = f.get("column").and_then(|v| v.as_u64()).map(|c| c as u32);
        frames.push(StackFrameInfo {
          id,
          name,
          file,
          line,
          column,
        });
      }
    }
    Ok(frames)
  }

  #[cfg(not(target_os = "macos"))]
  {
    let _ = thread_id;
    Ok(Vec::new())
  }
}

#[tauri::command]
pub async fn debug_scopes(frame_id: i64) -> Result<Vec<ScopeInfo>, String> {
  if !cfg!(target_os = "macos") {
    return Ok(Vec::new());
  }

  #[cfg(target_os = "macos")]
  {
    let resp = super::dap::send_dap_request("scopes", serde_json::json!({ "frameId": frame_id }))?;
    let mut scopes = Vec::new();
    if let Some(raw_scopes) = resp
      .get("body")
      .and_then(|b| b.get("scopes"))
      .and_then(|v| v.as_array())
    {
      for s in raw_scopes {
        let name = s
          .get("name")
          .and_then(|v| v.as_str())
          .unwrap_or("Scope")
          .to_string();
        let variables_reference = s
          .get("variablesReference")
          .and_then(|v| v.as_i64())
          .unwrap_or(0);
        scopes.push(ScopeInfo {
          name,
          variables_reference,
        });
      }
    }
    Ok(scopes)
  }

  #[cfg(not(target_os = "macos"))]
  {
    let _ = frame_id;
    Ok(Vec::new())
  }
}

#[tauri::command]
pub async fn debug_variables(variables_reference: i64) -> Result<Vec<VariableInfo>, String> {
  if !cfg!(target_os = "macos") {
    return Ok(Vec::new());
  }

  #[cfg(target_os = "macos")]
  {
    let resp = super::dap::send_dap_request(
      "variables",
      serde_json::json!({ "variablesReference": variables_reference }),
    )?;
    let mut vars = Vec::new();
    if let Some(raw_vars) = resp
      .get("body")
      .and_then(|b| b.get("variables"))
      .and_then(|v| v.as_array())
    {
      for v in raw_vars {
        let name = v.get("name").and_then(|s| s.as_str()).unwrap_or("").to_string();
        let value = v.get("value").and_then(|s| s.as_str()).unwrap_or("").to_string();
        let var_type = v.get("type").and_then(|s| s.as_str()).map(|s| s.to_string());
        let var_ref = v
          .get("variablesReference")
          .and_then(|n| n.as_i64())
          .unwrap_or(0);
        vars.push(VariableInfo {
          name,
          value,
          var_type,
          variables_reference: var_ref,
        });
      }
    }
    Ok(vars)
  }

  #[cfg(not(target_os = "macos"))]
  {
    let _ = variables_reference;
    Ok(Vec::new())
  }
}
