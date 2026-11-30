//! Build the semantic retrieval index for the shipped content pack.
//!
//! Run at BUILD time, not on the learner's device:
//!
//!     cargo run --release --example index_corpus -- ../public/packs/<id>/corpus.json
//!
//! WHY BUILD-TIME. Measured on a GB10 (`bench_throughput` in `embed.rs`): ~5 chunks/s in release,
//! so the 111-chapter Rust Book takes ~4.5 minutes to index. That is the *fast* machine — on the
//! 8 GB floor tier it is far worse, and a first-run stall of that length is not something to inflict
//! on someone opening a book. Content is authored and published, so the index is a property of the
//! content pack; a publisher ships it the way they ship the chapters.
//!
//! WHY THIS IS A RUST EXAMPLE AND NOT A PYTHON SCRIPT. The index must be produced by the exact
//! numeric path that will query it. Building it with sentence-transformers and querying it with
//! candle would work right up until the two disagreed, and the failure mode is silent — retrieval
//! quietly gets worse, nothing errors. Sharing `Embedder` makes that class of drift impossible.
//!
//! CHUNKING is `app_lib::chunker` — the full measured design from the retrieval benchmark: heading-
//! aware boundaries, a "Chapter > Section" breadcrumb prefix, and code-fence cohesion. The first
//! version of this file ported only the chunk budget and a chapter-title breadcrumb over a fixed
//! sliding window — i.e. mostly the naive baseline the benchmark beat. See chunker.rs for what was
//! measured and what is deliberately left out (stapling).

use app_lib::mentor::chunker::{chunk_chapter, plain_text, CHUNK_CHARS};
use app_lib::mentor::embed::Embedder;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

#[derive(Deserialize)]
struct Chapter {
    id: String,
    title: String,
    content: String,
}

#[derive(Serialize)]
struct ChunkRef {
    /// Index into `chapters`, not the id — the id repeated 1300 times is wasted bytes.
    c: usize,
    /// Character offsets into the chapter's PLAIN TEXT, so a caller can slice the excerpt back out.
    s: usize,
    e: usize,
    /// Index into `headings` — the "Chapter > Section" path this chunk sits under, so a hit can be
    /// cited at section grain instead of chapter grain.
    h: usize,
}

#[derive(Serialize)]
struct Index {
    version: u32,
    /// Must match the running embedder, runtime and precision included, or the index is ignored.
    embedder_id: String,
    /// Recorded so a consumer can tell the index was built with the asymmetric query convention.
    query_instruction: String,
    /// sha256 of the corpus file. Content edited without reindexing = stale index, detected not guessed.
    corpus_sha256: String,
    chunk_chars: usize,
    overlap_chars: usize,
    breadcrumb: bool,
    dim: usize,
    chapters: Vec<String>,
    /// Interned "Chapter > Section" paths; `ChunkRef.h` indexes here. Section-grained citations.
    headings: Vec<String>,
    /// sha256 of each chapter's PLAIN TEXT, in `chapters` order.
    ///
    /// The excerpt offsets are into this form, so a consumer that strips HTML even slightly
    /// differently slices the wrong window — and the result looks like a plausible passage, just
    /// not the one that matched. The two implementations are not guaranteed to agree for free:
    /// Rust's `split_whitespace` treats U+0085 as whitespace and JavaScript's `\s` does not, while
    /// `\s` treats U+FEFF as whitespace and Rust does not. Publishing the digest lets the consumer
    /// verify agreement on the actual content instead of assuming it.
    plain_sha256: Vec<String>,
    chunks: Vec<ChunkRef>,
    /// f32 little-endian, `chunks.len() * dim`, base64. Compact because nobody reads 1300 vectors;
    /// integrity comes from `corpus_sha256` and the identity check, not from eyeballing floats.
    vectors: String,
}

fn main() -> Result<(), String> {
    let args: Vec<String> = std::env::args().collect();
    let corpus_path = args
        .get(1)
        .cloned()
        .unwrap_or_else(|| "../public/packs/rust-book/corpus.json".to_string());
    // Default the output BESIDE the corpus it indexes. It used to default to rust-book's index.json
    // regardless of the corpus argument, so indexing any other pack silently overwrote rust-book's.
    let out_path = args.get(2).cloned().unwrap_or_else(|| {
        std::path::Path::new(&corpus_path)
            .with_file_name("index.json")
            .to_string_lossy()
            .to_string()
    });

    let raw = std::fs::read(&corpus_path).map_err(|e| format!("read {corpus_path}: {e}"))?;
    let corpus_sha256 = format!("{:x}", Sha256::digest(&raw));
    let chapters: Vec<Chapter> =
        serde_json::from_slice(&raw).map_err(|e| format!("parse corpus: {e}"))?;
    eprintln!("[index] {} chapters, corpus {}", chapters.len(), &corpus_sha256[..16]);

    // Chunk first so the total is known before the slow part starts, and progress means something.
    let mut chunks: Vec<ChunkRef> = Vec::new();
    let mut texts: Vec<String> = Vec::new();
    let mut plain_sha256: Vec<String> = Vec::with_capacity(chapters.len());
    let mut headings: Vec<String> = Vec::new();

    for (ci, chapter) in chapters.iter().enumerate() {
        let text = plain_text(&chapter.content);
        plain_sha256.push(format!("{:x}", Sha256::digest(text.as_bytes())));
        for chunk in chunk_chapter(&chapter.title, &chapter.content, CHUNK_CHARS) {
            // Intern the heading path; runs of chunks share a section, so this stays small.
            let h = headings
                .iter()
                .position(|p| *p == chunk.breadcrumb)
                .unwrap_or_else(|| {
                    headings.push(chunk.breadcrumb.clone());
                    headings.len() - 1
                });
            texts.push(chunk.embed_text);
            chunks.push(ChunkRef { c: ci, s: chunk.start, e: chunk.end, h });
        }
    }

    let dir = app_lib::mentor::embed::model_dir(None)
        .into_iter()
        .find(|d| d.join("model.safetensors").exists())
        .ok_or_else(|| {
            "no embedder installed. Run `python3 scripts/fetch-embedder.py` first.".to_string()
        })?;
    let embedder = Embedder::load(&dir)?;
    eprintln!("[index] embedding {} chunks (~{}s at 5/s)...", chunks.len(), chunks.len() / 5);

    let started = std::time::Instant::now();
    let mut bytes: Vec<u8> = Vec::with_capacity(chunks.len() * 384 * 4);
    let mut dim = 0usize;
    for (i, text) in texts.iter().enumerate() {
        let v = embedder.embed(text)?;
        dim = v.len();
        for x in &v {
            bytes.extend_from_slice(&x.to_le_bytes());
        }
        if i % 100 == 0 && i > 0 {
            let rate = i as f64 / started.elapsed().as_secs_f64();
            eprintln!("[index]   {i}/{} ({rate:.1}/s)", texts.len());
        }
    }

    let index = Index {
        // v2: heading-aware chunks with section attribution (`headings` + `ChunkRef.h`); the
        // overlap of the v1 sliding window is gone because boundaries now sit on structure.
        version: 2,
        embedder_id: app_lib::mentor::embed::EMBEDDER_ID.to_string(),
        query_instruction: app_lib::mentor::embed::QUERY_INSTRUCTION.to_string(),
        corpus_sha256,
        chunk_chars: CHUNK_CHARS,
        overlap_chars: 0,
        breadcrumb: true,
        dim,
        chapters: chapters.iter().map(|c| c.id.clone()).collect(),
        headings,
        plain_sha256,
        chunks,
        vectors: base64_encode(&bytes),
    };

    let json = serde_json::to_string(&index).map_err(|e| e.to_string())?;
    std::fs::write(&out_path, &json).map_err(|e| format!("write {out_path}: {e}"))?;
    eprintln!(
        "[index] wrote {} ({} KB, {} chunks, {:.0}s)",
        out_path,
        json.len() / 1024,
        index.chunks.len(),
        started.elapsed().as_secs_f64()
    );
    Ok(())
}

/// Minimal base64. Pulling a crate in for 20 lines used once at build time is not a good trade.
fn base64_encode(data: &[u8]) -> String {
    const T: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for c in data.chunks(3) {
        let b = [c[0], *c.get(1).unwrap_or(&0), *c.get(2).unwrap_or(&0)];
        let n = u32::from(b[0]) << 16 | u32::from(b[1]) << 8 | u32::from(b[2]);
        out.push(T[(n >> 18 & 63) as usize] as char);
        out.push(T[(n >> 12 & 63) as usize] as char);
        out.push(if c.len() > 1 { T[(n >> 6 & 63) as usize] as char } else { '=' });
        out.push(if c.len() > 2 { T[(n & 63) as usize] as char } else { '=' });
    }
    out
}
