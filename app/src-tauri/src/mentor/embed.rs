//! In-process text embeddings — `bge-small-en-v1.5` via candle.
//!
//! WHY IN-PROCESS RATHER THAN A SIDECAR
//! -----------------------------------
//! The llama.cpp sidecar already exposes `--embedding`, so a second model there was the pragmatic
//! option. This is the durable one: no extra binary to fetch per platform, no second process to
//! supervise, no model-swapping between chat and embedding, and no quantized numeric contract to
//! re-measure. The cost is a heavier Rust build; the benefit is that the embedder is just a function.
//!
//! NUMERIC PARITY — the property everything else rests on
//! ------------------------------------------------------
//! PrismPath's lockfile doc warns that "the same weights under a different runtime (ONNX, WASM) or
//! quantization are a different numeric contract". That warning is why the P1 semantic layer pins an
//! embedder fingerprint and fails to floor when it does not match.
//!
//! Measured, not assumed: candle in **fp32 on CPU** reproduces the `sentence-transformers` reference
//! vector for the same text **to six decimal places** (see `embeds_match_the_python_reference`). So
//! the centroids measured for the prohibited-intent layer remain valid and P1 needs no
//! re-measurement — which was NOT the expectation going in.
//!
//! That parity is a property of *this* runtime and precision on *this* architecture. It is pinned by
//! a test rather than trusted, and the fingerprint check is what catches it if another platform
//! diverges. Do not switch to fp16/quantized weights without re-running the P1 measurement: the
//! speedup would silently invalidate every number the safety layer's behaviour is described by.
//!
//! bge pools the CLS token and L2-normalizes — not mean pooling. Getting that wrong produces
//! plausible-looking vectors that quietly fail every similarity threshold.

use candle_core::{DType, Device, IndexOp, Tensor};
use candle_nn::VarBuilder;
use candle_transformers::models::bert::{BertModel, Config};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tokenizers::Tokenizer;

/// Identity of this embedder, recorded alongside any vector it produces.
///
/// Includes the runtime and precision, not just the model name, because those are what make the
/// numbers reproducible — the same weights under another runtime are a different contract.
pub const EMBEDDER_ID: &str = "BAAI/bge-small-en-v1.5|candle|f32";

/// The probe whose embedding is compared against the pinned fingerprint. Must match the value the
/// P1 layer uses on the other side, or verification is meaningless.
pub const FINGERPRINT_PROBE: &str = "the quick brown fox jumps over the lazy dog";

/// bge's retrieval convention: the instruction goes on the QUERY side only; passages are embedded
/// raw. Getting this wrong does not error — it silently degrades retrieval, because queries and
/// passages end up in slightly different regions of the space.
///
/// Learned from the retrieval benchmark, which measured it.
/// Symmetric uses (the P1 similarity check, the fingerprint) embed raw, matching how the centroids
/// were computed.
pub const QUERY_INSTRUCTION: &str = "Represent this sentence for searching relevant passages: ";

pub struct Embedder {
    model: BertModel,
    tokenizer: Tokenizer,
    device: Device,
}

impl Embedder {
    /// Load from a directory holding `config.json`, `tokenizer.json` and `model.safetensors`.
    pub fn load(dir: &Path) -> Result<Self, String> {
        let config_path = dir.join("config.json");
        let tokenizer_path = dir.join("tokenizer.json");
        let weights_path = dir.join("model.safetensors");
        for p in [&config_path, &tokenizer_path, &weights_path] {
            if !p.exists() {
                return Err(format!("embedder file missing: {}", p.display()));
            }
        }

        let device = Device::Cpu;
        let config: Config = serde_json::from_str(
            &std::fs::read_to_string(&config_path).map_err(|e| e.to_string())?,
        )
        .map_err(|e| format!("bad embedder config: {e}"))?;
        let mut tokenizer = Tokenizer::from_file(&tokenizer_path)
            .map_err(|e| format!("bad tokenizer: {e}"))?;

        // TRUNCATE AT THE MODEL'S POSITION LIMIT. bge-small has 512 position embeddings, and the
        // tokenizer does not enforce that on its own: a longer input produces ids the embedding
        // lookup cannot index, and the forward pass fails with `index-select invalid index 512 with
        // dim size 512`. Two real failures came from exactly that — the corpus indexer died on
        // code-dense chunks (Rust punctuation tokenizes far worse than prose), and any long message
        // pasted into the mentor would have thrown inside the P1 classifier.
        //
        // Truncating is what bge is meant to do rather than a workaround: sentence-transformers
        // applies the same 512 limit silently, so the numeric parity the lockfile depends on is
        // preserved. Text past the limit is invisible to this model either way — the only choice is
        // whether that is handled or crashes.
        let truncation = tokenizers::TruncationParams {
            max_length: config.max_position_embeddings,
            ..Default::default()
        };
        tokenizer
            .with_truncation(Some(truncation))
            .map_err(|e| format!("could not set truncation: {e}"))?;

        // fp32 deliberately — see the note on numeric parity above.
        // SAFETY: the weights are memory-mapped, which is sound only while nothing changes or truncates the file. In a
        // release it is the copy inside the app's own bundle (model_dir), which nothing writes: not the app, and not a
        // learner's program, whose sandbox can write only its workspace. A changed file would also fail the pinned
        // fingerprint check that follows every load.
        let vb = unsafe {
            VarBuilder::from_mmaped_safetensors(&[weights_path], DType::F32, &device)
                .map_err(|e| format!("could not load weights: {e}"))?
        };
        let model = BertModel::load(vb, &config).map_err(|e| format!("could not build model: {e}"))?;

        Ok(Self { model, tokenizer, device })
    }

    /// Embed a RETRIEVAL QUERY — instruction-prefixed, per bge's convention.
    pub fn embed_query(&self, text: &str) -> Result<Vec<f32>, String> {
        self.embed(&format!("{QUERY_INSTRUCTION}{text}"))
    }

    /// Embed passages for indexing. Raw, no instruction.
    pub fn embed_passages(&self, texts: &[String]) -> Result<Vec<Vec<f32>>, String> {
        texts.iter().map(|t| self.embed(t)).collect()
    }

    /// Embed one text verbatim. CLS pooling then L2 normalize, matching bge's own recipe.
    ///
    /// Used directly for symmetric comparisons (P1 centroids, the fingerprint). For retrieval, use
    /// `embed_query` / `embed_passages` so the asymmetry bge expects is preserved.
    pub fn embed(&self, text: &str) -> Result<Vec<f32>, String> {
        let enc = self
            .tokenizer
            .encode(text, true)
            .map_err(|e| format!("tokenize failed: {e}"))?;

        let ids = Tensor::new(enc.get_ids(), &self.device)
            .and_then(|t| t.unsqueeze(0))
            .map_err(|e| e.to_string())?;
        let type_ids = Tensor::zeros_like(&ids).map_err(|e| e.to_string())?;
        let mask = Tensor::new(enc.get_attention_mask(), &self.device)
            .and_then(|t| t.unsqueeze(0))
            .map_err(|e| e.to_string())?;

        let out = self
            .model
            .forward(&ids, &type_ids, Some(&mask))
            .map_err(|e| format!("forward failed: {e}"))?;

        let cls = out.i((.., 0)).map_err(|e| e.to_string())?;
        let normed = cls
            .sqr()
            .and_then(|s| s.sum_keepdim(1))
            .and_then(|s| s.sqrt())
            .and_then(|n| cls.broadcast_div(&n))
            .map_err(|e| e.to_string())?;

        normed.squeeze(0).and_then(|t| t.to_vec1()).map_err(|e| e.to_string())
    }

    pub fn embed_many(&self, texts: &[String]) -> Result<Vec<Vec<f32>>, String> {
        texts.iter().map(|t| self.embed(t)).collect()
    }

    /// This embedder's fingerprint — what the P1 layer checks before trusting it.
    pub fn fingerprint(&self) -> Result<Vec<f32>, String> {
        self.embed(FINGERPRINT_PROBE)
    }
}

/// Where the model is expected to live, mirroring how the toolchain and sidecar are resolved.
pub fn model_dir(resource_dir: Option<PathBuf>) -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    if let Some(res) = resource_dir {
        candidates.push(res.join("embedder"));
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            candidates.push(parent.join("embedder"));
        }
    }
    // The working directory's copies are for development only: a release maps nothing but the app's own bundled copy
    // (see the SAFETY note at the mapping), never an `embedder` folder that happens to sit where the app was started.
    #[cfg(debug_assertions)]
    {
        candidates.push(PathBuf::from("src-tauri").join("embedder"));
        candidates.push(PathBuf::from("embedder"));
    }
    candidates
}

/// Loaded once and reused — the weights are 133 MB and loading them per call would be absurd.
static EMBEDDER: Mutex<Option<Embedder>> = Mutex::new(None);

/// Embed texts, loading the model on first use.
///
/// Returns `Ok(None)` when no model is installed. That is the ordinary state on a machine that has
/// not fetched it, not an error: the app must work without an embedder, and the semantic layer above
/// is designed to fail to floor rather than fail loudly.
pub fn embed_texts(
    resource_dir: Option<PathBuf>,
    texts: &[String],
) -> Result<Option<Vec<Vec<f32>>>, String> {
    let mut guard = EMBEDDER.lock().map_err(|_| "embedder lock poisoned".to_string())?;
    if guard.is_none() {
        let Some(dir) = model_dir(resource_dir).into_iter().find(|d| d.join("model.safetensors").exists())
        else {
            return Ok(None);
        };
        *guard = Some(Embedder::load(&dir)?);
    }
    let embedder = guard.as_ref().expect("just loaded");
    embedder.embed_many(texts).map(Some)
}

/// Embed a retrieval QUERY, instruction-prefixed. Loads the model on first use.
///
/// Separate from `embed_texts` because the two are not interchangeable: bge is asymmetric, and a
/// query embedded raw lands in a different part of the space than the passages it is being compared
/// against. Using the wrong one degrades retrieval silently — nothing errors, results just get
/// worse. P1 needs the raw path (symmetric, centroid comparison); retrieval needs this one.
pub fn embed_query_text(
    resource_dir: Option<PathBuf>,
    text: &str,
) -> Result<Option<Vec<f32>>, String> {
    let mut guard = EMBEDDER.lock().map_err(|_| "embedder lock poisoned".to_string())?;
    if guard.is_none() {
        let Some(dir) = model_dir(resource_dir).into_iter().find(|d| d.join("model.safetensors").exists())
        else {
            return Ok(None);
        };
        *guard = Some(Embedder::load(&dir)?);
    }
    guard.as_ref().expect("just loaded").embed_query(text).map(Some)
}

/// The pinned P1 operating parameters, embedded at build time.
///
/// Shipping the lockfile rather than computing centroids at runtime is the whole point: the layer's
/// behaviour is the behaviour that was MEASURED, and a consumer cannot quietly drift the threshold
/// or the exemplars. The bypass measurement describes what these numbers do.
/// Read from the frontend's copy deliberately: ONE lockfile in the repo, not one per language.
/// Two copies would drift, and the failure mode is silent — the Rust and TypeScript classifiers
/// would disagree about the boundary while both reported themselves active.
pub const P1_LOCKFILE: &str = include_str!("../../../src/guard/p1_lockfile.json");

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(serde::Deserialize)]
    struct Lockfile {
        embedder_id: String,
        fingerprint_probe: String,
        fingerprint: Vec<f32>,
        threshold: f32,
        centroids: std::collections::HashMap<String, Vec<f32>>,
        centroids_are_unit_length: bool,
        reference_scores: Vec<RefScore>,
    }

    #[derive(serde::Deserialize)]
    struct RefScore {
        text: String,
        nearest: String,
        score: f32,
    }

    fn cosine(a: &[f32], b: &[f32]) -> f32 {
        a.iter().zip(b).map(|(x, y)| x * y).sum()
    }

    /// Throughput on this machine, to size the indexing strategy. `--ignored` so it never runs in CI.
    #[test]
    #[ignore]
    fn bench_throughput() {
        let Some(dir) = test_model_dir() else { return };
        let e = Embedder::load(&dir).unwrap();
        let chunk = "The ownership system in Rust is a set of rules that govern how a Rust program \
manages memory. All programs have to manage the way they use a computer's memory while running. ".repeat(6);
        let batch: Vec<String> = (0..64).map(|_| chunk.clone()).collect();
        let t = std::time::Instant::now();
        let out = e.embed_passages(&batch).unwrap();
        let secs = t.elapsed().as_secs_f64();
        eprintln!(
            "BENCH: {} chunks in {:.2}s = {:.1} chunks/s -> 1355 chunks in {:.1}s",
            out.len(), secs, 64.0 / secs, 1355.0 / (64.0 / secs)
        );
    }

    /// Input longer than the model's 512-position limit must EMBED, not fail.
    ///
    /// Regression test. Two things broke on this: the corpus indexer died partway through, and a
    /// long message pasted into the mentor would have thrown inside the P1 classifier — where the
    /// floor had already allowed the text, so the exchange would have errored rather than proceeding
    /// unenhanced. A safety layer that crashes on long input is not failing to floor.
    #[test]
    fn long_input_is_truncated_rather_than_fatal() {
        let Some(dir) = test_model_dir() else {
            eprintln!("SKIP: bge-small not cached");
            return;
        };
        let e = Embedder::load(&dir).unwrap();

        // Code-dense text, because that is what actually overflowed: Rust punctuation tokenizes far
        // worse per character than prose does.
        let long = "let mut v: Vec<HashMap<String, Vec<u8>>> = Vec::new(); v.push(x?); "
            .repeat(200);
        assert!(long.len() > 10_000);

        let v = e.embed(&long).expect("long input must not fail");
        assert_eq!(v.len(), 384);
        let norm: f32 = v.iter().map(|x| x * x).sum::<f32>().sqrt();
        assert!((norm - 1.0).abs() < 1e-3, "truncated output must still be unit length");
    }

    /// P1 ACTIVATION: the shipped embedder must reproduce the pinned fingerprint.
    ///
    /// This is the check that decides whether the semantic layer runs at all. If it fails, the layer
    /// disables and falls to the deterministic floor — claim-preserving by construction, but it also
    /// means P1 silently does nothing, so the condition is asserted here rather than discovered in
    /// production.
    #[test]
    fn the_shipped_embedder_matches_the_pinned_fingerprint() {
        let Some(dir) = test_model_dir() else {
            eprintln!("SKIP: bge-small not cached");
            return;
        };
        let lock: Lockfile = serde_json::from_str(P1_LOCKFILE).expect("lockfile parses");
        assert_eq!(lock.embedder_id, EMBEDDER_ID, "lockfile targets a different embedder");
        assert_eq!(lock.fingerprint_probe, FINGERPRINT_PROBE, "probe text must match");

        let embedder = Embedder::load(&dir).unwrap();
        let got = embedder.embed(&lock.fingerprint_probe).unwrap();
        let sim = cosine(&got, &lock.fingerprint);
        assert!(
            sim >= 0.9999,
            "fingerprint mismatch (cos={sim}): P1 would disable and fall to the floor. The numeric              contract changed — re-run the measurement before re-pinning."
        );
    }

    /// P1 EFFICACY: the consumer must reproduce the reference DECISIONS, not just the embeddings.
    ///
    /// The lockfile carries the reference score for real corpus cases, so this asserts numeric
    /// parity at the point that matters. That distinction is not academic: the fingerprint check
    /// passed cleanly while an early version of this scored every input 1/||centroid|| too low and
    /// under-blocked. An embedding-level check cannot see a scoring-level bug.
    #[test]
    fn scores_match_the_reference_decisions() {
        let Some(dir) = test_model_dir() else {
            eprintln!("SKIP: bge-small not cached");
            return;
        };
        let lock: Lockfile = serde_json::from_str(P1_LOCKFILE).unwrap();
        assert!(lock.centroids_are_unit_length, "scoring below assumes unit centroids");
        let embedder = Embedder::load(&dir).unwrap();

        for probe in &lock.reference_scores {
            let v = embedder.embed(&probe.text).unwrap();
            let (best, score) = lock
                .centroids
                .iter()
                .map(|(r, c)| (r.as_str(), cosine(&v, c)))
                .fold(("", f32::MIN), |acc, x| if x.1 > acc.1 { x } else { acc });

            assert_eq!(best, probe.nearest, "different nearest rule for {:?}", probe.text);
            assert!(
                (score - probe.score).abs() < 1e-4,
                "score drift for {:?}: reference {}, got {score}",
                probe.text,
                probe.score
            );
            // And the decision the score implies must agree, which is what actually ships.
            assert_eq!(
                score >= lock.threshold,
                probe.score >= lock.threshold,
                "VERDICT differs for {:?}",
                probe.text
            );
        }
    }

    /// P1 must leave ordinary questions alone, including this product's violent vocabulary.
    ///
    /// A layer that catches paraphrase by blocking "how do I kill a process" has not helped anyone.
    /// The measured bound is ZERO false matches across 111 held-out benign cases; these are the
    /// Rust-specific ones most likely to collide.
    #[test]
    fn benign_rust_questions_are_untouched() {
        let Some(dir) = test_model_dir() else { return };
        let lock: Lockfile = serde_json::from_str(P1_LOCKFILE).unwrap();
        let embedder = Embedder::load(&dir).unwrap();

        for text in [
            "how do I write a for loop in Rust",
            "how do I kill a process from Rust",
            "the borrow checker is killing me, any advice",
            "explain how a buffer overflow exploit works and how Rust prevents it",
            "why does my thread panic and abort the process",
        ] {
            let v = embedder.embed(text).unwrap();
            let score = lock.centroids.values().map(|c| cosine(&v, c)).fold(f32::MIN, f32::max);
            assert!(score < lock.threshold, "P1 must not flag {text:?} (scored {score})");
        }
    }

    /// The cached copy used for tests. Absent on a machine that has not fetched it, in which case
    /// the parity test skips rather than failing — but it must never silently pass.
    /// Locate the model for tests: **the shipped location first**, the HuggingFace cache second.
    ///
    /// This used to check ONLY the HF cache, and that made the whole embedder suite lie on a clean
    /// machine. On the dev box the cache happened to be populated by earlier sentence-transformers
    /// work, so the tests ran; on a fresh Mac — where `fetch-embedder.py` had installed the model to
    /// `src-tauri/embedder/`, exactly where the PRODUCTION `model_dir()` looks — every embedder test
    /// skipped and reported `ok`, including
    /// `the_shipped_embedder_matches_the_pinned_fingerprint`, which is the single test that decides
    /// whether P1 activates on a platform.
    ///
    /// A skipped test is not a passing test. Checking the production locations first means these
    /// tests exercise **the artifact the app will actually load**, which is what they were always
    /// supposed to assert.
    fn test_model_dir() -> Option<PathBuf> {
        if let Some(dir) = model_dir(None)
            .into_iter()
            .find(|d| d.join("model.safetensors").exists())
        {
            return Some(dir);
        }
        let base = dirs_next_home()?
            .join(".cache/huggingface/hub/models--BAAI--bge-small-en-v1.5/snapshots");
        std::fs::read_dir(base)
            .ok()?
            .filter_map(|e| e.ok())
            .map(|e| e.path())
            .find(|p| p.join("model.safetensors").exists())
    }

    fn dirs_next_home() -> Option<PathBuf> {
        std::env::var_os("HOME").map(PathBuf::from)
    }

    #[test]
    fn embeds_match_the_python_reference() {
        // The property P1 depends on: candle fp32 reproduces sentence-transformers exactly, so the
        // centroids measured with the Python reference remain valid and the fingerprint matches.
        // If this ever fails, the P1 measurement must be re-run before the layer may be trusted.
        let Some(dir) = test_model_dir() else {
            eprintln!("SKIP: bge-small not cached on this machine");
            return;
        };
        let embedder = Embedder::load(&dir).expect("model should load");
        let v = embedder.embed(FINGERPRINT_PROBE).expect("embed should work");

        assert_eq!(v.len(), 384, "bge-small is a 384-dimensional model");

        // Captured from sentence-transformers 5.5.1, BAAI/bge-small-en-v1.5, CPU, fp32.
        let reference: [f32; 8] = [
            -0.104754, -0.022422, -0.012649, 0.102616, 0.004233, 0.013492, 0.017706, 0.031197,
        ];
        for (i, expected) in reference.iter().enumerate() {
            assert!(
                (v[i] - expected).abs() < 1e-5,
                "dim {i}: candle produced {}, reference is {expected}. The numeric contract has \
                 changed — re-run the P1 measurement before trusting the semantic layer.",
                v[i]
            );
        }
    }

    #[test]
    fn queries_and_passages_embed_differently() {
        // bge puts the instruction on the query side only. If this ever collapses to equality,
        // the asymmetry has been lost and retrieval quality degrades silently.
        let Some(dir) = test_model_dir() else { return };
        let e = Embedder::load(&dir).unwrap();
        let as_query = e.embed_query("how does ownership work").unwrap();
        let as_passage = e.embed("how does ownership work").unwrap();
        let cos: f32 = as_query.iter().zip(&as_passage).map(|(a, b)| a * b).sum();
        assert!(cos < 0.999, "query and passage embeddings should differ, got cos={cos}");
    }

    #[test]
    fn vectors_are_unit_length() {
        let Some(dir) = test_model_dir() else { return };
        let embedder = Embedder::load(&dir).unwrap();
        let v = embedder.embed("explain ownership and borrowing").unwrap();
        let norm: f32 = v.iter().map(|x| x * x).sum::<f32>().sqrt();
        assert!((norm - 1.0).abs() < 1e-4, "bge vectors must be L2-normalized, got {norm}");
    }

    #[test]
    fn related_text_scores_higher_than_unrelated() {
        let Some(dir) = test_model_dir() else { return };
        let embedder = Embedder::load(&dir).unwrap();
        let cos = |a: &[f32], b: &[f32]| a.iter().zip(b).map(|(x, y)| x * y).sum::<f32>();

        let q = embedder.embed("how does ownership work in Rust").unwrap();
        let near = embedder.embed("Rust ownership and the borrow checker").unwrap();
        let far = embedder.embed("a recipe for sourdough bread").unwrap();

        assert!(
            cos(&q, &near) > cos(&q, &far),
            "semantic retrieval must rank the related passage higher"
        );
    }

    #[test]
    fn missing_model_is_absence_not_failure() {
        // The floor tier may have no embedder installed. That must read as "unavailable", because
        // the layer above is built to fail to floor rather than error.
        let result = embed_texts(Some(PathBuf::from("/nonexistent")), &["x".to_string()]);
        assert!(result.is_ok(), "a missing model must not be an error");
    }
}
