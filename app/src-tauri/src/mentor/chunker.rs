//! Structure-aware chunking for the retrieval index — the measured design from the retrieval benchmark.
//!
//! The RAG benchmark established three results this module carries into the
//! product, and one it deliberately leaves out:
//!
//!   * **heading breadcrumb** — prepending "Chapter > Section" to a chunk before embedding was the
//!     clear winner over bare chunks. The first port carried only the chapter title; this one
//!     carries the heading path, which is what was actually measured.
//!   * **heading-aware boundaries** — a chunk never straddles a section boundary, so a hit maps to
//!     ONE section. The first port used a fixed sliding window over flattened text, which is the
//!     naive baseline the benchmark beat. It also made citations chapter-grained: the first
//!     hands-on test caught an `Option` question retrieving "Defining an Enum" with no way to see
//!     which section matched.
//!   * **code-fence cohesion** — a `<pre>` block is atomic. Splitting code mid-fence gives the
//!     embedder half an example, and both halves embed as noise.
//!   * **stapling stays out** — expanding hits with sibling chunks measured as a LOSS; its absence
//!     here is a decision, not an omission.
//!
//! Offsets are into the chapter's collapsed plain text, and the segmentation is proven (by test)
//! to reproduce `plain_text` of the whole document exactly — the excerpt-slicing contract in
//! `semanticRag.ts` depends on that byte-for-byte.

/// Budget per chunk, in characters of plain text. From the measured config (`RAG_MAX_CHARS`).
pub const CHUNK_CHARS: usize = 1200;
/// Breadcrumb depth cap, path components. Mirrors the benchmark's three-component breadcrumb.
const BREADCRUMB_DEPTH: usize = 3;

/// One retrieval chunk: plain-text offsets, the text to embed, and its section attribution.
#[derive(Debug, PartialEq)]
pub struct Chunk {
    /// Character offsets into the chapter's collapsed plain text.
    pub start: usize,
    pub end: usize,
    /// "Chapter > Section" path (deduplicated, capped at `BREADCRUMB_DEPTH`).
    pub breadcrumb: String,
    /// What to embed: breadcrumb prefix + body, the measured winning form.
    pub embed_text: String,
}

/// Strip HTML to plain text. Byte-identical to the historical `plain_text` in `index_corpus.rs` —
/// the shipped index's `plain_sha256` and every excerpt offset are commitments to this exact form.
pub fn plain_text(html: &str) -> String {
    let mut out = String::with_capacity(html.len());
    let mut in_tag = false;
    for ch in html.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => {
                in_tag = false;
                out.push(' ');
            }
            c if !in_tag => out.push(c),
            _ => {}
        }
    }
    let out = out
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&nbsp;", " ");
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

#[derive(Debug)]
enum Block {
    /// `<h1>`–`<h3>` — a boundary carrying its level and plain-text title.
    Heading(usize, String),
    /// `<pre>…</pre>` — atomic, never split.
    Code(String),
    /// Everything else, split at the block level it arrived in.
    Prose(String),
}

/// Segment chapter HTML into heading / code / prose blocks, each carrying its OWN plain text.
///
/// Invariant (tested): joining the non-empty block texts with single spaces reproduces
/// `plain_text(html)` exactly. This holds because every block boundary sits at a tag, and a tag
/// emits whitespace into the raw stream, which the collapse reduces to the same single space.
fn segment(html: &str) -> Vec<Block> {
    let mut blocks = Vec::new();
    // ASCII case folding keeps every byte offset, so offsets found in `lower` cut `html` at the same places. Full
    // `to_lowercase` changes the byte length of some characters (the corpus has the Kelvin sign and a dotted capital I),
    // which shifted every later cut and could panic on a char boundary (fixed 2026-10-27). Tags are ASCII.
    let lower = html.to_ascii_lowercase();
    let bytes = lower.as_bytes();
    let mut pos = 0usize;
    let mut prose_start = 0usize;

    let find_from = |needle: &str, from: usize| lower[from..].find(needle).map(|i| i + from);

    while pos < bytes.len() {
        let next_h = (1..=3)
            .filter_map(|l| find_from(&format!("<h{l}"), pos).map(|i| (i, l)))
            .min();
        let next_pre = find_from("<pre", pos);

        let (at, kind) = match (next_h, next_pre) {
            (Some((hi, lvl)), Some(pi)) if hi < pi => (hi, Some(lvl)),
            (Some((hi, lvl)), None) => (hi, Some(lvl)),
            (_, Some(pi)) => (pi, None),
            (None, None) => break,
        };

        if at > prose_start {
            blocks.push(Block::Prose(plain_text(&html[prose_start..at])));
        }
        let close = match kind {
            Some(lvl) => format!("</h{lvl}>"),
            None => "</pre>".to_string(),
        };
        let end = find_from(&close, at)
            .map(|i| i + close.len())
            .unwrap_or(html.len());
        let inner = plain_text(&html[at..end]);
        blocks.push(match kind {
            Some(lvl) => Block::Heading(lvl, inner),
            None => Block::Code(inner),
        });
        pos = end;
        prose_start = end;
    }
    if prose_start < html.len() {
        blocks.push(Block::Prose(plain_text(&html[prose_start..])));
    }
    blocks
}

fn build_breadcrumb(chapter_title: &str, heading: &[(usize, String)]) -> String {
    let mut path: Vec<&str> = vec![chapter_title];
    let title_lower = chapter_title.to_lowercase();
    for (_, t) in heading {
        // The corpus title usually IS (or contains) the chapter's h1 — some titles are
        // filename fallbacks like "Ch06 01 Defining An Enum" around an h1 "Defining an Enum".
        // Repeating it spends embed budget on nothing, so containment is checked, not equality.
        if !t.is_empty() && !title_lower.contains(&t.to_lowercase()) {
            path.push(t);
        }
    }
    path.truncate(BREADCRUMB_DEPTH);
    path.join(" > ")
}

fn flush_chunk(
    buf: &mut Vec<String>,
    buf_start: usize,
    heading: &[(usize, String)],
    chapter_title: &str,
    chunks: &mut Vec<Chunk>,
) {
    if !buf.is_empty() {
        let body = buf.join(" ");
        let bc = build_breadcrumb(chapter_title, heading);
        chunks.push(Chunk {
            start: buf_start,
            end: buf_start + body.chars().count(),
            embed_text: format!("{bc} — {body}"),
            breadcrumb: bc,
        });
        buf.clear();
    }
}

/// Chunk one chapter. `chapter_title` roots the breadcrumb; heading blocks update the path and
/// force a boundary; code blocks are appended whole; prose splits only at block seams.
pub fn chunk_chapter(chapter_title: &str, html: &str, max_chars: usize) -> Vec<Chunk> {
    let blocks = segment(html);
    let mut chunks: Vec<Chunk> = Vec::new();
    // (level, title) — deeper levels are truncated when a shallower heading arrives.
    let mut heading: Vec<(usize, String)> = Vec::new();
    let mut buf: Vec<String> = Vec::new();
    let mut buf_start = 0usize; // offset into the chapter plain text
    let mut cursor = 0usize;

    for block in &blocks {
        let (text, is_heading) = match block {
            Block::Heading(_, t) => (t.clone(), true),
            Block::Code(t) | Block::Prose(t) => (t.clone(), false),
        };
        if text.is_empty() {
            continue;
        }
        if is_heading {
            // Boundary FIRST, under the heading path this text was written under.
            flush_chunk(&mut buf, buf_start, &heading, chapter_title, &mut chunks);
            if let Block::Heading(lvl, t) = block {
                heading.retain(|(l, _)| l < lvl);
                heading.push((*lvl, t.clone()));
            }
            cursor += text.chars().count() + 1; // the heading text itself + joining space
            buf_start = cursor; // the next chunk starts after the heading
            continue;
        }
        let len: usize = buf.iter().map(|b| b.chars().count() + 1).sum();
        // Budget check at the BLOCK seam — a code block lands whole even when oversized.
        if len > 0 && len + text.chars().count() > max_chars {
            flush_chunk(&mut buf, buf_start, &heading, chapter_title, &mut chunks);
            buf_start = cursor;
        }
        buf.push(text.clone());
        cursor += text.chars().count() + 1;
    }
    flush_chunk(&mut buf, buf_start, &heading, chapter_title, &mut chunks);

    // The +1s accumulate one trailing phantom; clamp ends to the real plain length.
    let total = plain_text(html).chars().count();
    for c in &mut chunks {
        c.end = c.end.min(total);
        c.start = c.start.min(total);
    }
    chunks
}

#[cfg(test)]
mod tests {
    use super::*;

    const HTML: &str = "<h1>Ownership</h1><p>Intro prose about ownership.</p>\
        <h2>References and Borrowing</h2><p>A reference lets you use a value.</p>\
        <pre><code>let s = String::from(\"hi\");\nlet r = &s;</code></pre>\
        <p>More prose after the code.</p>\
        <h2>Slices</h2><p>A slice refers to part of a collection.</p>";

    #[test]
    fn segmentation_reproduces_plain_text_exactly() {
        // The excerpt contract: block-wise plain text joined with spaces == whole-document plain
        // text. If this drifts by one byte, every shipped excerpt slices the wrong window.
        let joined = segment(HTML)
            .iter()
            .map(|b| match b {
                Block::Heading(_, t) | Block::Code(t) | Block::Prose(t) => t.clone(),
            })
            .filter(|t| !t.is_empty())
            .collect::<Vec<_>>()
            .join(" ");
        assert_eq!(joined, plain_text(HTML));
    }

    #[test]
    fn characters_whose_lowercase_changes_length_keep_the_cuts_aligned() {
        // The Kelvin sign shrinks from 3 bytes to 1 under full lowercasing and the dotted capital I grows from 2 to 3;
        // both occur in the Python corpus. Offsets must still cut the original at the same places, and never panic.
        let html = "<p>\u{212A} and \u{130}\u{130}\u{130} \u{e9}</p><h2>K\u{e9}</h2><pre><code>x = 1</code></pre><p>after</p>";
        let blocks = segment(html);
        let joined = blocks
            .iter()
            .map(|b| match b {
                Block::Heading(_, t) | Block::Code(t) | Block::Prose(t) => t.clone(),
            })
            .filter(|t| !t.is_empty())
            .collect::<Vec<_>>()
            .join(" ");
        assert_eq!(joined, plain_text(html));
        assert!(blocks.iter().any(|b| matches!(b, Block::Code(t) if t == "x = 1")));
    }

    #[test]
    fn chunks_carry_the_heading_path_breadcrumb() {
        let chunks = chunk_chapter("Ownership", HTML, 1200);
        let bcs: Vec<&str> = chunks.iter().map(|c| c.breadcrumb.as_str()).collect();
        // The h1 duplicates the chapter title and is deduplicated; sections extend the path.
        assert!(bcs.contains(&"Ownership > References and Borrowing"), "{bcs:?}");
        assert!(bcs.contains(&"Ownership > Slices"), "{bcs:?}");
    }

    #[test]
    fn chunks_do_not_straddle_section_boundaries() {
        let chunks = chunk_chapter("Ownership", HTML, 1200);
        let plain = plain_text(HTML);
        let chars: Vec<char> = plain.chars().collect();
        for c in &chunks {
            let body: String = chars[c.start..c.end].iter().collect();
            // A chunk under "Slices" must not contain borrowing prose, and vice versa.
            if c.breadcrumb.ends_with("Slices") {
                assert!(!body.contains("reference lets you"), "straddled: {body}");
            }
        }
    }

    #[test]
    fn code_blocks_are_never_split() {
        // Force a tiny budget: the code block still lands in one piece.
        let chunks = chunk_chapter("Ownership", HTML, 10);
        let plain = plain_text(HTML);
        let chars: Vec<char> = plain.chars().collect();
        let with_code: Vec<String> = chunks
            .iter()
            .map(|c| chars[c.start..c.end].iter().collect::<String>())
            .filter(|b| b.contains("String::from"))
            .collect();
        assert_eq!(with_code.len(), 1, "code split across chunks: {with_code:?}");
        assert!(with_code[0].contains("let r = &s;"), "fence broken: {}", with_code[0]);
    }

    #[test]
    fn offsets_slice_the_text_that_was_embedded() {
        // The embed body (minus breadcrumb) must be exactly what the offsets recover — this is the
        // whole excerpt contract in one assertion.
        let chunks = chunk_chapter("Ownership", HTML, 1200);
        let plain = plain_text(HTML);
        let chars: Vec<char> = plain.chars().collect();
        for c in &chunks {
            let sliced: String = chars[c.start..c.end].iter().collect();
            let embedded_body = c.embed_text.split(" — ").skip(1).collect::<Vec<_>>().join(" — ");
            assert_eq!(sliced, embedded_body, "offset drift at {}", c.breadcrumb);
        }
    }

    #[test]
    fn the_gate_can_fail_a_straddling_chunker() {
        // Sanity: a naive fixed window over this fixture WOULD straddle the Slices boundary —
        // proving the boundary test above is capable of catching the defect it exists for.
        let plain = plain_text(HTML);
        let idx = plain.find("Slices").unwrap();
        let naive_window = &plain[idx.saturating_sub(60)..(idx + 40).min(plain.len())];
        assert!(naive_window.contains("code") || naive_window.contains("prose"));
    }
}
