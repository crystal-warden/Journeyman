// Regenerate src/flows/guided_path.expected.json — the shared fixture BOTH kernel serializers
// assert against (vitest via the .mjs adapter, cargo via prismpath-rs). Run this only when the
// lesson or the serialized shape changes ON PURPOSE; the diff is the review.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { parse } from "../src/prismpath/prismpath.mjs";
import { serializeFlowGraph } from "./lib/serialize_flow_graph.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const flowPath = join(here, "..", "src", "flows", "__fixtures__", "guided_path.md");
const outPath = join(here, "..", "src", "flows", "__fixtures__", "guided_path.expected.json");

const serialized = serializeFlowGraph(parse(readFileSync(flowPath, "utf-8")));
writeFileSync(outPath, JSON.stringify(serialized, null, 2) + "\n");
console.log(`[flows:fixture] wrote ${outPath} (${Object.keys(serialized.nodes).length} nodes)`);
