import type { Certainty, Contest, Site } from "./codemap";

/** What the code map graph (CodeMapGraph.tsx) draws: one node per name, folded from the where answer's sites. */

export interface GraphNode {
  /** The dotted name, or the text of a call whose target can't be told. */
  name: string;
  certainty: Certainty;
  /** How many sites the line stands for (a function that calls it three times is one node, three sites). */
  sites: number;
  file: string;
  line: number;
  test: boolean;
  note?: string;
  /** A certain line one of whose sites a second checker contests: the first such site's contest. */
  contested?: Contest;
}

/** The most a column shows; the rest are counted, and the list view holds them all. */
export const COLUMN_MAX = 8;

const RANK: Record<Certainty, number> = { unknown: 0, heuristic: 1, semantic: 2 };

/** One node per name: a name's sites are folded together, and the line is as sure as its least sure site. A certain
 *  line is contested when any of its sites is; a line less sure than certain says that instead. */
export function foldSites(sites: Site[], test = false): GraphNode[] {
  const nodes = new Map<string, GraphNode>();
  for (const s of sites) {
    const name = s.name ?? `${s.file}:${s.line}`;
    const certainty = s.certainty ?? "semantic";
    const contested = certainty === "semantic" ? s.contested : undefined;
    const seen = nodes.get(name);
    if (!seen) {
      nodes.set(name, { name, certainty, sites: 1, file: s.file, line: s.line, test, note: s.note, contested });
    } else {
      seen.sites += 1;
      seen.contested ??= contested;
      if (RANK[certainty] < RANK[seen.certainty]) {
        seen.certainty = certainty;
        seen.note = s.note ?? seen.note;
      }
    }
  }
  for (const node of nodes.values()) {
    if (node.certainty !== "semantic" || !node.contested) delete node.contested;
  }
  return [...nodes.values()];
}
