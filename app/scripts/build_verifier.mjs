#!/usr/bin/env node
// Build the standalone practice-record verifiers from src/verifier:
//
//   dist-verifier/verify-practice-record.html   one file, script inlined: open it, drop a record on it
//   dist-verifier/verify_practice_record.mjs    node verify_practice_record.mjs <record.json>
//   public/verify-practice-record.html          the page again, for the app to hand out with a record
//
// Both are built from the same checkRecord.ts the app uses, so the three verifiers cannot disagree. Neither
// holds a key or a URL; the page sets a Content-Security-Policy that forbids every network request.
//
//   npm run build:verifier
import { build } from "vite";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const APP = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(APP, "dist-verifier");

async function bundle(entry, format, external = []) {
  const result = await build({
    configFile: false,
    root: APP,
    logLevel: "warn",
    build: {
      write: false,
      minify: true,
      target: "es2022",
      lib: { entry: join(APP, entry), formats: [format], name: "JourneymanVerifier", fileName: "verifier" },
      rollupOptions: { external },
    },
  });
  const outputs = Array.isArray(result) ? result.flatMap((r) => r.output) : result.output;
  const chunk = outputs.find((o) => o.type === "chunk");
  if (!chunk) throw new Error(`no bundle produced for ${entry}`);
  return chunk.code;
}

const PAGE = (script) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'">
<title>Practice Record Verifier</title>
<style>
:root { --bg: #f7f7f5; --panel: #ffffff; --text: #1d1d1f; --muted: #5f6368; --line: #d9d9d4; --ok: #1e7b3c; --bad: #b3261e; }
@media (prefers-color-scheme: dark) { :root { --bg: #15171a; --panel: #1e2125; --text: #e8eaed; --muted: #9aa0a6; --line: #34383d; --ok: #6fd18f; --bad: #f28b82; } }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--text); font: 16px/1.55 -apple-system, "Segoe UI", system-ui, sans-serif; }
main { max-width: 760px; margin: 0 auto; padding: 32px 16px 64px; }
h1 { font-size: 1.6rem; margin: 0 0 6px; }
.lede { color: var(--muted); margin: 0 0 24px; }
#drop { display: block; border: 2px dashed var(--line); border-radius: 12px; padding: 32px 16px; text-align: center; background: var(--panel); cursor: pointer; }
#drop.over { border-color: var(--text); }
#drop input { display: block; margin: 12px auto 0; max-width: 100%; }
section { background: var(--panel); border: 1px solid var(--line); border-radius: 12px; padding: 16px 20px; margin-top: 16px; }
.verdict.ok { border-left: 6px solid var(--ok); }
.verdict.bad { border-left: 6px solid var(--bad); }
.verdict h2 { margin: 0 0 8px; font-size: 1.2rem; }
.verdict.ok h2 { color: var(--ok); }
.verdict.bad h2 { color: var(--bad); }
h3 { font-size: 1rem; margin: 0 0 8px; }
ul { margin: 0; padding-left: 20px; }
li + li { margin-top: 6px; }
.file, footer, .note, .group { color: var(--muted); font-size: 0.9rem; overflow-wrap: anywhere; }
.group { margin: 12px 0 4px; }
.mono { font-family: ui-monospace, Menlo, monospace; font-size: 0.8rem; overflow-wrap: anywhere; color: var(--muted); }
.report h2 { margin: 0 0 8px; font-size: 1.2rem; }
table { border-collapse: collapse; width: 100%; font-size: 0.92rem; }
th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid var(--line); overflow-wrap: anywhere; }
th { color: var(--muted); font-weight: 600; }
.actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 16px; }
.actions button { font: inherit; padding: 8px 14px; border-radius: 8px; border: 1px solid var(--line); background: var(--panel); color: var(--text); cursor: pointer; }
/* A report page leads with its record; the drop zone is for checking another file. */
body.has-record #drop { padding: 14px 16px; font-size: 0.9rem; }
@media print {
  :root { --bg: #ffffff; --panel: #ffffff; --text: #000000; --muted: #444444; --line: #bbbbbb; }
  #drop, .actions, footer { display: none; }
  section { break-inside: avoid; border-color: #bbbbbb; }
}
footer { margin-top: 32px; }
</style>
</head>
<body>
<main>
<h1>Practice Record Verifier</h1>
<p class="lede">Checks a Journeyman practice record (journeyman-practice-record.json) using nothing but the file. It runs in this page: the file is not uploaded anywhere, and the page makes no network requests.</p>
<label id="drop">Drop a practice record here, or choose it:<input id="file" type="file" accept=".json,application/json"></label>
<div id="result" aria-live="polite"></div>
<script id="embedded-record" type="application/json"></script>
<footer>It checks three things: that each session is linked to the one before it (the chain), that each session's device signature matches, and that the record's summary follows from its sessions.</footer>
</main>
<script>${script.replace(/<\/script/gi, "<\\/script")}</script>
</body>
</html>
`;

mkdirSync(OUT, { recursive: true });
const pageScript = await bundle("src/verifier/page.ts", "iife");
const page = PAGE(pageScript);
writeFileSync(join(OUT, "verify-practice-record.html"), page);
// The app offers the same page beside an exported record (Practice Record > Export), served from public/.
writeFileSync(join(APP, "public", "verify-practice-record.html"), page);
const cli = await bundle("src/verifier/cli.ts", "es", [/^node:/]);
writeFileSync(join(OUT, "verify_practice_record.mjs"), `#!/usr/bin/env node\n${cli}`);
console.log(`[build_verifier] wrote ${OUT}/verify-practice-record.html and verify_practice_record.mjs`);
