//! Type definitions for the debugger.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DebuggerInfo {
  pub available: bool,
  pub lldb_dap_path: Option<String>,
  pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileBreakpoints {
  pub path: String,
  pub lines: Vec<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StackFrameInfo {
  pub id: i64,
  pub name: String,
  pub file: Option<String>,
  pub line: Option<u32>,
  pub column: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScopeInfo {
  pub name: String,
  pub variables_reference: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VariableInfo {
  pub name: String,
  pub value: String,
  #[serde(rename = "type")]
  pub var_type: Option<String>,
  pub variables_reference: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DebugStoppedPayload {
  pub thread_id: i64,
  pub reason: String,
  pub description: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DebugOutputPayload {
  pub category: String,
  pub text: String,
}
