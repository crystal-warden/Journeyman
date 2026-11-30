import {
  CERTAINTY_LABEL,
  type CertaintyChange,
  type Contest,
  type EngineAnswer,
  type Site,
  type WhereAnswer,
} from "./codemap";

/**
 * Contested calls and certainty changes in the learner's words. A call is contested when the map is certain which
 * function it reaches and a second checker (Pyrefly, the pack's type checker) names a different one in the learner's
 * own code. The map's answer stays its answer; the learner is shown both and the line to look at, and can settle it
 * by reading the call. The word "contested" is always there as text, never only as a colour.
 */

export const CONTESTED = "contested";

/** The word a site is shown with: contested, or how sure the map is. */
export function siteWord(site: Site): string | undefined {
  if (site.contested && site.certainty === "semantic") return CONTESTED;
  return site.certainty ? CERTAINTY_LABEL[site.certainty] : undefined;
}

/** A `file:line` place split into its parts, or null when it is not one. */
export function place(text: string): { file: string; line: number } | null {
  const at = text.lastIndexOf(":");
  const line = Number(text.slice(at + 1));
  return at > 0 && Number.isInteger(line) && line > 0 ? { file: text.slice(0, at), line } : null;
}

/** One checker's answer at a contested call, as a sentence (its place, when it names one, is shown beside it). */
export function engineWords(e: EngineAnswer): string {
  if (e.status === "definite" && e.agrees) return `${e.label} agrees.`;
  if (e.status === "definite") return `${e.label}, a second checker, says it reaches ${e.target}`;
  if (e.status === "candidates") {
    const names = (e.targets ?? []).map((t) => t.target);
    return names.length
      ? `${e.label} names more than one function: ${names.join(", ")}.`
      : `${e.label} names more than one function.`;
  }
  return `${e.label} can't tell what it reaches.`;
}

/** Everything about a contested call in a few sentences: what a screen reader hears, and a graph node's label. */
export function contestWords(c: Contest): string {
  const others = c.engines.map((e) => {
    const said = engineWords(e);
    return e.status === "definite" && !e.agrees ? `${said}${e.file && e.line ? ` at ${e.file}:${e.line}` : ""}.` : said;
  });
  return [
    `The map is sure this call reaches ${c.contextCloud}.`,
    ...others,
    `To settle it, open ${c.trace} and follow the call yourself.`,
  ].join(" ");
}

/** The checks a certain call passed, which are why the map is sure, with the checker's own terms taken out. */
export function whyWords(why: string[]): string[] {
  return why.map((reason) => {
    const resolved = reason.match(/^Jedi resolved `(.+)` to (.+)$/);
    if (resolved) return `\`${resolved[1]}\` here names ${resolved[2]}`;
    const checked = reason.match(/^[a-z]+: no; (.+)$/);
    return (checked ? checked[1] : reason).replace(/\bthe repository\b/g, "your code");
  });
}

/** The contested calls in an answer: its own sites, and those a second checker says reach the name. */
export function contestedSites(answer: WhereAnswer): Site[] {
  return [...answer.calledFrom, ...(answer.testedBy ?? []), ...answer.calls, ...(answer.contestedFrom ?? [])].filter(
    (s) => s.contested && s.certainty === "semantic",
  );
}

/** `X names Y` from a contest's reason (`contested: Pyrefly names payments.refund`), or null. */
function contestReason(reason: string | null): { engine: string; target: string } | null {
  const found = (reason ?? "").match(/^contested: (.+?) names (.+)$/);
  return found ? { engine: found[1], target: found[2] } : null;
}

/** One certainty change in plain words. A contest is said in the app's own words; the rest are the edit log's. */
export function changeWords(c: CertaintyChange): string {
  if (c.direction !== "contested" && c.direction !== "uncontested") return c.words;
  const call = `${c.subject ?? "The module"}'s call to ${c.target ?? c.name ?? "a function"}`;
  const said = contestReason(c.reason);
  const after = c.words.match(/ \(after a change in ([^)]+)\)$/);
  const tail = after ? ` This followed a change in ${after[1]}.` : "";
  if (c.direction === "contested") {
    return said
      ? `${call} is now contested. ${said.engine}, a second checker, says it reaches ${said.target}, and the map is still sure it reaches ${c.target ?? c.name}.${tail}`
      : `${call} is now contested.${tail}`;
  }
  return `${call} is no longer contested.${said ? ` ${said.engine} had said it reaches ${said.target}.` : ""}${tail}`;
}

/** An event's own sentence without the certainty changes the edit log appended to it, which are listed apart. */
export function eventWithoutCertainty(words: string, changes: CertaintyChange[] | undefined): string {
  let out = words;
  for (const c of changes ?? []) out = out.replace(`; ${c.words}`, "").replace(`: ${c.words}`, "");
  return out;
}

/** The place of a certainty change's call in an answer about the function it reaches: the site in the change's file,
 *  in the function the change names. */
export function findCallSite(answer: WhereAnswer, change: CertaintyChange): Site | undefined {
  const sites = [...answer.calledFrom, ...(answer.testedBy ?? []), ...(answer.contestedFrom ?? [])];
  return (
    sites.find((s) => s.file === change.file && (!change.subject || s.name === change.subject)) ??
    sites.find((s) => s.file === change.file)
  );
}
