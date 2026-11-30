//! The Guided Path's flow kernel, native — prismpath-rs behind three Tauri commands.
//!
//! THE SWAP AND ITS SHAPE. The Guided Path originally ran on the vendored `.mjs` kernel inside the
//! webview. Both kernels are certified against the same frozen conformance corpus (1067/1067
//! predicates, 27/27 flows — `prismpath-rs/CONFORMANCE.md`), so either can serve any scenario;
//! this module makes the NATIVE kernel the authority when the shell is present, and the frontend
//! falls back to the `.mjs` kernel when it is not (vitest, `vite dev` in a browser). The corpus is
//! what makes that split safe: two implementations, one spec, bit-for-bit.
//!
//! WHY EDGES ARRIVE PRE-CLASSIFIED. The TypeScript layer used to re-derive edge facts itself —
//! including a hand-rolled `condition.replace(/^on event\s*/i, "")` that silently re-implemented
//! the kernel's `event_name`. Re-implementation is where cross-language drift is born, so the
//! serialized graph carries every classification the UI needs (`is_event`, `event_name`,
//! `is_error`, `is_deterministic`) and the frontend never interprets a condition string again.
//! The `.mjs` fallback adapter builds the identical shape from the kernel's own exported
//! classifiers, and a shared fixture (`guided_path.expected.json`) is asserted from BOTH sides so
//! the two serializations cannot drift apart unnoticed.
//!
//! STATELESS BY DESIGN. The lesson document is ~65 lines; parsing it per call costs nothing
//! measurable, and statelessness means no session lifetimes crossing the Tauri bridge. The
//! learner's position lives where it always did — in the UI — and the kernel is consulted as a
//! pure function, exactly the discipline the flow document itself embodies.

use prismpath_rs as pp;
use serde::Serialize;
use std::collections::HashMap;

/// The bundled lesson — read from the FRONTEND's copy, the same single-source discipline as the
/// P1 lockfile: two copies of a routing-relevant document would drift silently.
pub const GUIDED_PATH_FLOW: &str = include_str!("../../src/flows/__fixtures__/guided_path.md");

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EdgeInfo {
    pub target: String,
    pub condition: String,
    pub is_event: bool,
    /// The kernel's `event_name` when `is_event` — never a frontend regex again.
    pub event_name: Option<String>,
    pub is_error: bool,
    pub is_deterministic: bool,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NodeInfo {
    pub instruction: String,
    pub edges: Vec<EdgeInfo>,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GraphInfo {
    pub name: String,
    pub start: String,
    pub nodes: HashMap<String, NodeInfo>,
}

fn serialize_graph(g: &pp::Graph) -> GraphInfo {
    let nodes = g
        .nodes
        .iter()
        .map(|(name, node)| {
            let edges = node
                .edges
                .iter()
                .map(|(target, cond)| EdgeInfo {
                    target: target.clone(),
                    condition: cond.clone(),
                    is_event: pp::is_event(cond),
                    event_name: pp::is_event(cond).then(|| pp::event_name(cond)),
                    is_error: pp::is_error(cond),
                    is_deterministic: pp::is_deterministic(cond),
                })
                .collect();
            (name.clone(), NodeInfo { instruction: node.instruction.clone(), edges })
        })
        .collect();
    GraphInfo { name: g.name.clone(), start: g.start.clone(), nodes }
}

fn graph_of(flow_text: &Option<String>) -> pp::Graph {
    pp::parse(flow_text.as_deref().unwrap_or(GUIDED_PATH_FLOW))
}

/// Parse a flow document (the bundled lesson when `flow_text` is absent) into the serialized
/// shape the UI renders from.
#[tauri::command]
pub fn flow_graph(flow_text: Option<String>) -> GraphInfo {
    serialize_graph(&graph_of(&flow_text))
}

/// Deliver an event at the learner's current step. `None` when the event does not apply there —
/// the kernel decides, so a stray signal (a cargo run while still on step 1) is ignored rather
/// than skipping ahead.
#[tauri::command]
pub fn flow_advance(flow_text: Option<String>, current: String, event: String) -> Option<String> {
    let graph = graph_of(&flow_text);
    pp::event_target(&graph, &current, &event).map(str::to_string)
}

/// Authoring validation: everything that would make the kernel refuse or ignore parts of a flow.
/// Returns problems, not a verdict — an educator editing the lesson wants the list. A library check (the lesson
/// certification tests and `examples/probe.rs`), not a command: nothing in the window called it.
pub fn flow_check(flow_text: Option<String>) -> Vec<String> {
    let graph = graph_of(&flow_text);
    let mut problems: Vec<String> = pp::portability_violations(&graph)
        .into_iter()
        .map(|v| {
            format!(
                "semantic edge [{}] -> {} ({:?}): needs a model tier this flow must not require",
                v.node, v.target, v.condition
            )
        })
        .collect();
    let mut names: Vec<&String> = graph.nodes.keys().collect();
    names.sort();
    for name in names {
        for (_, cond) in &graph.nodes[name].edges {
            problems.extend(pp::check_predicate(cond));
        }
    }
    problems
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Both serializers — this one and the `.mjs` adapter in `kernelClient.ts` — assert against
    /// the same committed fixture. If either drifts, one side's gate goes red; without this, the
    /// two backends could disagree about the SHAPE while both kernels agree about the semantics.
    #[test]
    fn serialized_lesson_matches_the_shared_fixture() {
        let expected: serde_json::Value = serde_json::from_str(include_str!(
            "../../src/flows/__fixtures__/guided_path.expected.json"
        ))
        .expect("fixture parses");
        let got = serde_json::to_value(flow_graph(None)).unwrap();
        assert_eq!(
            got, expected,
            "the native serialization no longer matches guided_path.expected.json — \
             regenerate it deliberately (npm run flows:fixture) and let the vitest side vote too"
        );
    }

    /// The lesson itself must be one the kernel would never refuse: every edge decidable.
    #[test]
    fn bundled_lesson_is_clean() {
        assert_eq!(flow_check(None), Vec::<String>::new());
    }

    /// Every authored lesson (`src/flows/lessons/*.md`) serializes to its committed golden and is
    /// one the kernel would never refuse — the same dual-kernel certification as the bundled
    /// fixture, extended over the whole authored set. The vitest side asserts the identical
    /// goldens through the `.mjs` kernel (`lessons.test.ts`); `flows:validate` is the authoring
    /// gate that wrote them.
    #[test]
    fn authored_lessons_match_their_goldens_natively() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../public/packs/rust-book/lessons");
        if !dir.exists() {
            return; // no lessons authored yet — the vitest side pins the same absence
        }
        let mut checked = 0usize;
        for entry in std::fs::read_dir(&dir).expect("lessons dir readable") {
            let path = entry.expect("dir entry").path();
            if path.extension().and_then(|e| e.to_str()) != Some("md") {
                continue;
            }
            let text = std::fs::read_to_string(&path).expect("lesson readable");
            let golden_path = path.with_extension("expected.json");
            let golden: serde_json::Value = serde_json::from_str(
                &std::fs::read_to_string(&golden_path)
                    .unwrap_or_else(|_| panic!("{golden_path:?} missing — run flows:validate")),
            )
            .expect("golden parses");
            let got = serde_json::to_value(flow_graph(Some(text.clone()))).unwrap();
            assert_eq!(
                got, golden,
                "{path:?}: native serialization drifted from the golden — \
                 regenerate deliberately (flows:validate --update-goldens) and let vitest vote too"
            );
            assert_eq!(
                flow_check(Some(text)),
                Vec::<String>::new(),
                "{path:?}: the kernel reports problems in a committed lesson"
            );
            checked += 1;
        }
        // Non-vacuity: if lessons exist, this test must have actually compared them.
        let md_count = std::fs::read_dir(&dir)
            .unwrap()
            .filter(|e| {
                e.as_ref().unwrap().path().extension().and_then(|x| x.to_str()) == Some("md")
            })
            .count();
        assert_eq!(checked, md_count, "some lessons were skipped");
    }

    /// The full lesson path, driven by the events the app actually emits.
    #[test]
    fn events_walk_the_lesson_to_completion() {
        let g = graph_of(&None);
        let mut node = g.start.clone();
        for ev in ["main_rs_opened", "cargo_check_passed", "mentor_replied"] {
            if let Some(next) = pp::event_target(&g, &node, ev) {
                node = next.to_string();
            }
        }
        assert!(
            g.nodes[&node].edges.is_empty(),
            "the canonical event sequence should land on a terminal step, got {node:?}"
        );
    }

    /// A stray event must be a no-op, not a skip-ahead.
    #[test]
    fn stray_events_do_not_advance() {
        let g = graph_of(&None);
        assert_eq!(pp::event_target(&g, &g.start, "cargo_run_ok"), None);
        assert_eq!(flow_advance(None, g.start.clone(), "nonsense_event".into()), None);
    }
}
