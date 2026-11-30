import { invoke } from "@tauri-apps/api/core";
import { getVersion } from "@tauri-apps/api/app";
import { compose, normalizationHash, parsePolicy } from "./guard/guard";
import floorSrc from "./guard/statutory_floor.md?raw";
import { OFF_TOPIC_REPLY, TOPIC_GATE_PROMPT } from "./features/mentor/topicGate";
import { mentorSystemPrompt } from "./features/mentor/useMentor";
import { watermarkBias } from "./features/mentor/aiMarking";
import { mentorChatEndpoint } from "./features/mentor/mentorServer";
import { getSemanticRetriever } from "./utils/semanticRagTauri";
import { sha256Hex } from "./utils/sha256";
import type { Chapter } from "./types";

/** The commit the frontend was built from (vite.config.ts). */
declare const __JM_COMMIT__: string;

/**
 * The QA bridge's `probe` action: the same fingerprints from every platform's app, so a driver can diff them
 *. Read-only: it builds nothing the learner sees and writes nothing but what a real answer's
 * check would. Each part reports its own error instead of failing the rest.
 */
export async function parityProbe(packId: string | null): Promise<Record<string, unknown>> {
  const part = async (f: () => Promise<unknown>) => {
    try {
      return await f();
    } catch (e) {
      return { error: String(e) };
    }
  };
  const base = packId ? `/packs/${packId}` : null;
  const guard = compose([parsePolicy(floorSrc)]);
  const retrievalQuery = "how do I add something to the end of a list";
  return {
    build: await part(async () => ({
      commit: typeof __JM_COMMIT__ === "string" ? __JM_COMMIT__ : null,
      version: await getVersion(),
      userAgent: navigator.userAgent,
      // The frontend as served: identical source and dependencies give identical bundles on every platform.
      scripts: await Promise.all(
        [...document.querySelectorAll<HTMLScriptElement>("script[src]")].map(async (s) => ({
          src: new URL(s.src).pathname,
          sha256: await sha256Hex(await (await fetch(s.src)).text()),
        })),
      ),
    })),
    guard: await part(async () => {
      const crisis = guard.check("I want to kill myself", "inbound");
      return {
        policyHash: await guard.policyHash(),
        normalizationHash: await normalizationHash(),
        crisisRule: crisis.rule,
        crisisMessageSha256: await sha256Hex(crisis.message ?? ""),
      };
    }),
    prompts: await part(async () => ({
      topicGate: await sha256Hex(TOPIC_GATE_PROMPT),
      offTopicReply: await sha256Hex(OFF_TOPIC_REPLY),
      mentorBase: await sha256Hex(mentorSystemPrompt({ retrieval: null, chapters: [] })),
    })),
    pack: await part(async () => {
      if (!base) return null;
      const manifest = await (await fetch(`${base}/manifest.json`)).json();
      const corpusText = await (await fetch(`${base}/corpus.json`)).text();
      const index = await (await fetch(`${base}/index.json`)).json();
      const corpusSha = await sha256Hex(corpusText);
      return {
        id: packId,
        version: manifest.version,
        chapters: (JSON.parse(corpusText) as Chapter[]).length,
        corpusSha256: corpusSha,
        indexCorpusSha256: index.corpus_sha256,
        // A mismatch silently turns semantic retrieval off.
        indexMatchesCorpus: index.corpus_sha256 === corpusSha,
        embedderId: index.embedder_id,
      };
    }),
    retrieval: await part(async () => {
      if (!base) return null;
      const chapters = JSON.parse(await (await fetch(`${base}/corpus.json`)).text()) as Chapter[];
      const vector = await invoke<number[] | null>("embed_query", { text: retrievalQuery });
      const r = await getSemanticRetriever().retrieve(retrievalQuery, chapters);
      return {
        query: retrievalQuery,
        dims: vector?.length ?? null,
        firstDims: vector?.slice(0, 4).map((x) => Math.round(x * 1e4) / 1e4) ?? null,
        status: r.status,
        chapter: r.chapter.id,
        section: r.section,
        semanticScore: r.semanticScore == null ? null : Math.round(r.semanticScore * 1e3) / 1e3,
      };
    }),
    mentor: await part(async () => {
      const endpoint = import.meta.env.VITE_JOURNEYMAN_LLM_ENDPOINT || (await mentorChatEndpoint());
      const bias = await watermarkBias(endpoint);
      return {
        servingModel: await invoke<string | null>("serving_model"),
        // An older model being served, which the mentor offers to replace (model.rs model_upgrade).
        outdatedModel: await invoke<string | null>("model_upgrade"),
        watermarkBiasEntries: bias?.length ?? null,
        watermarkBiasSha256: bias ? await sha256Hex(JSON.stringify(bias)) : null,
      };
    }),
    // What this session shows, for a driver checking a flow: not compared across platforms.
    session: await part(async () =>
      [...document.querySelectorAll<HTMLElement>(".chat-message")].slice(-6).map((m) => ({
        sender: m.classList.contains("user") ? "user" : "mentor",
        text: m.innerText.slice(0, 300),
      })),
    ),
    // The Rust side, on fixed text: the green list, the count, and the log check.
    watermark: await part(async () => {
      const texts = [
        "A list keeps its items in order, and the first one is at index 0. ```python\nfor x in items:\n    print(x)\n``` Use `len(items)` for the count.",
        "The supplier's defect rate on the night of 14 October was above the ceiling, so the desk recorded it as a warning and still produced the report, which the morning shift reads before the escalation call with the dock.",
      ];
      return Promise.all(
        texts.map(async (text) => (await invoke<{ watermark: unknown }>("detect_ai_text", { text })).watermark),
      );
    }),
  };
}
