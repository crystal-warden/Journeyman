import { useMemo, useState } from "react";
import type { DetourCorpus, Suggestion } from "../../flows/suggestion";
import { suggestFloor } from "../../flows/suggestion";
import { InlineMarkdown } from "../../flows/InlineMarkdown";

/**
 * The lesson detour SUGGESTION surface — the learner-facing half of locked lessons.
 *
 * A learner who is stuck types the idea tripping them up (or picks an example question); the
 * suggestion layer proposes the matching concept detour, the learner CONFIRMS (confirm-mode
 * default), and the detour's explanation surfaces inline. The confirmation is the observed event
 * the ledger records — the app suggests, the learner decides.
 *
 * Two engines, one surface:
 *   - FLOOR (every device, incl. the browser): `suggestFloor` — a lexical lookup over the pack's
 *     curated questions. No embedder.
 *   - CAPABLE (embedder + fingerprint match): `semanticSuggest`, injected by the host when the
 *     device qualifies — routes the learner's own words against the lock. Absent ⇒ floor only.
 */
export interface DetourSuggestionsProps {
  /** The pack's curated detour corpus for the active lesson (floor lookup table). */
  detours: DetourCorpus[];
  /** The detour's teaching text — the flow's detour node instruction, from the kernel graph. */
  getContent: (detourId: string) => string | null;
  /** Record the confirmed detour (the observed event) and best-effort advance the flow. */
  onConfirm: (detourId: string, via: "curated" | "locked", score?: number, margin?: number) => void;
  /** Capable-tier router; when present the learner's free text routes via the lock. */
  semanticSuggest?: (text: string) => Promise<Suggestion | null>;
}

function useDetourLogic(
  detours: DetourCorpus[],
  onConfirm: (detourId: string, via: "curated" | "locked", score?: number, margin?: number) => void,
  semanticSuggest?: (text: string) => Promise<Suggestion | null>,
) {
  const [text, setText] = useState("");
  const [semantic, setSemantic] = useState<Suggestion | null>(null);
  const [opened, setOpened] = useState<string | null>(null);

  // Floor ranking is synchronous; recompute as the learner types. The capable-tier route is async
  // and only runs on demand (below), so typing stays responsive on every device.
  const floorRanked = useMemo(() => suggestFloor(text, detours), [text, detours]);
  const topFloor = floorRanked[0]?.detourId ?? null;
  const suggestedId = semantic?.detourId ?? topFloor;

  const runSemantic = async (q: string) => {
    if (!semanticSuggest || !q.trim()) {
      setSemantic(null);
      return;
    }
    setSemantic(await semanticSuggest(q));
  };

  const confirm = (detourId: string) => {
    const via: "curated" | "locked" = semantic && semantic.detourId === detourId ? "locked" : "curated";
    onConfirm(detourId, via, semantic?.score, semantic?.margin);
    setOpened(detourId);
  };

  return { text, setText, runSemantic, confirm, suggestedId, opened };
}

function DetourItem({
  detour,
  isSuggested,
  isOpen,
  onConfirm,
  getContent,
  byId,
}: {
  detour: DetourCorpus;
  isSuggested: boolean;
  isOpen: boolean;
  onConfirm: (id: string) => void;
  getContent: (id: string) => string | null;
  byId: Map<string, DetourCorpus>;
}) {
  return (
    <li className={isSuggested ? "detour suggested" : "detour"}>
      <button type="button" className="detour-take" onClick={() => onConfirm(detour.detourId)} aria-pressed={isOpen}>
        {isSuggested ? "★ " : ""}
        {detour.gloss}
      </button>
      {isOpen && (
        <p className="detour-content">
          <InlineMarkdown
            text={getContent(detour.detourId) ?? byId.get(detour.detourId)?.gloss ?? "No detour content available."}
          />
        </p>
      )}
    </li>
  );
}

export function DetourSuggestions({ detours, getContent, onConfirm, semanticSuggest }: DetourSuggestionsProps) {
  const { text, setText, runSemantic, confirm, suggestedId, opened } = useDetourLogic(
    detours,
    onConfirm,
    semanticSuggest,
  );

  const byId = useMemo(() => new Map(detours.map((d) => [d.detourId, d])), [detours]);

  if (!detours.length) return null;

  return (
    <section className="detour-suggestions" aria-label="Concept detours">
      <h4>Stuck on a concept?</h4>
      <p className="detour-hint">Describe what's tripping you up, or pick one — I'll pull up a quick explanation.</p>
      <input
        type="text"
        className="detour-input"
        placeholder="e.g. why can't I use my string after passing it?"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => void runSemantic(text)}
        aria-label="Describe what you're stuck on"
      />
      <ul className="detour-list">
        {detours.map((d) => (
          <DetourItem
            key={d.detourId}
            detour={d}
            isSuggested={d.detourId === suggestedId}
            isOpen={opened === d.detourId}
            onConfirm={confirm}
            getContent={getContent}
            byId={byId}
          />
        ))}
      </ul>
    </section>
  );
}
