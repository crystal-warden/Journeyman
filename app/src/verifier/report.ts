/**
 * The readable report of a practice record: what a reader sees before, and beside,
 * the verdict. A plain model, rendered to the page by page.ts, so its content is tested apart from the DOM.
 *
 * Work is grouped by who saw it, in the order a reader should weigh it: what Journeyman ran and recorded
 * itself, then what the interface reported (answers, lesson steps). Chapter ids are shown as they are: until a
 * pack's competency map travels with the record, the pack is needed to say what a chapter covers, and the
 * report says so rather than inventing a description.
 */
import { activeSeconds } from "../ledger/chain";
import type { Transcript } from "../ledger/transcript";
import type { RecordV2 } from "../ledger/recordV2";

/** The ledger's event kinds (ledger/chain.ts `EventKind`) in a reader's words; an unknown kind keeps its name. */
export const WORK_NAMES: Record<string, string> = {
  compile_ok: "builds or test runs that passed",
  compile_failed: "builds or test runs that failed",
  quiz_graded: "questions answered",
  exercise_passed: "exercises passed",
  flow_step: "lesson steps",
  workspace_commit: "work saved to the record",
};

export interface WorkGroup {
  title: string;
  items: { label: string; count: number }[];
}

export interface RecordReport {
  generatedAt: string;
  statement: string;
  disclosure: string;
  sessions: number;
  hours: string;
  work: WorkGroup[];
  /** `shows`: what the chapter's pack says completing it shows, copied at export (version 2, when the pack has a map). */
  chapters: { id: string; hours: string; sessions: number; shows?: string }[];
  chapterNote: string;
  /** Version 1: the single chain's head. Version 2 names a root per device instead. */
  chainHead?: string;
  /** Version 2: the devices the record spans, with each one's root. */
  devices?: { lineageId: string; total: number; shared: number; root: string }[];
  /** Version 2: sessions the learner chose not to share, counted, never shown. */
  leftOut?: number;
  /** Version 2: who vouched for which sessions, in their own words. */
  countersignatures?: { signer: string; signedAt: string; count: number; statement: string }[];
}

const hours = (seconds: number) => (seconds / 3600).toFixed(1);

function group(title: string, counts: Record<string, number> | undefined): WorkGroup | null {
  const items = Object.entries(counts ?? {})
    .filter(([, n]) => n > 0)
    .map(([kind, count]) => ({ label: WORK_NAMES[kind] ?? kind, count }))
    .sort((a, b) => a.label.localeCompare(b.label));
  return items.length ? { title, items } : null;
}

function chapterNote(t: Transcript | RecordV2): string {
  const packs =
    t.version === 2
      ? [...new Set(Object.values(t.competencies ?? {}).map((c) => `${c.pack.id} ${c.pack.version}`))]
      : [];
  if (packs.length) {
    return (
      `What each chapter shows is the content pack's own description (${packs.join(", ")}), copied when the record ` +
      "was exported. It says what the pack's lessons are built to show; this check does not test it."
    );
  }
  return (
    "Chapters are named by the content pack and version they belong to. What each chapter covers is in that pack; " +
    "this record does not carry the pack's description of it."
  );
}

export function buildReport(t: Transcript | RecordV2): RecordReport {
  const s = t.summary;
  const bySource = s.workBySource;
  const groups = [
    group("Observed by Journeyman: it ran the command and recorded the outcome", bySource?.observed),
    group("Reported by the interface: answers given, lesson steps reached", bySource?.reported),
    // Records made before the app marked who saw each event carry their counts here.
    group("Recorded before Journeyman marked who saw each event", bySource ? bySource.earlier : s.work),
  ].filter((g): g is WorkGroup => g !== null);
  return {
    generatedAt: t.generatedAt,
    statement: t.statement,
    disclosure: t.disclosure,
    sessions: s.sessions,
    // Active time (chain.ts `activeSeconds`), recomputed from the sessions for a record made before summaries carried it.
    hours: hours(s.activeSeconds ?? activeSeconds(t.version === 1 ? t.records : t.lineages.flatMap((l) => l.sessions))),
    work: groups,
    chapters: s.byChapter.map((c) => {
      const shows = t.version === 2 ? t.competencies?.[c.chapterId]?.text : undefined;
      return {
        id: c.chapterId,
        hours: hours(c.activeSeconds ?? c.seconds),
        sessions: c.sessions,
        ...(shows ? { shows } : {}),
      };
    }),
    chapterNote: chapterNote(t),
    ...(t.version === 1
      ? { chainHead: t.summary.chainHead }
      : {
          devices: t.lineages.map((l) => ({
            lineageId: l.lineageId,
            total: l.total,
            shared: l.sessions.length,
            root: l.root,
          })),
          leftOut: t.partial?.sessionsLeftOut ?? 0,
          countersignatures: t.attestations.countersignatures.map((c) => ({
            signer: c.signer,
            signedAt: c.signedAt,
            count: c.count,
            statement: c.statement,
          })),
        }),
  };
}

/** The report as plain text: what the export screen shows the learner before the file exists. */
export function renderReportText(r: RecordReport): string {
  const lines = [
    "JOURNEYMAN PRACTICE RECORD",
    r.generatedAt,
    "",
    r.statement,
    "",
    `${r.sessions} session(s), ${r.hours} h of recorded practice` +
      (r.devices ? `, from ${r.devices.length} device(s)` : ""),
  ];
  if (r.leftOut) lines.push(`Left out by you: ${r.leftOut} session(s) (counted, not shown)`);
  for (const g of r.work) {
    lines.push("", `${g.title}:`);
    for (const it of g.items) lines.push(`  ${it.count} ${it.label}`);
  }
  lines.push("", "Time by chapter:");
  for (const c of r.chapters)
    lines.push(`  ${c.id}  ${c.hours} h, ${c.sessions} session(s)${c.shows ? `: ${c.shows}` : ""}`);
  for (const c of r.countersignatures ?? []) {
    lines.push(
      "",
      `Countersigned by ${c.signer}, ${c.signedAt.slice(0, 10)}, over the first ${c.count} session(s): "${c.statement}"`,
    );
  }
  return lines.join("\n");
}
