//! Handles text embedding and identity verification for the semantic layer.

use super::*;
use tauri::Manager;

/// Embed texts in-process. Returns `None` when no embedder is installed, which is the ordinary
/// state on a machine that has not fetched it — the semantic layer above fails to floor rather than
/// erroring, so absence must not look like failure here either.
#[tauri::command(async)]
pub fn embed_texts(
    app: tauri::AppHandle,
    texts: Vec<String>,
) -> Result<Option<Vec<Vec<f32>>>, String> {
    let resource_dir = app.path().resource_dir().ok();
    embed::embed_texts(resource_dir, &texts)
}

/// Embed a retrieval query for the topicality/scope layer.
///
/// Instruction-prefixed, matching how the shipped index was built. `None` means no embedder on this
/// device, which the caller treats as "fall back to the lexical signal", not as an error.
#[tauri::command(async)]
pub fn embed_query(app: tauri::AppHandle, text: String) -> Result<Option<Vec<f32>>, String> {
    let resource_dir = app.path().resource_dir().ok();
    embed::embed_query_text(resource_dir, &text)
}

/// Identity + fingerprint of the installed embedder, for the semantic layer's verification.
#[tauri::command]
pub fn embedder_identity(app: tauri::AppHandle) -> Result<Option<(String, Vec<f32>)>, String> {
    let resource_dir = app.path().resource_dir().ok();
    match embed::embed_texts(resource_dir, &[embed::FINGERPRINT_PROBE.to_string()])? {
        Some(v) if !v.is_empty() => Ok(Some((embed::EMBEDDER_ID.to_string(), v[0].clone()))),
        _ => Ok(None),
    }
}
