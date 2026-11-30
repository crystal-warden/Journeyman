//! Tests for `toolchain_mac_readiness.rs`.

use super::mac_readiness::{check_mac_readiness_for_flavor, check_mac_readiness_with_probes, STORE_CLT_INSTRUCTION};

#[test]
fn mac_readiness_decision_logic_works_as_expected() {
  assert!(check_mac_readiness_with_probes(true, || true, || true).ready);
  assert!(!check_mac_readiness_with_probes(true, || false, || true).ready);
  assert!(!check_mac_readiness_with_probes(true, || true, || false).ready);
  assert!(check_mac_readiness_with_probes(false, || false, || false).ready);
}

#[test]
fn the_store_build_gives_an_instruction_not_a_button() {
  let missing = check_mac_readiness_for_flavor(true, true, || false, || true);
  assert!(!missing.ready);
  assert_eq!(missing.missing_reason.as_deref(), Some(STORE_CLT_INSTRUCTION));
  assert!(STORE_CLT_INSTRUCTION.contains("xcode-select --install"));
  // The direct build's wording promises the debugger; the store build has none to promise.
  assert!(!STORE_CLT_INSTRUCTION.contains("debugger"));
  let direct = check_mac_readiness_for_flavor(true, false, || false, || true);
  assert_ne!(direct.missing_reason.as_deref(), Some(STORE_CLT_INSTRUCTION));
  assert!(check_mac_readiness_for_flavor(true, true, || true, || true).ready);
  assert!(check_mac_readiness_for_flavor(false, true, || false, || false).ready);
}
