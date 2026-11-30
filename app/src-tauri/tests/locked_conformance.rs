#![cfg(feature = "prismpath")]
//! Replay the frozen P1 locked-routing corpus through the PATH-DEPENDENCY kernel — every
//! `cargo test`. (Compiled only with the default kernel feature; a kernel-less shell has no
//! kernel to certify.)
//!
//! The `.mjs` half of this certification lives in `src/prismpath/conformance.test.ts`; both
//! kernels are asserted against the SAME vendored `locked_flows.json`, so a prismpath upgrade
//! that changes locked routing goes red in Journeyman's own gates instead of being discovered
//! by a learner. The path dependency floats (it compiles whatever the sibling checkout holds);
//! this test is what pins its BEHAVIOR to the corpus Journeyman vendored.

use std::collections::HashMap;

use prismpath_rs::{decode_b64_f32, parse, run_locked, Lock, RunOpts, RunState, V};

#[derive(serde::Deserialize)]
struct P1FlowCase {
    name: String,
    flow: String,
    #[serde(default)]
    script: HashMap<String, Vec<serde_json::Value>>,
    lock: serde_json::Value,
    #[serde(default, rename = "embedMap")]
    embed_map: HashMap<String, serde_json::Value>,
    expect: serde_json::Value,
    #[serde(default)]
    start: Option<String>,
    #[serde(default)]
    state: Option<serde_json::Value>,
    #[serde(default, rename = "maxSteps")]
    max_steps: Option<usize>,
    #[serde(default, rename = "humanFloor")]
    human_floor: Option<f64>,
}

#[derive(serde::Deserialize)]
struct P1FlowFile {
    cases: Vec<P1FlowCase>,
}

/// Upstream's scripted agent: outcomes consumed in visit order, the last repeats, an unscripted
/// node answers `{text: node}`, `{"__raise__": msg}` errors.
fn scripted_agent(
    script: &HashMap<String, Vec<serde_json::Value>>,
) -> impl FnMut(&str, &str, &RunState) -> Result<V, String> + '_ {
    let mut used: HashMap<String, usize> = HashMap::new();
    move |node: &str, _instruction: &str, _state: &RunState| {
        let Some(seq) = script.get(node) else {
            return Ok(V::Obj(vec![("text".to_string(), V::Str(node.to_string()))]));
        };
        let i = *used.get(node).unwrap_or(&0);
        used.insert(node.to_string(), i + 1);
        let outcome = &seq[i.min(seq.len().saturating_sub(1))];
        if let serde_json::Value::Object(o) = outcome {
            if let Some(msg) = o.get("__raise__") {
                return Err(match msg {
                    serde_json::Value::String(s) => s.clone(),
                    other => other.to_string(),
                });
            }
        }
        Ok(V::from_json(outcome))
    }
}

#[test]
fn locked_routing_matches_the_frozen_corpus_natively() {
    let raw = include_str!("../../src/prismpath/conformance/locked_flows.json");
    let file: P1FlowFile = serde_json::from_str(raw).expect("locked_flows.json parses");
    assert!(!file.cases.is_empty(), "an empty corpus certifies nothing");

    let mut failures = Vec::new();
    for fx in &file.cases {
        let graph = parse(&fx.flow);
        let lock = Lock::from_json(&fx.lock)
            .unwrap_or_else(|e| panic!("{}: lock parse error: {e}", fx.name));
        let embed_map: HashMap<String, Vec<f32>> = fx
            .embed_map
            .iter()
            .map(|(k, v)| {
                let b64 = v.as_str().expect("embedMap values are base64 strings");
                (k.clone(), decode_b64_f32(b64).expect("embedMap base64 decodes"))
            })
            .collect();
        let dim = lock.dim;

        let opts = RunOpts {
            max_steps: fx.max_steps.unwrap_or(25),
            start: fx.start.clone(),
            state: fx.state.as_ref().map(V::from_json),
            human_floor: fx.human_floor,
            // Added upstream (product line + research main both carry them); the corpus seeds nothing.
            seed_path: Vec::new(),
            seed_steps: Vec::new(),
        };

        let got = match run_locked(
            &graph,
            scripted_agent(&fx.script),
            |text: &str| {
                embed_map
                    .get(text)
                    .cloned()
                    .unwrap_or_else(|| vec![0.0f32; dim])
            },
            &lock,
            opts,
        ) {
            Ok(res) => serde_json::json!({
                "path": res.path,
                "stopped": res.stopped,
                "pending_node": res.pending.as_ref().map(|p| p.node.clone()),
                "would_pick": res.pending.as_ref().and_then(|p| p.would_pick.clone()),
            }),
            Err(e) => serde_json::json!({ "error": e.to_string() }),
        };
        let want = serde_json::json!({
            "path": fx.expect.get("path").cloned().unwrap_or(serde_json::Value::Null),
            "stopped": fx.expect.get("stopped").cloned().unwrap_or(serde_json::Value::Null),
            "pending_node": fx.expect.get("pending_node").cloned().unwrap_or(serde_json::Value::Null),
            "would_pick": fx.expect.get("would_pick").cloned().unwrap_or(serde_json::Value::Null),
        });
        if got != want {
            failures.push(format!("{}: expected {want}, got {got}", fx.name));
        }
    }
    assert!(failures.is_empty(), "P1 locked-routing drift:\n{}", failures.join("\n"));
}
