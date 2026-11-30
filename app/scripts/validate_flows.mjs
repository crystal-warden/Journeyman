// The authoring gate for guided-path lessons — the Definition of Done for generated flows.
//
// A lesson is accepted only when the REAL vendored kernel accepts it: parses, carries zero
// portability violations (deterministic edges only — the floor tier's contract), every edge is an
// event edge whose name the app can truthfully emit (observable_events.json), every step is
// reachable, and the lesson can actually end. The generator's self-report is never the DoD; this
// script's exit code is.
//
// Modes:
//   node scripts/validate_flows.mjs                     validate every lesson + goldens + partition
//   node scripts/validate_flows.mjs --update-goldens    same, but (re)write <id>.expected.json
//   node scripts/validate_flows.mjs --candidate <file> --id <chapterId>
//                                                       per-flow checks on one candidate document
//                                                       (no golden required) — the generator's
//                                                       inner loop
import { readFileSync, readdirSync, writeFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, basename } from "node:path";
import { parse, portabilityViolations, checkPredicate } from "../src/prismpath/prismpath.mjs";
import { serializeFlowGraph } from "./lib/serialize_flow_graph.mjs";
import { shadowedEventEdges } from "./lib/shadowedEventEdges.mjs";
import { floorCompletable } from "./lib/floorCompletable.mjs";
import { goalProblems } from "./lib/lessonGoals.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const flowsDir = join(here, "..", "src", "flows");
// The lessons are PACK content, PLACED into this checkout (npm run pack:place) — the validator
// verifies a placed pack against the shell's event-vocabulary CONTRACT (src/flows). A shell
// with no pack placed has nothing to verify; that is a supported state, not a failure.
// The pack is `rust-book` by default; JOURNEYMAN_PACK selects another placed pack (multi-pack).
const packId = process.env.JOURNEYMAN_PACK || "rust-book";
const packDir = join(here, "..", "public", "packs", packId);
const lessonsDir = join(packDir, "lessons");
/** Lessons that pass but should be told something: a missing `activity:` declaration. */
const lessonWarnings = [];

if (!existsSync(join(packDir, "manifest.json"))) {
  console.log(
    "[flows:validate] no pack placed at public/packs/rust-book — nothing to verify " +
      "(place one with: npm run pack:place -- <pack-repo>/packs/rust-book)",
  );
  process.exit(0);
}

const corpusIds = new Set(JSON.parse(readFileSync(join(packDir, "corpus.json"), "utf-8")).map((c) => c.id));
const vocabulary = new Set(JSON.parse(readFileSync(join(flowsDir, "observable_events.json"), "utf-8")));
// Events a floor device (no LLM) cannot produce — the mentor must have answered. A lesson whose
// only route to a terminal passes through one of these is not floor-completable (see validateFlow).
const MENTOR_ONLY_EVENTS = new Set(["mentor_replied"]);
// Union the pack's DECLARED toolchain event verbs (entry_event + command outcomes + extras) into
// the vocabulary — the same seam the `*_detour` exemption opens, so a pack that brings its own
// toolchain (bundled Python: python_run_passed, …) may await its own outcomes without the shell
// enumerating them. A pack that declares no toolchain (or `kind: "none"`) adds nothing. This
// mirrors `observableEventsFor` in src/flows/observedEvents.ts so emitter and validator agree.
{
  const manifest = JSON.parse(readFileSync(join(packDir, "manifest.json"), "utf-8"));
  const tc = manifest.toolchain;
  if (tc && tc.kind && tc.kind !== "none") {
    if (tc.entry_event) vocabulary.add(tc.entry_event);
    for (const c of tc.commands ?? []) {
      for (const v of Object.values(c.events ?? {})) if (v) vocabulary.add(v);
    }
    for (const e of tc.events ?? []) vocabulary.add(e);
  }
}
const worklists = JSON.parse(readFileSync(join(packDir, "worklists.json"), "utf-8"));
const readingOnly = worklists.readingOnly;
const teachable = worklists.teachable;

/** Per-flow checks. Returns a list of problems; empty means the kernel would accept it. */
function validateFlow(id, text) {
  const problems = [];
  if (!corpusIds.has(id)) {
    problems.push(`id "${id}" is not a corpus chapter id`);
  }
  if (readingOnly.includes(id)) {
    problems.push(`id "${id}" is reading-only — a lesson here contradicts the derived worklist`);
  }
  let graph;
  try {
    graph = parse(text);
  } catch (err) {
    problems.push(`kernel refused to parse: ${err.message ?? err}`);
    return problems;
  }
  if (graph.name !== id) {
    problems.push(
      `frontmatter name "${graph.name}" must equal the chapter id "${id}" — the name is the traceable identity`,
    );
  }
  // A lesson declares its activity: the app keeps a learner's place, and a finished lesson
  // finished, across pack updates while the value stays the same, and reopens the lesson when it changes. Without
  // it the place is keyed to the whole text, and any rewording reopens a finished lesson.
  if (
    !/^---\r?\n[\s\S]*?^activity:\s*\S/m.test(
      text
        .split(/^---\s*$/m)
        .slice(0, 2)
        .join("---\n"),
    )
  ) {
    lessonWarnings.push(
      `${id}: no \`activity:\` in its front matter; any change to its text will reopen it for learners who finished it`,
    );
  }
  for (const violation of portabilityViolations(graph)) {
    problems.push(
      `semantic edge [${violation.node}] -> ${violation.target}: the floor tier's kernel refuses this flow`,
    );
  }
  const nodeNames = Object.keys(graph.nodes);
  if (nodeNames.length < 2) {
    problems.push(`only ${nodeNames.length} step(s) — not a lesson`);
  }
  // Detour nodes are optional side-trips, not sequential steps, so they don't count against the
  // complexity cap — a lesson with 4 main steps and 5 concept detours is not "too long to follow".
  // Error steps (`read_error`, `read_error_<step>`) are recovery branches the same way: one shows only after a failed
  // run and returns to the requirement it belongs to, so a lesson with an error step per requirement is no longer to
  // follow than the requirements themselves (2026-10-25: every requirement reads its own failure).
  const isRecovery = (n) => n.endsWith("_detour") || n === "read_error" || n.startsWith("read_error_");
  const mainSteps = nodeNames.filter((n) => !isRecovery(n));
  if (mainSteps.length > 10) {
    problems.push(`${mainSteps.length} steps — split the lesson`);
  }
  // The lesson's goals, when it states them, are a list the shell lifts out of the brief (lib/lessonGoals.mjs).
  problems.push(...goalProblems(text, graph.start));
  const serialized = serializeFlowGraph(graph);
  // Two edges from one node awaiting the SAME event are ambiguous: the kernel routes the first and
  // the second is unreachable dead prose. Extracted to a pure helper that mirrors PrismPath's
  // `_check_event_shadowing` so the shell and the Python reference agree; proved by
  // shadowedEventEdges.test.ts.
  problems.push(...shadowedEventEdges(serialized));
  for (const [name, node] of Object.entries(serialized.nodes)) {
    for (const edge of node.edges) {
      for (const problem of checkPredicate(edge.condition)) {
        problems.push(`[${name}]: ${problem}`);
      }
      if (!edge.isEvent || edge.eventName === null) {
        problems.push(
          `[${name}] -> ${edge.target} ("${edge.condition}"): every edge must be "on event <name>" — nothing else is observable`,
        );
      } else if (
        !vocabulary.has(edge.eventName) &&
        // Artifact-qualified event: `<base>@<file>` correlates a completion with the specific file the
        // lesson named (so an unrelated flow does not complete the step). Valid iff `<base>` is a real
        // emitted event — the shell emits `<base>@<artifact>` alongside `<base>` (observedEvents.ts).
        !(edge.eventName.includes("@") && vocabulary.has(edge.eventName.split("@")[0])) &&
        !edge.target.endsWith("_detour")
      ) {
        // Suggestion-class exemption: an edge INTO a `*_detour` node is a detour entry, emitted by
        // the suggestion layer (not the observable-work path), so the pack names its own detour
        // events without the shell vocabulary enumerating pack-specific ids. The event that LEAVES
        // a detour (the "continue" click) is a real observable event and stays in the vocabulary.
        problems.push(`[${name}] awaits "${edge.eventName}", which the app never emits (see observable_events.json)`);
      }
      if (!(edge.target in graph.nodes)) {
        problems.push(`[${name}] -> ${edge.target}: no such step`);
      }
    }
  }
  // Reachability and termination: a step no event sequence reaches is dead prose, and a lesson
  // with no reachable terminal can never complete.
  const reachable = new Set();
  const queue = [graph.start];
  while (queue.length) {
    const node = queue.shift();
    if (reachable.has(node) || !(node in graph.nodes)) continue;
    reachable.add(node);
    for (const edge of serialized.nodes[node]?.edges ?? []) {
      queue.push(edge.target);
    }
  }
  for (const name of nodeNames) {
    if (!reachable.has(name)) {
      problems.push(`[${name}] is unreachable from "${graph.start}"`);
    }
  }
  const terminals = [...reachable].filter((n) => (serialized.nodes[n]?.edges ?? []).length === 0);
  if (terminals.length === 0) {
    problems.push("no reachable terminal step — the lesson cannot complete");
  }
  // Floor-tier completability: the mentor is a higher-tier ENRICHMENT, never the only way forward.
  // A model-less floor device must be able to finish the lesson without the LLM. (Pure helper so the
  // rule is proved in floorCompletable.test.ts.)
  problems.push(...floorCompletable(serialized, graph.start, MENTOR_ONLY_EVENTS));
  return problems;
}

function fail(problemsByFlow) {
  for (const [flow, problems] of Object.entries(problemsByFlow)) {
    for (const problem of problems) console.error(`✗ ${flow}: ${problem}`);
  }
  process.exit(1);
}

// ---------------------------------------------------------------- candidate mode
const argv = process.argv.slice(2);
const candidateAt = argv.indexOf("--candidate");
if (candidateAt !== -1) {
  const file = argv[candidateAt + 1];
  const idAt = argv.indexOf("--id");
  const id = idAt !== -1 ? argv[idAt + 1] : null;
  if (!file || !id) {
    console.error("usage: validate_flows.mjs --candidate <file> --id <chapterId>");
    process.exit(2);
  }
  const problems = validateFlow(id, readFileSync(file, "utf-8"));
  if (problems.length) fail({ [id]: problems });
  console.log(`[flows:validate] candidate ${id}: clean`);
  process.exit(0);
}

// ---------------------------------------------------------------- full-directory mode
const updateGoldens = argv.includes("--update-goldens");
const problemsByFlow = {};
const problem = (flow, text) => (problemsByFlow[flow] = [...(problemsByFlow[flow] ?? []), text]);

// The partition itself is a gate: every corpus id is exactly one of teachable / reading-only.
const partition = new Set([...readingOnly, ...teachable]);
for (const id of corpusIds) {
  if (!partition.has(id)) problem("worklist", `corpus id "${id}" is in neither list`);
}
for (const id of partition) {
  if (!corpusIds.has(id)) problem("worklist", `worklist id "${id}" is not in the corpus`);
}
for (const id of readingOnly) {
  if (teachable.includes(id)) problem("worklist", `"${id}" is in both lists`);
}

const lessonFiles = existsSync(lessonsDir) ? readdirSync(lessonsDir).filter((f) => f.endsWith(".md")) : [];
const seenNames = new Map();
let goldensWritten = 0;

for (const file of lessonFiles) {
  const id = basename(file, ".md");
  const text = readFileSync(join(lessonsDir, file), "utf-8");
  const problems = validateFlow(id, text);
  if (problems.length) {
    problemsByFlow[id] = problems;
    continue;
  }
  const graph = parse(text);
  if (seenNames.has(graph.name)) {
    problem(id, `duplicate flow name "${graph.name}" (also ${seenNames.get(graph.name)})`);
    continue;
  }
  seenNames.set(graph.name, id);
  // The golden pins the serialized shape for BOTH kernels' test suites.
  const goldenPath = join(lessonsDir, `${id}.expected.json`);
  const serialized = JSON.stringify(serializeFlowGraph(graph), null, 2) + "\n";
  if (updateGoldens) {
    writeFileSync(goldenPath, serialized);
    goldensWritten += 1;
  } else if (!existsSync(goldenPath)) {
    problem(id, "no golden — run with --update-goldens and review the diff");
  } else if (readFileSync(goldenPath, "utf-8") !== serialized) {
    problem(id, "golden is stale — regenerate deliberately with --update-goldens");
  }
}

// Orphan goldens: a golden without its lesson asserts nothing and will confuse both test suites.
const goldenFiles = existsSync(lessonsDir) ? readdirSync(lessonsDir).filter((f) => f.endsWith(".expected.json")) : [];
for (const file of goldenFiles) {
  const id = basename(file, ".expected.json");
  if (!lessonFiles.includes(`${id}.md`)) {
    problem(id, "orphan golden — its lesson no longer exists");
  }
}

if (Object.keys(problemsByFlow).length) fail(problemsByFlow);
if (lessonWarnings.length) {
  console.log(`[flows:validate] ${lessonWarnings.length} lesson(s) declare no activity, e.g. ${lessonWarnings[0]}`);
}
console.log(
  `[flows:validate] ${lessonFiles.length} lesson(s) clean` +
    (updateGoldens ? `, ${goldensWritten} golden(s) written` : "") +
    `; worklist partition holds (${teachable.length} teachable / ${readingOnly.length} reading-only)`,
);
