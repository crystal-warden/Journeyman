pub mod install;
// The pack keys this app trusts, the revocation list and minimum versions.
pub mod trust;
// Pack versions, build order and the app version a pack requires.
pub mod version;
// Bundled packs installed through the verified install path on launch.
pub mod seed;
// Pack updates, on the learner's request.
pub mod update;
// Removing an installed pack, on the learner's request.
pub mod remove;
// Installed packs reach the webview through the `jmpack` URI scheme (both flavors).
pub mod serve;
// Paid packs are a build option (feature `paid-packs`) that the release build leaves out. Gumroad licensing is the
// direct build's storefront. The Mac App Store flavor buys through Apple (App Store Review Guideline 3.1.1 forbids
// another purchase path for digital content), so the whole module, its HTTP call to Gumroad included, is compiled out
// there and `store_purchase` is the seam that flavor uses instead.
#[cfg(all(feature = "paid-packs", not(feature = "app-store")))]
pub mod licensing;
#[cfg(all(feature = "paid-packs", feature = "app-store"))]
pub mod store_purchase;

// The rule build.rs follows for the compiled-in pack key, tested here.
#[cfg(test)]
#[path = "../../build_pack_key.rs"]
mod build_pack_key;
#[cfg(test)]
mod install_tests;
#[cfg(test)]
mod install_review_tests;
#[cfg(test)]
mod remove_tests;

pub use install::*;
#[cfg(all(feature = "paid-packs", not(feature = "app-store")))]
pub use licensing::*;
#[cfg(all(feature = "paid-packs", feature = "app-store"))]
pub use store_purchase::*;
