import { invoke } from "@tauri-apps/api/core";
import { mentorHeaders } from "./mentorServer";

/**
 * Machine-readable marking of the mentor's answers (EU AI Act Art. 50(2)). The backend
 * signs each answer's hash with the device key and logs it (src-tauri/src/mentor/provenance.rs); the window carries
 * that provenance on the message and on anything copied from it.
 */
export interface AiProvenance {
  generator: string;
  digitalSourceType: string;
  model: string | null;
  created: string;
  /** Absent, with `key` and `sig`, when signing failed: the answer is still marked as AI, only unsigned. */
  sha256?: string;
  key?: string;
  sig?: string;
  /** True when the signature fields are missing because signing failed, so a reader and the detector can tell. */
  unsigned?: boolean;
}

const GENERATOR = "Journeyman mentor";
const DIGITAL_SOURCE_TYPE = "http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia";

/** The statistical watermark in the words (src-tauri/src/mentor/watermark.rs). */
export interface WatermarkScore {
  /** Distinct words counted, and how many are on the green list. */
  words: number;
  green: number;
  z: number;
  found: boolean;
}

export interface AiDetection {
  found: boolean;
  whole: boolean;
  provenance: AiProvenance | null;
  signatureValid: boolean;
  watermark: WatermarkScore;
}

/** The fewest distinct words that can carry the watermark (watermark.rs MIN_WORDS). */
export const WATERMARK_MIN_WORDS = 40;

/** What the watermark says about a text, for the Check AI-Generated Text dialog. */
export function watermarkVerdict(w: WatermarkScore): string {
  if (w.words < WATERMARK_MIN_WORDS) {
    return `It is too short to show the mentor's watermark, which needs about ${WATERMARK_MIN_WORDS} different words and this has ${w.words}.`;
  }
  const measure = `z ${w.z.toFixed(1)} over ${w.words} different words`;
  return w.found
    ? `Its words carry the Journeyman mentor's watermark (${measure}), so a Journeyman mentor very likely wrote it, on this computer or another.`
    : `Its words do not show the Journeyman mentor's watermark (${measure}), though a short answer often does not, and rewording removes it.`;
}

let biasFor: { served: string; bias: Promise<[number, number][] | null> } | null = null;

/**
 * The `logit_bias` that writes the watermark into an answer: the green words of the model the server says it runs, or
 * null when it runs a model the app did not install (its token ids would be another model's) or cannot say. Never
 * blocks an answer; the bias is computed once per model.
 */
export async function watermarkBias(llmEndpoint: string): Promise<[number, number][] | null> {
  try {
    const props = `${new URL(llmEndpoint).origin}/props`;
    const res = await fetch(props, { headers: await mentorHeaders(props) });
    const served: unknown = res.ok ? (await res.json())?.model_path : null;
    if (typeof served !== "string" || !served) return null;
    if (biasFor?.served !== served)
      biasFor = { served, bias: invoke<[number, number][] | null>("watermark_bias", { served }) };
    return (await biasFor.bias.catch(() => null)) ?? null;
  } catch {
    return null;
  }
}

/** The marking an answer carries when it could not be signed: still AI-generated, flagged `unsigned`. */
export function unsignedProvenance(model: string | null, created: string): AiProvenance {
  return { generator: GENERATOR, digitalSourceType: DIGITAL_SOURCE_TYPE, model, created, unsigned: true };
}

/**
 * Sign and log an answer. Never blocks one and never returns nothing: where signing fails (or there is no app behind
 * the window) the answer still carries the AI marking, the generator and the source type, without the signature fields
 * and flagged `unsigned`, so the marking that says the text is AI-generated is not skipped.
 */
export async function markAnswer(text: string, created: string): Promise<AiProvenance> {
  const model = await invoke<string | null>("serving_model").catch(() => null);
  try {
    return await invoke<AiProvenance>("mark_ai_text", { text, model, created });
  } catch {
    return unsignedProvenance(model ?? null, created);
  }
}

export async function detectAiText(text: string): Promise<AiDetection> {
  return invoke<AiDetection>("detect_ai_text", { text });
}

/** The machine-readable attributes a mentor message's element carries. */
export function aiAttributes(p: AiProvenance | undefined): Record<string, string> {
  if (!p) return {};
  const marked = {
    "data-ai-generated": "true",
    "data-ai-generator": p.generator,
    "data-ai-digital-source-type": p.digitalSourceType,
  };
  // Without a signature the hash, key and signature are left out, and the lack says so.
  if (p.unsigned || !p.sig) return { ...marked, "data-ai-signature": "missing" };
  return { ...marked, "data-ai-sha256": p.sha256!, "data-ai-key": p.key!, "data-ai-signature": p.sig };
}

/**
 * The copy handler of a marked answer's element: the plain-text flavour stays exactly what was selected, and the HTML
 * flavour beside it is marked (`markedClipboardHtml`). `shown` is the answer as the window shows it, to tell a whole
 * answer from an excerpt. Without provenance or a selection the copy is left to the browser.
 */
export function copyMarked(
  e: { preventDefault: () => void; clipboardData: Pick<DataTransfer, "setData"> },
  p: AiProvenance | undefined,
  shown: string,
): void {
  const selected = window.getSelection()?.toString() ?? "";
  if (!p || !selected) return;
  const flat = (t: string) => t.split(/\s+/).join(" ").trim();
  e.preventDefault();
  e.clipboardData.setData("text/plain", selected);
  e.clipboardData.setData("text/html", markedClipboardHtml(selected, p, flat(selected) !== flat(shown)));
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * The HTML flavour of copied mentor text: the text, inside an element marked as AI-generated, with the signed
 * provenance as JSON-LD (IPTC's digital source type). `excerpt` says whether the selection is part of the answer,
 * since the signature covers the whole answer. The plain-text flavour stays exactly what was selected, so pasted code
 * runs and nothing invisible is added to it.
 */
export function markedClipboardHtml(selected: string, p: AiProvenance, excerpt: boolean): string {
  const signed = !p.unsigned && !!p.sig;
  const meta = {
    "@context": "https://schema.org",
    "@type": "CreativeWork",
    creator: { "@type": "SoftwareApplication", name: p.generator },
    digitalSourceType: p.digitalSourceType,
    dateCreated: p.created,
    ...(p.model ? { tool: p.model } : {}),
    isPartOfWholeAnswer: excerpt,
    provenance: signed ? { sha256: p.sha256, key: p.key, signature: p.sig } : { signature: "missing" },
  };
  const json = JSON.stringify(meta).replace(/</g, "\\u003c");
  return (
    `<div data-ai-generated="true" data-ai-generator="${escapeHtml(p.generator)}" ` +
    `data-ai-digital-source-type="${escapeHtml(p.digitalSourceType)}" ` +
    (signed ? `data-ai-sha256="${p.sha256}">` : `data-ai-signature="missing">`) +
    `<pre style="white-space:pre-wrap;font-family:inherit">${escapeHtml(selected)}</pre>` +
    `<script type="application/ld+json">${json}</script></div>`
  );
}
