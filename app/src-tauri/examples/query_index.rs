//! Query the built index from the command line — the tool for checking retrieval quality by hand.
//!
//!     cargo run --release --example query_index -- "how do I give away a value"
//!
//! Prints the top matches with their scores, and the LEXICAL pick alongside, because the only
//! question worth asking of a retrieval tier is where it differs from the free one it sits above.

use std::collections::HashSet;

use app_lib::mentor::embed::{model_dir, Embedder};
use serde::Deserialize;

#[derive(Deserialize)]
struct Index {
    embedder_id: String,
    dim: usize,
    chapters: Vec<String>,
    /// v2: interned "Chapter > Section" paths.
    #[serde(default)]
    headings: Vec<String>,
    chunks: Vec<Chunk>,
    vectors: String,
}

#[derive(Deserialize)]
struct Chunk {
    c: usize,
    s: usize,
    #[allow(dead_code)]
    e: usize,
    /// v2: index into `headings`.
    h: Option<usize>,
}

#[derive(Deserialize)]
struct Chapter {
    id: String,
    title: String,
    content: String,
}

fn main() -> Result<(), String> {
    let query = std::env::args().skip(1).collect::<Vec<_>>().join(" ");
    if query.is_empty() {
        return Err("usage: query_index -- \"your question\"".into());
    }

    let index: Index = serde_json::from_slice(
        &std::fs::read("../public/packs/rust-book/index.json").map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    let chapters: Vec<Chapter> = serde_json::from_slice(
        &std::fs::read("../public/packs/rust-book/corpus.json").map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;

    let bytes = base64_decode(&index.vectors)?;
    let floats: Vec<f32> = bytes
        .chunks_exact(4)
        .map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]]))
        .collect();

    let dir = model_dir(None)
        .into_iter()
        .find(|d| d.join("model.safetensors").exists())
        .ok_or("no embedder installed")?;
    let embedder = Embedder::load(&dir)?;
    // The asymmetric path, matching how the index was built. Using the raw one here would quietly
    // degrade every score.
    let q = embedder.embed_query(&query)?;

    let mut scored: Vec<(f32, usize)> = (0..index.chunks.len())
        .map(|k| {
            let off = k * index.dim;
            let s: f32 = (0..index.dim).map(|d| q[d] * floats[off + d]).sum();
            (s, k)
        })
        .collect();
    scored.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap());

    println!("query:    {query:?}");
    println!("embedder: {}\n", index.embedder_id);
    println!("SEMANTIC top 3:");
    for (score, k) in scored.iter().take(3) {
        let chunk = &index.chunks[*k];
        // Prefer the section path (v2) — attribution at the grain retrieval actually works at.
        let label = chunk
            .h
            .and_then(|h| index.headings.get(h).cloned())
            .unwrap_or_else(|| {
                chapters
                    .iter()
                    .find(|c| c.id == index.chapters[chunk.c])
                    .map(|c| c.title.clone())
                    .unwrap_or_else(|| "?".into())
            });
        println!("  {score:.4}  {label}  (chunk @{})", chunk.s);
    }

    println!("\nLEXICAL pick (the floor signal):");
    let (title, per_word) = lexical_best(&query, &chapters);
    println!("  perWord {per_word:.3}  {title}");
    Ok(())
}

/// A faithful-enough port of `retrieveWithScore` for comparison: distinct meaningful terms present.
fn lexical_best(query: &str, chapters: &[Chapter]) -> (String, f64) {
    const STOP: &[&str] = &[
        "the", "and", "for", "how", "what", "does", "did", "you", "your", "with", "that", "this",
        "can", "are", "was", "its", "from", "into", "when", "why", "who", "all", "any", "but",
    ];
    let words: Vec<String> = query
        .to_lowercase()
        .chars()
        .map(|c| if c.is_alphanumeric() { c } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .filter(|w| w.len() > 2 && !STOP.contains(w))
        .map(str::to_string)
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();

    let mut best = (String::from("?"), 0.0);
    for ch in chapters {
        let hay = format!("{} {}", ch.title, ch.content).to_lowercase();
        let matched = words.iter().filter(|w| hay.contains(w.as_str())).count();
        let per_word = if words.is_empty() { 0.0 } else { matched as f64 / words.len() as f64 };
        if per_word > best.1 {
            best = (ch.title.clone(), per_word);
        }
    }
    best
}

fn base64_decode(s: &str) -> Result<Vec<u8>, String> {
    const T: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut rev = [255u8; 256];
    for (i, c) in T.iter().enumerate() {
        rev[*c as usize] = i as u8;
    }
    let clean: Vec<u8> = s.bytes().filter(|b| *b != b'=' && !b.is_ascii_whitespace()).collect();
    let mut out = Vec::with_capacity(clean.len() / 4 * 3);
    for group in clean.chunks(4) {
        let mut n = 0u32;
        for (i, b) in group.iter().enumerate() {
            let v = rev[*b as usize];
            if v == 255 {
                return Err(format!("bad base64 byte {b}"));
            }
            n |= u32::from(v) << (18 - 6 * i);
        }
        let take = group.len() - 1;
        for i in 0..take {
            out.push(((n >> (16 - 8 * i)) & 0xff) as u8);
        }
    }
    Ok(out)
}
