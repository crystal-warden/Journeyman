//! Product activation and copy protection.
//!
//! Handles Gumroad License API verification (`POST https://api.gumroad.com/v2/licenses/verify`),
//! device activation limits (<= 5 devices), refund/dispute refusals, stored activation records
//! in app data (`activations/<id>.json`, outside the pack's folder, so updating, rolling back or removing the pack
//! never touches it), and offline unlock file signature verification.
//! Debug builds and existing dev flow (`place-pack.sh`) remain fully functional without activation.

use ed25519_dalek::{Signature, Verifier, VerifyingKey};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use tauri::Manager;

pub const GUMROAD_VERIFY_URL: &str = "https://api.gumroad.com/v2/licenses/verify";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ActivationRecord {
    pub pack_id: String,
    pub license_key_hash: String,
    pub purchase_email: String,
    pub activated_at: String,
    pub offline_unlock: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OfflineUnlockFile {
    pub pack_id: String,
    pub email: String,
    pub license_key: String,
    pub issued_at: String,
    pub signature: String,
}

#[derive(Debug, Deserialize)]
struct GumroadPurchase {
    pub email: Option<String>,
    #[serde(default)]
    pub refunded: bool,
    #[serde(default)]
    pub disputed: bool,
    #[serde(default)]
    pub chargebacked: bool,
    pub created_at: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GumroadResponse {
    pub success: bool,
    #[serde(default)]
    pub uses: u32,
    pub purchase: Option<GumroadPurchase>,
    pub message: Option<String>,
}

/// Gumroad product ids per pack. The two entries are placeholders until the products exist on
/// Gumroad; a placeholder (or a pack with no entry at all) is "not configured", which is a normal
/// state for an unreleased pack, not an error in the program.
const PRODUCT_IDS: &[(&str, &str)] = &[
    ("rust-book", "placeholder_rust_book_product_id"),
    ("python", "placeholder_python_product_id"),
];

/// The marker every placeholder id starts with. Real Gumroad product ids never do.
const PLACEHOLDER_PREFIX: &str = "placeholder_";

/// The Gumroad product id for a pack, or `None` when the pack has no real product yet (no entry,
/// or a placeholder). Callers must not send a request for an unconfigured pack: Gumroad would
/// answer "license not found" and the learner would be told their key is wrong.
pub fn get_product_id_for_pack(pack_id: &str) -> Option<&'static str> {
    PRODUCT_IDS
        .iter()
        .find(|(id, _)| *id == pack_id)
        .map(|(_, product)| *product)
        .filter(|product| !product.is_empty() && !product.starts_with(PLACEHOLDER_PREFIX))
}

/// The message a learner sees when they try to activate a pack that has no product configured.
pub fn product_not_configured_message(pack_id: &str) -> String {
    format!(
        "Online activation is not configured for the pack \"{}\" yet: it has no store product. \
         Your license key was not checked and nothing was sent. Use an offline unlock file, \
         or contact support.",
        pack_id
    )
}

/// Parse Gumroad API JSON response string and enforce product rules.
pub fn parse_and_validate_gumroad_response(
    json_response: &str,
    pack_id: &str,
    license_key: &str,
) -> Result<ActivationRecord, String> {
    let resp: GumroadResponse = serde_json::from_str(json_response)
        .map_err(|e| format!("Failed to parse license verification response: {}", e))?;

    if !resp.success {
        let msg = resp.message.unwrap_or_else(|| "Invalid license key".to_string());
        return Err(format!("License verification failed: {}", msg));
    }

    let purchase = resp
        .purchase
        .ok_or("License verification response missing purchase details")?;

    if purchase.refunded {
        return Err("License refused: purchase has been refunded".into());
    }
    if purchase.disputed || purchase.chargebacked {
        return Err("License refused: purchase is disputed or chargebacked".into());
    }

    // Device limit 5 enforcement
    if resp.uses > 5 {
        return Err(format!(
            "Device limit exceeded ({}/5 devices). Please contact support for a reset.",
            resp.uses
        ));
    }

    let email = purchase
        .email
        .unwrap_or_else(|| "unknown@purchaser".to_string());
    let created_at = purchase
        .created_at
        .unwrap_or_else(|| "2026-10-07T00:00:00Z".to_string());

    let key_hash = format!("{:x}", Sha256::digest(license_key.as_bytes()));

    Ok(ActivationRecord {
        pack_id: pack_id.to_string(),
        license_key_hash: key_hash,
        purchase_email: email,
        activated_at: created_at,
        offline_unlock: false,
    })
}

/// Verify activation online via Gumroad API.
pub fn verify_license_online(
    pack_id: &str,
    license_key: &str,
) -> Result<ActivationRecord, String> {
    crate::offline::refuse_if_offline(crate::offline::Purpose::Activate)?;
    let Some(product_id) = get_product_id_for_pack(pack_id) else {
        log::warn!(
            "license: online activation requested for pack '{}', which has no Gumroad product configured; no request sent",
            pack_id
        );
        return Err(product_not_configured_message(pack_id));
    };
    let client = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|e| format!("Failed creating network client: {}", e))?;

    let mut params = BTreeMap::new();
    params.insert("product_id", product_id);
    params.insert("license_key", license_key);
    params.insert("increment_uses_count", "true");

    let resp = client
        .post(GUMROAD_VERIFY_URL)
        .form(&params)
        .send()
        .map_err(|e| format!("License verification network request failed: {}", e))?;

    let text = resp
        .text()
        .map_err(|e| format!("Failed reading license verification response: {}", e))?;

    parse_and_validate_gumroad_response(&text, pack_id, license_key)
}

/// Verify offline unlock file using compiled-in Ed25519 public key.
pub fn verify_offline_unlock(
    unlock_json: &str,
    public_key_bytes: &[u8; 32],
) -> Result<ActivationRecord, String> {
    let unlock: OfflineUnlockFile = serde_json::from_str(unlock_json)
        .map_err(|e| format!("Failed to parse offline unlock file: {}", e))?;

    let payload = serde_json::json!({
        "pack_id": unlock.pack_id,
        "email": unlock.email,
        "license_key": unlock.license_key,
        "issued_at": unlock.issued_at,
    });
    let payload_bytes = serde_json::to_string(&payload).map_err(|e| e.to_string())?.into_bytes();

    // decode_hex refuses an odd length and anything not ASCII, which slicing by twos used to panic on (a crash from
    // any unlock file the learner picked).
    let sig_bytes = super::install::decode_hex(&unlock.signature).map_err(|_| "Signature in unlock file is not valid hex")?;

    if sig_bytes.len() != 64 {
        return Err("Offline unlock signature length is invalid (expected 64 bytes)".into());
    }
    let sig_array: [u8; 64] = sig_bytes
        .try_into()
        .map_err(|_| "Failed to convert signature to array")?;

    let signature = Signature::from_bytes(&sig_array);
    let verifying_key = VerifyingKey::from_bytes(public_key_bytes)
        .map_err(|e| format!("Invalid verifying key: {}", e))?;

    verifying_key
        .verify(&payload_bytes, &signature)
        .map_err(|_| "Offline unlock signature verification failed".to_string())?;

    let key_hash = format!("{:x}", Sha256::digest(unlock.license_key.as_bytes()));

    Ok(ActivationRecord {
        pack_id: unlock.pack_id,
        license_key_hash: key_hash,
        purchase_email: unlock.email,
        activated_at: unlock.issued_at,
        offline_unlock: true,
    })
}

pub fn save_activation_record(
    app_data_dir: &Path,
    record: &ActivationRecord,
) -> Result<(), String> {
    // The id comes from the store's answer or an unlock file and names a file, so it must be a plain pack id.
    let path = super::install::activation_path(app_data_dir, &record.pack_id)
        .ok_or_else(|| format!("Invalid pack ID in activation: {:?}", record.pack_id))?;
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let content = serde_json::to_string_pretty(record).map_err(|e| e.to_string())?;
    // Written beside it and renamed over it, so a crash mid-write never leaves half a record where a whole one was.
    let staged = path.with_extension(format!("json.{}", super::install::staging_name("tmp")));
    fs::write(&staged, content).map_err(|e| format!("Failed writing activation record: {}", e))?;
    fs::rename(&staged, &path).map_err(|e| {
        let _ = fs::remove_file(&staged);
        format!("Failed writing activation record: {}", e)
    })
}

/// Where activations were kept before 2026-10-30: inside the installed pack's folder, and inside the version kept
/// aside (an update made before the activation was carried across left it there, 2026-10-28).
pub(crate) fn legacy_activation_paths(app_data_dir: &Path, pack_id: &str) -> [std::path::PathBuf; 2] {
    let packs = app_data_dir.join("packs");
    [packs.join(pack_id).join("activation.json"), packs.join(".previous").join(pack_id).join("activation.json")]
}

fn read_activation(path: &Path) -> Option<ActivationRecord> {
    serde_json::from_str::<ActivationRecord>(&fs::read_to_string(path).ok()?).ok()
}

/// Move an activation kept at an old place to `activations/<id>.json`: a rename where it can, otherwise a copy that is
/// read back whole before the old file goes. Any failure leaves the old file where it was, and it is read from there.
fn migrate_legacy_activation(app_data_dir: &Path, pack_id: &str, new_path: &Path) -> Option<ActivationRecord> {
    for old in legacy_activation_paths(app_data_dir, pack_id) {
        let Some(record) = read_activation(&old).filter(|r| r.pack_id == pack_id) else { continue };
        let renamed = new_path.parent().is_some_and(|dir| fs::create_dir_all(dir).is_ok()) && fs::rename(&old, new_path).is_ok();
        let copied = !renamed
            && save_activation_record(app_data_dir, &record).is_ok()
            && read_activation(new_path).as_ref() == Some(&record);
        if copied {
            let _ = fs::remove_file(&old);
        }
        if !renamed && !copied {
            log::warn!("license: the activation for {pack_id} could not move to {}; it is read where it is", new_path.display());
        }
        return Some(record);
    }
    None
}

pub fn load_activation_record(
    app_data_dir: &Path,
    pack_id: &str,
) -> Option<ActivationRecord> {
    let path = super::install::activation_path(app_data_dir, pack_id)?;
    if let Some(record) = read_activation(&path) {
        return Some(record);
    }
    // Only when there is no new file at all: an unreadable one is not overwritten from an older place.
    if !path.exists() {
        if let Some(record) = migrate_legacy_activation(app_data_dir, pack_id, &path) {
            return Some(record);
        }
    }

    // Debug builds & developer flows (place-pack.sh) remain active without requiring online key.
    if cfg!(debug_assertions) {
        return Some(ActivationRecord {
            pack_id: pack_id.to_string(),
            license_key_hash: "dev_build_license_hash".to_string(),
            purchase_email: "dev@local".to_string(),
            activated_at: "2026-10-07T00:00:00Z".to_string(),
            offline_unlock: true,
        });
    }

    None
}

#[tauri::command(async)]
pub fn activate_pack_online(
    app: tauri::AppHandle,
    pack_id: String,
    license_key: String,
) -> Result<ActivationRecord, String> {
    let app_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed resolving app data dir: {}", e))?;
    let record = verify_license_online(&pack_id, &license_key)?;
    save_activation_record(&app_dir, &record)?;
    Ok(record)
}

#[tauri::command]
pub fn activate_pack_offline(
    app: tauri::AppHandle,
    unlock_json: String,
) -> Result<ActivationRecord, String> {
    let app_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed resolving app data dir: {}", e))?;
    // Any trusted pack key that is not revoked (current or next, `trust.rs`) may sign an unlock file.
    let trust = super::install::get_pack_trust()?;
    let mut last = Err("No trusted pack key is configured".to_string());
    for key in trust.usable_keys() {
        last = verify_offline_unlock(&unlock_json, key);
        if last.is_ok() {
            break;
        }
    }
    let record = last?;
    save_activation_record(&app_dir, &record)?;
    Ok(record)
}

/// Whether a pack is sold through Gumroad, so installing it asks for a license key. A free pack (the Python community
/// edition) or one whose product does not exist yet asks for none.
#[tauri::command]
pub fn pack_sold_separately(pack_id: String) -> bool {
    get_product_id_for_pack(&pack_id).is_some()
}

#[tauri::command]
pub fn get_pack_activation(
    app: tauri::AppHandle,
    pack_id: String,
) -> Option<ActivationRecord> {
    let app_dir = app.path().app_data_dir().ok()?;
    load_activation_record(&app_dir, &pack_id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::Signer;

    #[test]
    fn a_malformed_unlock_signature_is_refused_never_a_panic() {
        for sig in ["abc", "aé", "aéa", "zz", ""] {
            let json = serde_json::json!({"pack_id": "python", "email": "a@b.c", "license_key": "K", "issued_at": "2026-10-20", "signature": sig});
            assert!(verify_offline_unlock(&json.to_string(), &[0u8; 32]).is_err(), "{sig:?}");
        }
    }

    #[test]
    fn placeholder_and_unknown_product_ids_are_not_configured() {
        // The shipped ids are placeholders until the Gumroad products exist.
        assert_eq!(get_product_id_for_pack("rust-book"), None);
        assert_eq!(get_product_id_for_pack("python"), None);
        // A pack with no entry is not configured either (no invented id is sent to Gumroad).
        assert_eq!(get_product_id_for_pack("some-other-pack"), None);
    }

    #[test]
    fn unconfigured_pack_activation_fails_cleanly_without_a_request() {
        // Returns before building a network client, so this runs offline and never panics.
        let err = verify_license_online("rust-book", "ANY-KEY").unwrap_err();
        assert!(err.contains("not configured"), "{err}");
        assert!(err.contains("rust-book"), "{err}");
        assert!(err.contains("nothing was sent"), "{err}");
    }

    #[test]
    fn test_gumroad_success_parsing() {
        let json = r#"{
            "success": true,
            "uses": 2,
            "purchase": {
                "email": "buyer@example.com",
                "refunded": false,
                "disputed": false,
                "chargebacked": false,
                "created_at": "2026-10-07T12:00:00Z"
            }
        }"#;
        let rec = parse_and_validate_gumroad_response(json, "rust-book", "SECRET-KEY").unwrap();
        assert_eq!(rec.purchase_email, "buyer@example.com");
        assert!(!rec.offline_unlock);
    }

    #[test]
    fn test_gumroad_refunded_refusal() {
        let json = r#"{
            "success": true,
            "uses": 1,
            "purchase": {
                "email": "refunded@example.com",
                "refunded": true,
                "disputed": false,
                "chargebacked": false
            }
        }"#;
        let res = parse_and_validate_gumroad_response(json, "rust-book", "KEY");
        assert!(res.is_err());
        assert!(res.unwrap_err().contains("refunded"));
    }

    #[test]
    fn test_gumroad_disputed_refusal() {
        let json = r#"{
            "success": true,
            "uses": 1,
            "purchase": {
                "email": "disputed@example.com",
                "refunded": false,
                "disputed": true,
                "chargebacked": false
            }
        }"#;
        let res = parse_and_validate_gumroad_response(json, "rust-book", "KEY");
        assert!(res.is_err());
        assert!(res.unwrap_err().contains("disputed"));
    }

    #[test]
    fn test_gumroad_device_limit_refusal() {
        let json = r#"{
            "success": true,
            "uses": 6,
            "purchase": {
                "email": "device5@example.com",
                "refunded": false,
                "disputed": false,
                "chargebacked": false
            }
        }"#;
        let res = parse_and_validate_gumroad_response(json, "rust-book", "KEY");
        assert!(res.is_err());
        assert!(res.unwrap_err().contains("Device limit exceeded (6/5 devices)"));
    }

    #[test]
    fn test_offline_unlock_verification() {
        let secret_bytes = [7u8; 32];
        let signing_key = ed25519_dalek::SigningKey::from_bytes(&secret_bytes);
        let pub_key = signing_key.verifying_key().to_bytes();

        let payload = serde_json::json!({
            "pack_id": "rust-book",
            "email": "offline@example.com",
            "license_key": "OFFLINE-KEY-123",
            "issued_at": "2026-10-07T00:00:00Z",
        });
        let payload_bytes = serde_json::to_string(&payload).unwrap().into_bytes();
        let sig = signing_key.sign(&payload_bytes);
        let sig_hex = (0..64).map(|i| format!("{:02x}", sig.to_bytes()[i])).collect::<String>();

        let unlock_json = serde_json::json!({
            "pack_id": "rust-book",
            "email": "offline@example.com",
            "license_key": "OFFLINE-KEY-123",
            "issued_at": "2026-10-07T00:00:00Z",
            "signature": sig_hex,
        })
        .to_string();

        let rec = verify_offline_unlock(&unlock_json, &pub_key).unwrap();
        assert_eq!(rec.purchase_email, "offline@example.com");
        assert!(rec.offline_unlock);
    }
}
