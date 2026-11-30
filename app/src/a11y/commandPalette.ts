/**
 * The command palette's search, as pure logic.
 *
 * WHY THIS EXISTS. Before it, there was **no keyboard route to chapter 87.** The reader had Prev/Next
 * buttons and nothing else: reaching a chapter meant clicking, or pressing Next eighty-six times.
 * For a learner using a switch device, a head pointer, voice control, or a screen reader, a
 * 111-chapter book with no jump target is not slow — it is closed. That makes this an access feature
 * that happens to also be the fastest way for everyone else to navigate, not a power-user
 * convenience that happens to help.
 *
 * The matching lives here, away from React, because ranking is the part with behaviour worth testing:
 * what a learner types is rarely what a chapter is called ("ch4", "own", "borrow checker"), and a
 * palette that cannot find "Ownership" from "own" sends them back to the mouse.
 */

export type CommandKind = "chapter" | "panel" | "action";

export interface Command {
  id: string;
  /** Shown as the primary line, and what matching runs against first. */
  title: string;
  /** Context — a chapter number, or which panel an action belongs to. */
  hint?: string;
  kind: CommandKind;
  /** Extra terms that should match this entry but do not appear in the title. */
  keywords?: string[];
  run: () => void;
}

export interface Match {
  command: Command;
  score: number;
  /** Character indices in `title` that matched, for highlighting. */
  hits: number[];
}

/**
 * Score one candidate against a query.
 *
 * Three tiers, deliberately ordered so the obvious answer wins:
 *
 *  1. a **prefix** of the title ("own" -> "Ownership") — what someone typing a remembered name does;
 *  2. a **substring** anywhere ("borrow" -> "References and Borrowing");
 *  3. a **subsequence** ("rab" -> "**R**eferences **a**nd **B**orrowing") — forgiving of half-remembered
 *     names, and the reason a fuzzy palette feels different from a filter box.
 *
 * Ties break toward shorter titles: with everything else equal, the more specific entry is the one
 * the learner meant. Returns null when nothing matches, so callers cannot accidentally rank noise.
 */
export function scoreCommand(query: string, command: Command): Match | null {
  const q = query.trim().toLowerCase();
  if (!q) return { command, score: 0, hits: [] };

  const title = command.title.toLowerCase();
  const haystacks = [title, ...(command.keywords ?? []).map((k) => k.toLowerCase())];

  // Tier 1 — prefix.
  if (title.startsWith(q)) {
    return {
      command,
      score: 1000 - command.title.length,
      hits: Array.from({ length: q.length }, (_, i) => i),
    };
  }

  // Tier 2 — substring, in the title or in a keyword.
  const at = title.indexOf(q);
  if (at >= 0) {
    return {
      command,
      score: 700 - at - command.title.length / 100,
      hits: Array.from({ length: q.length }, (_, i) => at + i),
    };
  }
  if (haystacks.slice(1).some((h) => h.includes(q))) {
    // A keyword match ranks below any title match: the title is what the learner can see.
    return { command, score: 500 - command.title.length / 100, hits: [] };
  }

  // Tier 3 — subsequence over the title.
  const hits: number[] = [];
  let cursor = 0;
  for (const ch of q) {
    const found = title.indexOf(ch, cursor);
    if (found < 0) return null;
    hits.push(found);
    cursor = found + 1;
  }
  // Tighter runs score higher: "rab" hitting three adjacent words beats three scattered letters.
  const spread = hits[hits.length - 1] - hits[0];
  return { command, score: 300 - spread - command.title.length / 100, hits };
}

/**
 * Rank commands for a query.
 *
 * With an empty query the palette shows a useful starting set rather than nothing — panels and
 * actions first (few, and always relevant), then chapters in book order. A palette that opens empty
 * makes the user guess what it can do.
 */
export function searchCommands(query: string, commands: Command[], limit = 40): Match[] {
  const q = query.trim();
  if (!q) {
    const order: CommandKind[] = ["panel", "action", "chapter"];
    return commands
      .slice()
      .sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind))
      .slice(0, limit)
      .map((command) => ({ command, score: 0, hits: [] }));
  }

  return commands
    .map((c) => scoreCommand(q, c))
    .filter((m): m is Match => m !== null)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

/**
 * Move a selection index with wrapping.
 *
 * Wrapping matters for keyboard-only use: someone holding Down should reach the last item and
 * continue to the first rather than silently sticking, which reads as a broken control when you
 * cannot see where the highlight stopped.
 */
export function moveSelection(current: number, delta: number, count: number): number {
  if (count === 0) return 0;
  return (current + delta + count) % count;
}
