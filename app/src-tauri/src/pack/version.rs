//! Pack versions and the app version a pack requires.
//!
//! A pack's version is semver with optional build metadata: `0.9.0-alpha+20261017.c7171ba`. Two
//! builds of one release (`0.9.0-alpha+20261016.71e8fb7` and `0.9.0-alpha+20261017.c7171ba`) have equal semver
//! precedence, yet the later one is the pack the learner should run: the bundled seed of a newer app, or an update.
//! So builds of equal precedence are ordered by their metadata's leading date, the form the pack build writes.
//! A pack may name the oldest app that can run it, `requires_app: "1.2.0"`; an older app refuses to install or load
//! it rather than running it half broken.
use std::cmp::Ordering;

/// One parsed version: numeric core, pre-release identifiers, and the build metadata's leading date if any.
#[derive(Debug, PartialEq, Eq)]
struct Parsed {
  core: [u64; 3],
  pre: Vec<String>,
  build_date: Option<u64>,
}

/// The largest number a version may hold. Past it a JavaScript number is no longer exact, so both sides refuse it.
const MAX_NUMBER: u64 = 9_007_199_254_740_991;

/// A run of ASCII digits no larger than `MAX_NUMBER`, else `None`. A sign, a space or a huge value is not a number here
/// (`str::parse` accepts a leading `+`, which the webview's rule does not).
fn num(text: &str) -> Option<u64> {
  if text.is_empty() || !text.bytes().all(|b| b.is_ascii_digit()) {
    return None;
  }
  text.parse::<u64>().ok().filter(|n| *n <= MAX_NUMBER)
}

fn parse(v: &str) -> Option<Parsed> {
  let v = v.trim().trim_start_matches('v');
  let (rest, build) = match v.split_once('+') {
    Some((r, b)) => (r, Some(b)),
    None => (v, None),
  };
  let (core, pre) = match rest.split_once('-') {
    Some((c, p)) => (c, p.split('.').map(str::to_string).collect()),
    None => (rest, Vec::new()),
  };
  let mut nums = core.split('.').map(num);
  let core = [nums.next()??, nums.next().unwrap_or(Some(0))?, nums.next().unwrap_or(Some(0))?];
  if nums.next().is_some() {
    return None; // a core has at most three numbers
  }
  let build_date = build.and_then(|b| b.split('.').next()).and_then(num);
  Some(Parsed { core, pre, build_date })
}

/// Semver pre-release precedence: a release outranks its pre-releases; identifiers compare numerically when both are
/// numbers, otherwise as text, and a longer list wins a tie.
fn compare_pre(a: &[String], b: &[String]) -> Ordering {
  match (a.is_empty(), b.is_empty()) {
    (true, true) => return Ordering::Equal,
    (true, false) => return Ordering::Greater,
    (false, true) => return Ordering::Less,
    _ => {}
  }
  for (x, y) in a.iter().zip(b) {
    let o = match (num(x), num(y)) {
      (Some(m), Some(n)) => m.cmp(&n),
      (Some(_), None) => Ordering::Less,
      (None, Some(_)) => Ordering::Greater,
      _ => x.cmp(y),
    };
    if o != Ordering::Equal {
      return o;
    }
  }
  a.len().cmp(&b.len())
}

/// Order two pack versions; `None` when either does not parse.
pub fn compare(a: &str, b: &str) -> Option<Ordering> {
  let (a, b) = (parse(a)?, parse(b)?);
  Some(
    a.core
      .cmp(&b.core)
      .then_with(|| compare_pre(&a.pre, &b.pre))
      .then_with(|| a.build_date.unwrap_or(0).cmp(&b.build_date.unwrap_or(0))),
  )
}

/// True when `candidate` is a newer pack than `installed`. A version that does not parse is never newer, so a
/// malformed manifest cannot replace a working pack.
pub fn is_newer(candidate: &str, installed: &str) -> bool {
  compare(candidate, installed) == Some(Ordering::Greater)
}

/// Whether this app (`app_version`) satisfies a pack's `requires_app` minimum. No requirement is satisfied; a
/// requirement that does not parse is not, so it fails closed with a message rather than loading anyway.
pub fn app_satisfies(requires_app: Option<&str>, app_version: &str) -> bool {
  match requires_app.map(str::trim).filter(|r| !r.is_empty()) {
    None => true,
    Some(req) => matches!(compare(app_version, req), Some(Ordering::Greater | Ordering::Equal)),
  }
}

/// The sentence a learner reads when their app is too old for a pack.
pub fn too_old_message(pack_name: &str, requires_app: &str, app_version: &str) -> String {
  format!("{pack_name} needs Journeyman {requires_app} or newer, and this is {app_version}. Update Journeyman, then open the pack again.")
}

#[cfg(test)]
mod tests {
  use super::*;

  fn cases() -> serde_json::Value {
    serde_json::from_str(include_str!("../../../src/content/pack_version_cases.json")).unwrap()
  }

  /// The cases `src/content/packVersion.test.ts` reads too, so the installer and the loader order versions alike.
  #[test]
  fn every_shared_pair_orders_as_the_webview_does() {
    for c in cases()["compare"].as_array().unwrap() {
      let (a, b) = (c["a"].as_str().unwrap(), c["b"].as_str().unwrap());
      let want = c["order"].as_i64().map(|o| o.cmp(&0));
      assert_eq!(compare(a, b), want, "{a:?} against {b:?}");
    }
  }

  #[test]
  fn every_shared_requirement_is_judged_as_the_webview_does() {
    for c in cases()["requires_app"].as_array().unwrap() {
      let (req, app) = (c["requires"].as_str(), c["app"].as_str().unwrap());
      assert_eq!(app_satisfies(req, app), c["ok"].as_bool().unwrap(), "{req:?} with app {app:?}");
    }
  }

  #[test]
  fn semver_order_with_pre_releases() {
    assert!(is_newer("1.0.0", "0.9.0"));
    assert!(is_newer("1.0.0", "1.0.0-alpha"));
    assert!(is_newer("1.0.0-beta", "1.0.0-alpha"));
    assert!(is_newer("1.0.0-alpha.2", "1.0.0-alpha.1"));
    assert!(is_newer("1.0.0-alpha.1", "1.0.0-alpha"));
    assert!(!is_newer("1.0.0", "1.0.0"));
    assert!(!is_newer("0.9.0", "1.0.0"));
  }

  #[test]
  fn later_builds_of_one_release_are_newer() {
    assert!(is_newer("0.9.0-alpha+20261017.c7171ba", "0.9.0-alpha+20261016.71e8fb7"));
    assert!(!is_newer("0.9.0-alpha+20261016.71e8fb7", "0.9.0-alpha+20261017.c7171ba"));
    assert!(is_newer("0.9.0-alpha+20261017.c7171ba", "0.9.0-alpha"));
    // Release stamps carry the UTC minute: two on one day differ, and every one sorts after a date-only stamp.
    assert!(is_newer("0.9.0-alpha+202611081530.9c9222b", "0.9.0-alpha+202611080910.a8bc02a"));
    assert!(is_newer("0.9.0-alpha+202611080910.a8bc02a", "0.9.0-alpha+20261029.6dbd852"));
    assert!(!is_newer("0.9.0-alpha+20261029.6dbd852", "0.9.0-alpha+202611080910.a8bc02a"));
    assert!(is_newer("0.9.1-alpha+20250101.aaaaaaa", "0.9.0-alpha+20261017.c7171ba"));
  }

  #[test]
  fn malformed_versions_are_never_newer() {
    assert!(!is_newer("banana", "0.9.0"));
    assert!(!is_newer("0.9.0", "banana"));
    assert_eq!(compare("", "1.0.0"), None);
  }

  #[test]
  fn requires_app_is_a_minimum_and_fails_closed() {
    assert!(app_satisfies(None, "0.1.0"));
    assert!(app_satisfies(Some(""), "0.1.0"));
    assert!(app_satisfies(Some("0.1.0"), "0.1.0"));
    assert!(app_satisfies(Some("0.1"), "0.1.3"));
    assert!(!app_satisfies(Some("1.2.0"), "1.1.9"));
    assert!(!app_satisfies(Some("soon"), "9.9.9"));
    assert!(too_old_message("Python", "1.2.0", "1.1.9").contains("needs Journeyman 1.2.0 or newer"));
  }

  #[test]
  fn version_parsing_tolerates_a_leading_v_spaces_and_short_cores() {
    assert_eq!(compare(" v1.2.3 ", "1.2.3"), Some(Ordering::Equal));
    assert_eq!(compare("1.2", "1.2.0"), Some(Ordering::Equal));
    assert_eq!(compare("2", "1.9.9"), Some(Ordering::Greater));
    // A numeric core part that is not a number never parses, so it can never be called newer.
    assert_eq!(compare("1.x.0", "1.0.0"), None);
    assert!(!is_newer("1.x.0", "1.0.0"));
  }

  #[test]
  fn pre_release_identifiers_follow_semver_precedence() {
    // Numeric identifiers rank below alphanumeric ones, and numbers compare as numbers.
    assert!(is_newer("1.0.0-alpha", "1.0.0-1"));
    assert!(is_newer("1.0.0-alpha.10", "1.0.0-alpha.9"));
    assert!(is_newer("1.0.0-rc.1", "1.0.0-beta.11"));
    assert_eq!(compare("1.0.0-alpha", "1.0.0-alpha"), Some(Ordering::Equal));
  }

  #[test]
  fn build_metadata_without_a_leading_date_does_not_outrank_anything() {
    assert_eq!(compare("1.0.0+abcdef", "1.0.0"), Some(Ordering::Equal));
    assert!(!is_newer("1.0.0+abcdef", "1.0.0+20261017.aaaaaaa"));
    assert!(is_newer("1.0.0+20261017.aaaaaaa", "1.0.0+abcdef"));
  }

  #[test]
  fn a_whitespace_only_requirement_is_no_requirement_and_an_exact_minimum_passes() {
    assert!(app_satisfies(Some("   "), "0.0.1"));
    assert!(app_satisfies(Some("1.2.0"), "1.2.0+20261101.abcdef0"));
    assert!(!app_satisfies(Some("1.2.0"), "not-a-version"));
  }
}
