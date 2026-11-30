/**
 * A content pack's competency map (manifest `files.competencies`): for each lesson, one
 * sentence saying what completing it shows, in the pack's own words. The practice record version 2 copies the
 * entries for the chapters a learner shares (ledger/recordV2.ts `competencies`), so a reader who has never seen
 * the pack can read "tut-04-08" as what it means.
 *
 * The map is the pack's claim about its own lessons, not something a verifier can prove: it is carried with the
 * pack's id, release and the map's content hash, so a reader knows whose words they are and which version.
 */
import { sha256Hex } from "../utils/sha256";

export const COMPETENCIES_FORMAT = "journeyman-competencies/1";

export interface CompetencyMap {
  packId: string;
  /** The pack's release (its version without build metadata), as chapter ids in the record carry it. */
  release: string;
  /** sha256 of the map file's bytes as fetched. */
  contentHash: string;
  /** Lesson id (unqualified, as in the corpus) to what completing it shows. */
  chapters: Record<string, string>;
}

/** Parse a fetched map; null when it is not one (a malformed map is dropped, never half-used). */
export async function parseCompetencyMap(
  text: string | null,
  packId: string,
  version: string,
): Promise<CompetencyMap | null> {
  if (!text) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  const v = raw as { format?: unknown; chapters?: unknown };
  if (v?.format !== COMPETENCIES_FORMAT || typeof v.chapters !== "object" || v.chapters === null) return null;
  const chapters: Record<string, string> = {};
  for (const [id, sentence] of Object.entries(v.chapters as Record<string, unknown>)) {
    if (typeof sentence === "string" && sentence.trim()) chapters[id] = sentence.trim();
  }
  return { packId, release: version.split("+")[0], contentHash: await sha256Hex(text), chapters };
}

/** The active pack's map, set when a pack loads; the export reads it (one pack is active at a time). */
let active: CompetencyMap | null = null;

export function setActiveCompetencies(map: CompetencyMap | null): void {
  active = map;
}

export function activeCompetencies(): CompetencyMap | null {
  return active;
}
