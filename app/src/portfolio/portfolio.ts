/**
 * Lesson-delivered files for an accreting portfolio.
 *
 * A pack that builds one system across its lessons declares `files.portfolio` in its manifest: an index
 * mapping each lesson to the files it brings, each in an ownership mode, plus catch-up checkpoints.
 *
 *   gate       acceptance tests, fixtures, expected outputs; written when the lesson opens and restored
 *              before every gate run, so an edited test is never what passes; read-only in the editor
 *   starter    scaffolding written once if absent, then the learner's
 *   reference  a checkpoint applied only when the learner adopts it; their files are archived first
 *
 * The backend (`materialize_files`) is the enforcement point: it validates every path, verifies each
 * file's sha256, and applies the mode. This module loads and validates the index and fetches the bytes.
 */
export type PortfolioMode = "gate" | "starter" | "reference";

export interface PortfolioEntry {
  /** Workspace-relative destination. */
  path: string;
  /** Pack-relative source, under the pack's base URL. */
  source: string;
  sha256: string;
  mode: PortfolioMode;
}

export interface PortfolioCheckpoint {
  title: string;
  files: PortfolioEntry[];
}

export interface PortfolioIndex {
  format: "journeyman-portfolio/1";
  /** Lesson (chapter) id -> the gate and starter files that lesson brings. */
  lessons: Record<string, PortfolioEntry[]>;
  /**
   * Lesson id -> the pack's test files that lesson does not run, removed from the workspace when its files
   * arrive: an act runs only its own tests, and a test brought by an earlier lesson never lingers. Optional.
   */
  retired: Record<string, string[]>;
  /** Checkpoint id (e.g. "act1") -> reference files a learner may adopt. */
  checkpoints: Record<string, PortfolioCheckpoint>;
}

export interface MaterializeReport {
  created: string[];
  restored: string[];
  archived: string[];
  unchanged: string[];
  retired: string[];
}

const SHA256 = /^[0-9a-f]{64}$/;
const MODES: PortfolioMode[] = ["gate", "starter", "reference"];

function isEntry(e: unknown, allowed: PortfolioMode[]): e is PortfolioEntry {
  if (!e || typeof e !== "object") return false;
  const x = e as Record<string, unknown>;
  return (
    typeof x.path === "string" &&
    x.path.length > 0 &&
    typeof x.source === "string" &&
    x.source.length > 0 &&
    !x.source.split("/").includes("..") &&
    typeof x.sha256 === "string" &&
    SHA256.test(x.sha256) &&
    typeof x.mode === "string" &&
    allowed.includes(x.mode as PortfolioMode)
  );
}

/**
 * Validate a fetched index. A malformed index is refused whole (null), never half-used: a lesson whose
 * gate silently failed to arrive would complete on nothing. Lessons carry gate and starter files only;
 * checkpoints carry reference files only, so adopting a checkpoint is always an explicit act.
 */
export function parsePortfolioIndex(raw: unknown): PortfolioIndex | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (r.format !== "journeyman-portfolio/1") return null;
  const lessons = r.lessons ?? {};
  const checkpoints = r.checkpoints ?? {};
  if (typeof lessons !== "object" || typeof checkpoints !== "object") return null;
  for (const entries of Object.values(lessons as Record<string, unknown>)) {
    if (!Array.isArray(entries) || !entries.every((e) => isEntry(e, ["gate", "starter"]))) return null;
  }
  const retired = r.retired ?? {};
  if (typeof retired !== "object") return null;
  for (const paths of Object.values(retired as Record<string, unknown>)) {
    if (!Array.isArray(paths) || !paths.every((p) => typeof p === "string" && p.length > 0)) return null;
  }
  for (const cp of Object.values(checkpoints as Record<string, unknown>)) {
    const c = cp as Record<string, unknown> | null;
    if (!c || typeof c.title !== "string" || !Array.isArray(c.files)) return null;
    if (!c.files.every((e) => isEntry(e, ["reference"]))) return null;
  }
  return {
    format: "journeyman-portfolio/1",
    lessons: lessons as Record<string, PortfolioEntry[]>,
    retired: retired as Record<string, string[]>,
    checkpoints: checkpoints as Record<string, PortfolioCheckpoint>,
  };
}

/** A lesson's entries in the given modes (all modes when omitted). */
export function lessonEntries(
  index: PortfolioIndex | null,
  lessonId: string | undefined,
  modes: PortfolioMode[] = MODES,
): PortfolioEntry[] {
  if (!index || !lessonId) return [];
  return (index.lessons[lessonId] ?? []).filter((e) => modes.includes(e.mode));
}

/** The pack's test files a lesson does not run, which leave the workspace when its files arrive. */
export function retiredPaths(index: PortfolioIndex | null, lessonId: string | undefined): string[] {
  if (!index || !lessonId) return [];
  return index.retired[lessonId] ?? [];
}

/** The workspace paths of a lesson's gate files, which the editor shows read-only. */
export function gatePaths(index: PortfolioIndex | null, lessonId: string | undefined): Set<string> {
  return new Set(lessonEntries(index, lessonId, ["gate"]).map((e) => e.path));
}

/**
 * UTF-8 text exactly as the file has it. `Response.text()` decodes the way the Fetch standard says, which drops
 * a leading byte-order mark; a pack file that carries one on purpose (a spreadsheet's export, as the Python pack's
 * exports do) then no longer matches its declared sha256, and the lesson's files are refused. Found 2026-10-13
 * in the real app: every Python lesson from lib-pathlib on had no gates.
 */
export function decodeKeepingBom(bytes: ArrayBuffer): string {
  return new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
}

/** Fetch each entry's bytes from the pack, ready for `materialize_files`. */
export async function fetchPortfolioFiles(
  baseUrl: string,
  entries: PortfolioEntry[],
  fetchText: (url: string) => Promise<string> = async (url) => {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url}: ${res.status}`);
    return decodeKeepingBom(await res.arrayBuffer());
  },
): Promise<{ path: string; content: string; sha256: string; mode: PortfolioMode }[]> {
  return Promise.all(
    entries.map(async (e) => ({
      path: e.path,
      content: await fetchText(`${baseUrl}/${e.source}`),
      sha256: e.sha256,
      mode: e.mode,
    })),
  );
}

/** One terminal line per thing a materialization changed; nothing for files left as they were. */
export function describeReport(r: MaterializeReport): string[] {
  return [
    ...r.restored.map((p) => `restored ${p} from the lesson (it had been edited; gate files always run as delivered)`),
    ...r.archived.map((p) => `kept your previous version at ${p}`),
    ...r.created.map((p) => `added ${p}`),
    ...(r.retired ?? []).map((p) => `removed ${p} (a test this lesson does not run)`),
  ];
}
