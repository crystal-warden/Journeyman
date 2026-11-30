//! Buying a pack in the Mac App Store flavor: the seam StoreKit plugs into.
//!
//! The direct build sells packs through Gumroad (`licensing.rs`). An App Store app must sell
//! digital content through Apple's in-app purchase, so this flavor has no Gumroad code at all and
//! answers purchase requests here instead.
//!
//! TODO(StoreKit): implement with StoreKit 2. Each pack becomes a non-consumable in-app purchase
//! whose product id is looked up from the pack id (as `licensing::get_product_id_for_pack` does for
//! Gumroad, where an unconfigured id is a "not configured" answer, not a request). From Rust this
//! means a small Swift bridge (StoreKit 2 is Swift-only) linked into the app, exposing two calls:
//!   * purchase: `Product.products(for: [id])`, then `product.purchase()`, verify the returned
//!     `VerificationResult<Transaction>` (`.verified`), `transaction.finish()`;
//!   * entitlement check at launch and on demand: iterate `Transaction.currentEntitlements` and
//!     report the verified product ids (this is also "Restore Purchases", which review requires).
//!
//! Until then every request answers an explicit refusal, so nothing in the store build pretends
//! a purchase happened.

use serde::Serialize;

/// The outcome of a purchase request, in the shape the webview will show.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct StorePurchase {
  pub pack_id: String,
  /// The App Store product id the pack sells under.
  pub product_id: String,
  pub purchased: bool,
}

/// The App Store product id for a pack. Pure, so the mapping is settled before StoreKit exists.
pub fn store_product_id(pack_id: &str) -> String {
  format!("com.crystalwarden.journeyman.pack.{pack_id}")
}

const NOT_YET: &str = "In-app purchase is not available in this build yet (StoreKit is not wired up).";

/// Buy a pack through the App Store. TODO(StoreKit): see the module docs.
#[tauri::command]
pub fn store_purchase(pack_id: String) -> Result<StorePurchase, String> {
  if !crate::workspace::valid_pack_id(&pack_id) {
    return Err(format!("not a pack id: {pack_id}"));
  }
  let _ = store_product_id(&pack_id);
  Err(NOT_YET.into())
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn a_purchase_is_refused_until_storekit_exists() {
    let err = store_purchase("rust-book".into()).unwrap_err();
    assert!(err.contains("StoreKit"));
    assert!(store_purchase("../etc".into()).is_err());
  }

  #[test]
  fn product_ids_follow_the_bundle_id() {
    assert_eq!(store_product_id("rust-book"), "com.crystalwarden.journeyman.pack.rust-book");
  }
}
