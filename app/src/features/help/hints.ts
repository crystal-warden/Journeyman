/**
 * A step's hints, written by the pack: a `**Hints.**` paragraph followed by a list, inside the step's text.
 *
 *     **Hints.**
 *     - Which window does a major CAPA get?
 *     - `timedelta(days=n)` adds days to a date.
 *
 * The flow kernel keeps them as ordinary step text, so a pack written this way still reads correctly anywhere;
 * the shell lifts them out of the step and offers them one at a time in the "Stuck?" panel, where opening one is
 * recorded. Hints are the pack's help that needs no model.
 */
export function extractHints(text: string): { text: string; hints: string[] } {
  const { text: rest, items } = extractList(text, "Hints");
  return { text: rest, hints: items };
}

/**
 * A lesson's goals, written by the pack in its first step: a `**By the end.**` paragraph followed by a list, one goal
 * per item. The lesson card shows them on the first step and, ticked, when the lesson is complete; the step's own
 * text is shown without them. A lesson without the paragraph has no goals and is shown as before.
 *
 *     **By the end.**
 *     - You can say what a resolver is.
 *     - Each night is read once however many fields ask for it.
 */
export function extractGoals(text: string): { text: string; goals: string[] } {
  const { text: rest, items } = extractList(text, "By the end");
  return { text: rest, goals: items };
}

/** A piece of earlier work a step builds on: a file the learner wrote, and the lesson that checked it. */
export interface EarlierWork {
  path: string;
  chapterId: string;
}

/**
 * A step's earlier work, written by the pack as an `**Earlier work.**` list of "`path` from <lesson id>", e.g.
 * "- `qdesk/once.py` from drill-once". A drill's module is reused this way: the "Stuck?" panel links the file
 * and says whether the drill that checked it is done.
 */
export function extractEarlierWork(text: string): { text: string; work: EarlierWork[] } {
  const { text: rest, items } = extractList(text, "Earlier work");
  const work = items.flatMap((item) => {
    const m = item.match(/^`([^`]+)`\s+from\s+([\w.-]+)\s*$/);
    return m ? [{ path: m[1], chapterId: m[2] }] : [];
  });
  return { text: rest, work };
}

/** Lift a `**<label>.**` paragraph followed by a list out of a step's text. */
function extractList(text: string, label: string): { text: string; items: string[] } {
  const re = new RegExp(`(^|\\n)\\*\\*${label}\\.\\*\\*[ \\t]*\\n((?:[ \\t]*[-*] .*(?:\\n|$))+)`);
  const m = text.match(re);
  if (!m || m.index === undefined) return { text, items: [] };
  const items = m[2]
    .split("\n")
    .map((l) => l.replace(/^[ \t]*[-*] /, "").trim())
    .filter(Boolean);
  const rest = (text.slice(0, m.index) + m[1] + text.slice(m.index + m[0].length)).replace(/\n{3,}/g, "\n\n").trim();
  return { text: rest, items };
}
