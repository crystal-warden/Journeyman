#!/usr/bin/env node
// Standalone validator for `journeyman-pack/1` content packs.
//
//   node scripts/validate_pack.mjs <pack-dir> [--privileged] [--json]
//
// Exit 0: no problems. Exit 1: one or more problems (each printed). Exit 2: usage error.
// `--privileged` additionally lists the privileged fields the pack uses (spec section 6), the input
// to a future trust-tier decision. Warnings never change the exit code.
//
// No dependencies beyond Node's standard library, and no import from the shell's source tree: a
// third party can run this with a single file. It checks STRUCTURE (the format); it does not run the
// PrismPath kernel over lessons. That is `npm run flows:validate` (scripts/validate_flows.mjs),
// which also needs the shell's event vocabulary.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const FORMAT = "journeyman-pack/1";

const SHA256 = /^[0-9a-f]{64}$/;
const PLACEHOLDER = /\$\{([^}]*)\}/g;
const KNOWN_PLACEHOLDERS = new Set(["root", "vendor", "ws"]);

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isStr = (v) => typeof v === "string";
const isStrArr = (v) => Array.isArray(v) && v.every(isStr);
const isPosInt = (v) => Number.isInteger(v) && v > 0;
const isNonNegInt = (v) => Number.isInteger(v) && v >= 0;
const sha256Hex = (buf) => createHash("sha256").update(buf).digest("hex");

/** Mirrors `valid_pack_id` (workspace/fs.rs): 1 to 64 of `[A-Za-z0-9._-]`, starting with a letter or digit (scripts/pack_id_cases.json). */
export function validPackId(id) {
  return isStr(id) && id !== "." && id !== ".." && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(id);
}

/**
 * A pack-relative path: relative, forward slashes, no empty / "." / ".." segment, no ":" or backslash,
 * at most 200 characters. Mirrors the shell's `pack_rel_path_ok` (toolchain/toolchain.rs) and
 * `safePackPath` (content/packLoader.ts), which refuse a pack that breaks it.
 */
export function safeRelPath(p) {
  if (!isStr(p) || p.length === 0 || p.length > 200) return false;
  if (p.startsWith("/") || p.includes("\\") || p.includes(":")) return false;
  return p.split("/").every((s) => s !== "" && s !== "." && s !== "..");
}

/** Mirrors `validate_workspace_rel_path` (workspace/fs.rs:61) for portfolio entries' workspace paths. */
export function validWorkspacePath(p) {
  if (!isStr(p) || p.length === 0 || p.length > 200) return false;
  if (p.startsWith("/") || p.includes("\\")) return false;
  const segs = p.split("/");
  for (const s of segs) {
    if (s === "" || s === "." || s === "..") return false;
    if (!/^[A-Za-z0-9._-]+$/.test(s)) return false;
  }
  return !segs[0].startsWith(".");
}

/**
 * Mirrors `ro_bind_allowed` (toolchain/toolchain.rs): a bind is mounted only when it is `${root}` or
 * `${vendor}`, optionally followed by `/` and a relative path with no empty, "." or ".." segment.
 */
export function roBindAllowed(b) {
  if (!isStr(b)) return false;
  const rest = b.startsWith("${root}") ? b.slice(7) : b.startsWith("${vendor}") ? b.slice(9) : null;
  if (rest === null) return false;
  if (rest === "") return true;
  if (!rest.startsWith("/")) return false;
  const rel = rest.slice(1);
  if (rel.includes("\\") || rel.includes("${")) return false;
  return rel.split("/").every((s) => s !== "" && s !== "." && s !== "..");
}

/** Walk every file under `dir`, returning pack-relative forward-slash paths. */
function walk(dir, base = dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) walk(full, base, out);
    else
      out.push(
        full
          .slice(base.length + 1)
          .split("\\")
          .join("/"),
      );
  }
  return out;
}

/** Minimal flow-document frontmatter reader: `---\nkey: value\n...---`. Returns null if absent. */
function frontmatter(text) {
  if (!text.startsWith("---")) return null;
  const end = text.indexOf("\n---", 3);
  if (end < 0) return null;
  const fm = {};
  for (const line of text.slice(3, end).split("\n")) {
    const m = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line.trim());
    if (m) fm[m[1]] = m[2].trim();
  }
  return fm;
}

// Keys that are ignored by the shell and by this validator when they are free-form commentary.
const isCommentKey = (k) => k === "note" || k.startsWith("_");

/**
 * Validate the pack at `dir`. Returns `{ problems, warnings, privileged, manifest }`. Never throws
 * for a malformed pack: every failure is a problem string.
 */
export function validatePack(dir) {
  const problems = [];
  const warnings = [];
  const problem = (where, msg) => problems.push(`${where}: ${msg}`);
  const warn = (where, msg) => warnings.push(`${where}: ${msg}`);
  const root = resolve(dir);

  /** Read + parse a JSON file under the pack. Returns `{ value, bytes }` or null (problem recorded). */
  const readJson = (rel, where, { required = true } = {}) => {
    if (!safeRelPath(rel)) {
      problem(where, `path "${rel}" is not a safe pack-relative path`);
      return null;
    }
    const full = join(root, rel);
    if (!existsSync(full) || !statSync(full).isFile()) {
      if (required) problem(where, `file "${rel}" does not exist`);
      return null;
    }
    const bytes = readFileSync(full);
    try {
      return { value: JSON.parse(bytes.toString("utf8")), bytes };
    } catch (e) {
      problem(where, `"${rel}" is not valid JSON (${e.message})`);
      return null;
    }
  };

  if (!existsSync(root) || !statSync(root).isDirectory()) {
    problem("pack", `"${dir}" is not a directory`);
    return { problems, warnings, privileged: [], manifest: null };
  }

  // ------------------------------------------------------------------ manifest.json
  const m = readJson("manifest.json", "manifest");
  if (!m) return { problems, warnings, privileged: [], manifest: null };
  const manifest = m.value;
  if (!isObj(manifest)) {
    problem("manifest", "manifest.json must be a JSON object");
    return { problems, warnings, privileged: [], manifest: null };
  }

  if (manifest.format !== FORMAT) {
    problem(
      "manifest.format",
      `must be "${FORMAT}" (the shell refuses any other value), got ${JSON.stringify(manifest.format)}`,
    );
  }
  if (!isStr(manifest.id) || manifest.id === "") problem("manifest.id", "required non-empty string");
  else {
    if (!validPackId(manifest.id)) {
      problem(
        "manifest.id",
        `"${manifest.id}" is not a valid pack id (1-64 chars of [A-Za-z0-9._-], not starting with "_" and not "." or "..")`,
      );
    }
    if (manifest.id !== basename(root)) {
      warn(
        "manifest.id",
        `"${manifest.id}" differs from the directory name "${basename(root)}"; the shell loads /packs/<directory> but keys progress by manifest.id`,
      );
    }
  }
  if (!isStr(manifest.name) || manifest.name === "") problem("manifest.name", "required non-empty string");
  if (!isStr(manifest.version) || manifest.version === "") problem("manifest.version", "required non-empty string");
  else if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/.test(manifest.version)) {
    warn(
      "manifest.version",
      `"${manifest.version}" is not semver; the ledger strips "+build" metadata before the first "+"`,
    );
  }
  if (manifest.license !== undefined && !isStr(manifest.license)) problem("manifest.license", "must be a string");
  if (manifest.description !== undefined && !isStr(manifest.description))
    problem("manifest.description", "must be a string");

  if (manifest.third_party !== undefined) {
    if (!isObj(manifest.third_party)) problem("manifest.third_party", "must be an object of objects");
    else {
      for (const [k, v] of Object.entries(manifest.third_party)) {
        if (!isObj(v)) problem(`manifest.third_party.${k}`, "must be an object");
        else {
          for (const f of ["role", "license", "upstream", "notice"]) {
            if (v[f] !== undefined && !isStr(v[f])) problem(`manifest.third_party.${k}.${f}`, "must be a string");
          }
        }
      }
    }
  }

  if (manifest.embedder !== undefined) {
    const e = manifest.embedder;
    if (!isObj(e)) problem("manifest.embedder", "must be an object");
    else {
      if (!isStr(e.id) || e.id === "") problem("manifest.embedder.id", "required non-empty string");
      if (e.revision !== undefined && !isStr(e.revision)) problem("manifest.embedder.revision", "must be a string");
      if (e.dim !== undefined && !isPosInt(e.dim)) problem("manifest.embedder.dim", "must be a positive integer");
    }
  }

  if (manifest.counts !== undefined) {
    if (!isObj(manifest.counts)) problem("manifest.counts", "must be an object of non-negative integers");
    else {
      for (const [k, v] of Object.entries(manifest.counts)) {
        if (!isNonNegInt(v)) problem(`manifest.counts.${k}`, "must be a non-negative integer");
      }
    }
  }

  // mentor: false makes an edition with no AI in it
  if (manifest.mentor !== undefined && typeof manifest.mentor !== "boolean")
    problem("manifest.mentor", "must be true or false");

  // tutor
  if (manifest.tutor !== undefined) {
    const t = manifest.tutor;
    if (!isObj(t)) problem("manifest.tutor", "must be an object");
    else {
      if (t.tutorNoun !== undefined && !isStr(t.tutorNoun)) problem("manifest.tutor.tutorNoun", "must be a string");
      if (t.systemRules !== undefined && !isStr(t.systemRules))
        problem("manifest.tutor.systemRules", "must be a string");
      if (
        t.topicalityThreshold !== undefined &&
        !(typeof t.topicalityThreshold === "number" && t.topicalityThreshold >= 0 && t.topicalityThreshold <= 1)
      ) {
        problem("manifest.tutor.topicalityThreshold", "must be a number in [0, 1]");
      }
      if (t.codeTags !== undefined) {
        if (!isObj(t.codeTags)) problem("manifest.tutor.codeTags", "must be an object");
        else {
          for (const f of ["native", "auxiliary"]) {
            if (t.codeTags[f] !== undefined && !isStrArr(t.codeTags[f]))
              problem(`manifest.tutor.codeTags.${f}`, "must be an array of strings");
          }
        }
      }
      if (!isStr(t.systemRules) || !t.systemRules || !isStrArr(t.codeTags?.native) || t.codeTags.native.length === 0) {
        warn(
          "manifest.tutor",
          "without systemRules and a non-empty codeTags.native the shell builds no tutor scope (tutorScopeFrom returns null) and enforces no language rules",
        );
      }
    }
  }

  // toolchain
  if (manifest.toolchain !== undefined) validateToolchain(manifest.toolchain, problem, warn);

  // files
  const files = manifest.files;
  const fileKeys = [
    "corpus",
    "content_bank",
    "index",
    "worklists",
    "lessons_dir",
    "notice",
    "errors",
    "portfolio",
    "concepts",
    "competencies",
  ];
  if (!isObj(files)) problem("manifest.files", "required object");
  else {
    if (!isStr(files.corpus) || files.corpus === "") problem("manifest.files.corpus", "required non-empty string");
    for (const k of fileKeys) {
      if (files[k] !== undefined) {
        if (!isStr(files[k]) || files[k] === "") problem(`manifest.files.${k}`, "must be a non-empty string");
        else if (!safeRelPath(files[k].replace(/\/$/, "")))
          problem(`manifest.files.${k}`, `"${files[k]}" is not a safe pack-relative path`);
      }
    }
    for (const k of Object.keys(files)) {
      if (!fileKeys.includes(k) && !isCommentKey(k)) warn(`manifest.files.${k}`, "unknown key; the shell ignores it");
    }
  }

  // The oldest app that runs the pack, and where its releases are listed. The app
  // refuses a requires_app it cannot read, and follows only an https:// update address.
  const SEMVER = /^v?\d+(\.\d+){0,2}(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/;
  if (manifest.requires_app !== undefined && !(isStr(manifest.requires_app) && SEMVER.test(manifest.requires_app))) {
    problem("manifest.requires_app", "must be a version such as 1.2.0");
  }
  // The oldest version of the pack that may be installed or gone back to once this one is installed. The app refuses
  // everything below a minimum it cannot read, so it must parse.
  if (
    manifest.min_pack_version !== undefined &&
    !(isStr(manifest.min_pack_version) && SEMVER.test(manifest.min_pack_version))
  ) {
    problem("manifest.min_pack_version", "must be a version such as 1.2.0");
  }
  if (manifest.updates !== undefined) {
    if (!isObj(manifest.updates) || !isStr(manifest.updates.url) || !manifest.updates.url.startsWith("https://")) {
      problem("manifest.updates", 'must be {"url": "https://.../latest.json"}');
    }
  }
  if (manifest.version !== undefined && !(isStr(manifest.version) && SEMVER.test(manifest.version))) {
    warn("manifest.version", "is not a semver version; the app cannot tell whether an update is newer");
  }

  // The recipe the manifest was emitted from (recipegen's emit: recipe path, its sha256, the generator and its commit), so
  // `gen_manifest --check` can tell a stale manifest. The app reads nothing from it.
  if (manifest.generated_from !== undefined) {
    const g = manifest.generated_from;
    if (!isObj(g) || !isStr(g.recipe) || !isStr(g.recipe_sha256) || !isStr(g.generator_commit)) {
      warn(
        "manifest.generated_from",
        "should be {recipe, recipe_sha256, generator, generator_commit} as recipegen writes it",
      );
    }
  }
  const known = new Set([
    "format",
    "id",
    "name",
    "version",
    "license",
    "description",
    "third_party",
    "embedder",
    "mentor",
    "tutor",
    "toolchain",
    "files",
    "counts",
    "event_vocabulary_note",
    "sample",
    "parts",
    "requires_app",
    "min_pack_version",
    "updates",
    "generated_from",
  ]);
  for (const k of Object.keys(manifest)) {
    if (!known.has(k) && !isCommentKey(k)) warn(`manifest.${k}`, "unknown top-level key; the shell ignores it");
  }

  // ------------------------------------------------------------------ referenced files
  let corpus = null;
  let corpusIds = [];
  let corpusBytes = null;
  if (isObj(files) && isStr(files.corpus)) {
    const r = readJson(files.corpus, "corpus");
    if (r) {
      corpusBytes = r.bytes;
      if (!Array.isArray(r.value) || r.value.length === 0) problem("corpus", "must be a non-empty array of chapters");
      else {
        corpus = r.value;
        const seen = new Set();
        corpus.forEach((c, i) => {
          if (!isObj(c) || !isStr(c.id) || c.id === "" || !isStr(c.title) || !isStr(c.content)) {
            problem(`corpus[${i}]`, "each chapter needs string id, title and content");
            return;
          }
          if (!/^[A-Za-z0-9._-]+$/.test(c.id) || c.id === "." || c.id === "..")
            problem(
              `corpus[${i}]`,
              `chapter id "${c.id}" must be [A-Za-z0-9._-]+ (it becomes a lesson file name and a progress key)`,
            );
          if (c.id.includes(":"))
            problem(`corpus[${i}]`, `chapter id "${c.id}" contains ":", which is the progress-key separator`);
          if (seen.has(c.id)) problem(`corpus[${i}]`, `duplicate chapter id "${c.id}"`);
          seen.add(c.id);
          corpusIds.push(c.id);
        });
      }
    }
  }
  const corpusSet = new Set(corpusIds);

  // The free sample and the content map: every id they name must be a chapter, and the
  // parts must start in corpus order, or the shell would lock or group the wrong pages.
  if (manifest.sample !== undefined) {
    const sm = manifest.sample;
    if (!isObj(sm) || !isStr(sm.through)) problem("manifest.sample", 'must be an object with "through": a chapter id');
    else {
      if (corpus && !corpusSet.has(sm.through))
        problem("manifest.sample.through", `"${sm.through}" is not a corpus chapter id`);
      if (sm.note !== undefined && !isStr(sm.note)) problem("manifest.sample.note", "must be a string");
    }
  }
  if (manifest.parts !== undefined) {
    if (!Array.isArray(manifest.parts) || manifest.parts.length === 0)
      problem("manifest.parts", "must be a non-empty array");
    else {
      let last = -1;
      manifest.parts.forEach((pt, i) => {
        const where = `manifest.parts[${i}]`;
        if (!isObj(pt) || !isStr(pt.title) || pt.title === "" || !isStr(pt.first)) {
          problem(where, 'must be an object with a non-empty "title" and "first" (a chapter id)');
          return;
        }
        if (pt.summary !== undefined && !isStr(pt.summary)) problem(`${where}.summary`, "must be a string");
        if (!corpus) return;
        const at = corpusIds.indexOf(pt.first);
        if (at < 0) problem(`${where}.first`, `"${pt.first}" is not a corpus chapter id`);
        else if (at <= last)
          problem(`${where}.first`, `"${pt.first}" does not come after the previous part's first chapter`);
        else last = at;
      });
    }
  }

  if (isObj(files) && isStr(files.content_bank)) {
    const r = readJson(files.content_bank, "content_bank");
    if (r) {
      if (!isObj(r.value)) problem("content_bank", "must be an object keyed by chapter id");
      else {
        for (const [id, entry] of Object.entries(r.value)) {
          if (corpus && !corpusSet.has(id)) problem("content_bank", `key "${id}" is not a corpus chapter id`);
          if (!isObj(entry)) problem(`content_bank.${id}`, "entry must be an object");
          else {
            for (const f of ["title", "label"])
              if (entry[f] !== undefined && !isStr(entry[f])) problem(`content_bank.${id}.${f}`, "must be a string");
            if (entry.summary !== undefined && !isStr(entry.summary) && !isStrArr(entry.summary))
              problem(
                `content_bank.${id}.summary`,
                "must be a string (an array of strings is accepted for older packs)",
              );
            if (entry.flow_lab !== undefined && typeof entry.flow_lab !== "boolean")
              problem(`content_bank.${id}.flow_lab`, "must be a boolean");
            for (const f of ["quizzes", "exercises", "hints", "flashcards", "pitfalls", "worked_examples"]) {
              if (entry[f] !== undefined && !Array.isArray(entry[f]))
                problem(`content_bank.${id}.${f}`, "must be an array");
            }
            if (Array.isArray(entry.quizzes)) {
              entry.quizzes.forEach((q, i) => {
                if (!isObj(q) || !isStr(q.question) || !isStr(q.correct) || !isStrArr(q.distractors)) {
                  problem(
                    `content_bank.${id}.quizzes[${i}]`,
                    "needs string question, string correct, string[] distractors",
                  );
                  return;
                }
                // Optional: why the correct answer is right, and one line per distractor, aligned with `distractors`.
                if (q.explain !== undefined && (!isStr(q.explain) || !q.explain.trim())) {
                  problem(`content_bank.${id}.quizzes[${i}].explain`, "must be a non-empty string");
                }
                if (q.distractor_why !== undefined) {
                  if (!isStrArr(q.distractor_why) || q.distractor_why.some((w) => !w.trim())) {
                    problem(`content_bank.${id}.quizzes[${i}].distractor_why`, "must be an array of non-empty strings");
                  } else if (q.distractor_why.length !== q.distractors.length) {
                    problem(
                      `content_bank.${id}.quizzes[${i}].distractor_why`,
                      `has ${q.distractor_why.length} line(s) for ${q.distractors.length} distractor(s); one line per distractor, in the same order`,
                    );
                  }
                }
              });
            }
          }
        }
        if (corpus) {
          for (const id of corpusIds)
            if (!(id in r.value))
              warn("content_bank", `chapter "${id}" has no entry (the reader shows no practice for it)`);
        }
      }
    }
  }

  // worklists
  let worklists = null;
  if (isObj(files) && isStr(files.worklists)) {
    const r = readJson(files.worklists, "worklists");
    if (r) {
      const w = r.value;
      if (!isObj(w) || !isStrArr(w.teachable) || !isStrArr(w.readingOnly)) {
        problem("worklists", 'must be an object with string-array fields "teachable" and "readingOnly"');
      } else worklists = w;
    }
  } else if (isObj(files)) {
    warn("manifest.files.worklists", "absent: the shell then treats every chapter as non-teachable (no lessons)");
  }

  // errors
  if (isObj(files) && isStr(files.errors)) {
    const r = readJson(files.errors, "errors");
    if (r) {
      if (!isObj(r.value)) problem("errors", "must be an object keyed by error code");
      else {
        for (const [code, v] of Object.entries(r.value)) {
          // parseErrorMap silently DROPS a malformed entry; the validator makes that loud.
          if (
            !isObj(v) ||
            !isStr(v.title) ||
            !v.title ||
            !isStr(v.plain) ||
            !v.plain ||
            !isStr(v.fix) ||
            !v.fix ||
            (v.chapterId !== undefined && !isStr(v.chapterId)) ||
            (v.match !== undefined && !isStr(v.match))
          ) {
            problem(
              `errors.${code}`,
              "needs non-empty string title, plain, fix; optional string chapterId, match (the shell silently drops a malformed entry)",
            );
          } else if (v.chapterId !== undefined && corpus && !corpusSet.has(v.chapterId)) {
            problem(`errors.${code}`, `chapterId "${v.chapterId}" is not a corpus chapter id`);
          }
        }
      }
    }
  }

  // retrieval index
  if (isObj(files)) {
    const idxRel = files.index ?? "index.json";
    const r = readJson(idxRel, "index", { required: files.index !== undefined });
    if (r) {
      const ix = r.value;
      if (!isObj(ix)) problem("index", "must be an object");
      else {
        for (const [f, ok] of [
          ["version", isNonNegInt(ix.version)],
          ["embedder_id", isStr(ix.embedder_id) && ix.embedder_id !== ""],
          ["query_instruction", isStr(ix.query_instruction)],
          ["corpus_sha256", isStr(ix.corpus_sha256) && SHA256.test(ix.corpus_sha256)],
          ["chunk_chars", isPosInt(ix.chunk_chars)],
          ["overlap_chars", isNonNegInt(ix.overlap_chars)],
          ["breadcrumb", typeof ix.breadcrumb === "boolean"],
          ["dim", isPosInt(ix.dim)],
          ["chapters", isStrArr(ix.chapters)],
          ["chunks", Array.isArray(ix.chunks)],
          ["vectors", isStr(ix.vectors)],
        ]) {
          if (!ok) problem(`index.${f}`, "missing or of the wrong type");
        }
        if (
          corpusBytes &&
          isStr(ix.corpus_sha256) &&
          SHA256.test(ix.corpus_sha256) &&
          ix.corpus_sha256 !== sha256Hex(corpusBytes)
        ) {
          problem(
            "index.corpus_sha256",
            "does not equal sha256(corpus file bytes); the shell disables semantic retrieval for a stale index",
          );
        }
        if (
          isStrArr(ix.chapters) &&
          corpus &&
          (ix.chapters.length !== corpusIds.length || ix.chapters.some((c, i) => c !== corpusIds[i]))
        ) {
          problem("index.chapters", "does not list the corpus chapter ids in corpus order");
        }
        if (
          ix.plain_sha256 !== undefined &&
          (!isStrArr(ix.plain_sha256) || (isStrArr(ix.chapters) && ix.plain_sha256.length !== ix.chapters.length))
        ) {
          problem("index.plain_sha256", "must be a string array with one digest per chapter");
        }
        if (isStr(ix.vectors) && Array.isArray(ix.chunks) && isPosInt(ix.dim)) {
          const bytes = Buffer.from(ix.vectors, "base64").length;
          if (bytes !== ix.chunks.length * ix.dim * 4) {
            problem(
              "index.vectors",
              `decodes to ${bytes} bytes; expected chunks(${ix.chunks.length}) x dim(${ix.dim}) x 4 (float32)`,
            );
          }
        }
        if (
          isObj(manifest.embedder) &&
          isStr(manifest.embedder.id) &&
          isStr(ix.embedder_id) &&
          !ix.embedder_id.startsWith(manifest.embedder.id)
        ) {
          warn(
            "index.embedder_id",
            `"${ix.embedder_id}" does not begin with manifest.embedder.id "${manifest.embedder.id}"`,
          );
        }
        if (
          isObj(manifest.embedder) &&
          isPosInt(manifest.embedder.dim) &&
          isPosInt(ix.dim) &&
          manifest.embedder.dim !== ix.dim
        ) {
          problem("index.dim", `${ix.dim} differs from manifest.embedder.dim ${manifest.embedder.dim}`);
        }
      }
    }
  }

  // notice
  if (isObj(files) && isStr(files.notice) && safeRelPath(files.notice) && !existsSync(join(root, files.notice))) {
    problem("manifest.files.notice", `file "${files.notice}" does not exist`);
  }

  // lessons
  let lessonIds = [];
  if (isObj(files) && isStr(files.lessons_dir) && safeRelPath(files.lessons_dir.replace(/\/$/, ""))) {
    const ldir = join(root, files.lessons_dir);
    if (!existsSync(ldir) || !statSync(ldir).isDirectory()) {
      problem("manifest.files.lessons_dir", `directory "${files.lessons_dir}" does not exist`);
    } else {
      const names = readdirSync(ldir);
      const mds = names.filter((n) => n.endsWith(".md"));
      lessonIds = mds.map((n) => n.slice(0, -3));
      for (const n of names) {
        const full = join(ldir, n);
        if (n.endsWith(".md")) {
          const id = n.slice(0, -3);
          const fm = frontmatter(readFileSync(full, "utf8"));
          if (!fm) problem(`lessons/${n}`, 'a lesson is a flow document and must start with "---" frontmatter');
          else {
            if (fm.name !== id)
              problem(`lessons/${n}`, `frontmatter name "${fm.name}" must equal the chapter id "${id}"`);
            if (!fm.start) problem(`lessons/${n}`, 'frontmatter needs a "start:" step');
          }
          if (corpus && !corpusSet.has(id)) problem(`lessons/${n}`, `"${id}" is not a corpus chapter id`);
        } else if (n.endsWith(".expected.json")) {
          if (!names.includes(n.slice(0, -".expected.json".length) + ".md"))
            problem(`lessons/${n}`, "orphan golden: its lesson does not exist");
          else readJson(`${files.lessons_dir.replace(/\/$/, "")}/${n}`, `lessons/${n}`);
        } else if (n.endsWith(".suggest.json") || n.endsWith(".lock.json")) {
          const lid = n.replace(/\.(suggest|lock)\.json$/, "");
          if (!names.includes(`${lid}.md`)) problem(`lessons/${n}`, "detour artifact for a lesson that does not exist");
          const r = readJson(`${files.lessons_dir.replace(/\/$/, "")}/${n}`, `lessons/${n}`);
          if (r && n.endsWith(".suggest.json")) {
            if (
              !Array.isArray(r.value) ||
              !r.value.every((d) => isObj(d) && isStr(d.detourId) && isStr(d.gloss) && isStrArr(d.questions))
            ) {
              problem(`lessons/${n}`, "must be an array of {detourId, gloss, questions[]}");
            }
          } else if (r) {
            const l = r.value;
            if (
              !isObj(l) ||
              !isNonNegInt(l.version) ||
              !isStr(l.lesson) ||
              !isObj(l.embedder) ||
              !isObj(l.conditions) ||
              !isObj(l.centroids)
            ) {
              problem(`lessons/${n}`, "lock needs version, lesson, embedder{}, conditions{}, centroids{}");
            } else if (l.lesson !== lid) problem(`lessons/${n}`, `lock.lesson "${l.lesson}" must equal "${lid}"`);
          }
        }
      }
    }
  }

  // worklists consistent with corpus + lessons
  if (worklists) {
    const teach = new Set(worklists.teachable);
    const read = new Set(worklists.readingOnly);
    for (const id of worklists.teachable) if (read.has(id)) problem("worklists", `"${id}" is in both lists`);
    if (teach.size !== worklists.teachable.length) problem("worklists", "teachable contains duplicates");
    if (read.size !== worklists.readingOnly.length) problem("worklists", "readingOnly contains duplicates");
    if (corpus) {
      for (const id of corpusIds)
        if (!teach.has(id) && !read.has(id)) problem("worklists", `corpus id "${id}" is in neither list`);
      for (const id of [...teach, ...read])
        if (!corpusSet.has(id)) problem("worklists", `id "${id}" is not a corpus chapter id`);
    }
    if (isObj(files) && isStr(files.lessons_dir)) {
      const have = new Set(lessonIds);
      for (const id of teach) if (!have.has(id)) problem("worklists", `teachable "${id}" has no lesson file`);
      for (const id of have) {
        if (read.has(id)) problem("worklists", `"${id}" is reading-only but has a lesson file`);
        else if (!teach.has(id) && corpusSet.has(id))
          problem("worklists", `lesson "${id}" exists but is not listed as teachable`);
      }
    } else if (teach.size > 0) {
      problem(
        "manifest.files.lessons_dir",
        "worklists name teachable chapters but the manifest declares no lessons_dir",
      );
    }
  }

  // counts consistent
  if (isObj(manifest.counts)) {
    const c = manifest.counts;
    const chk = (key, actual, label) => {
      if (isNonNegInt(c[key]) && actual !== null && c[key] !== actual)
        problem(`manifest.counts.${key}`, `declares ${c[key]} but the pack has ${actual} ${label}`);
    };
    chk("chapters", corpus ? corpusIds.length : null, "corpus chapters");
    chk("teachable", worklists ? worklists.teachable.length : null, "teachable ids in worklists.json");
    chk("reading_only", worklists ? worklists.readingOnly.length : null, "readingOnly ids in worklists.json");
    chk(
      "lessons",
      isStr(files?.lessons_dir) && existsSync(join(root, files.lessons_dir)) ? lessonIds.length : null,
      "lesson files",
    );
  }

  // portfolio
  if (isObj(files) && isStr(files.portfolio)) {
    const r = readJson(files.portfolio, "portfolio");
    if (r) validatePortfolio(r.value, root, corpusSet, corpus !== null, worklists, problem, warn);
  }

  // concepts.json: optional; read from files.concepts if declared, else the conventional root path.
  {
    const rel = isObj(files) && isStr(files.concepts) ? files.concepts : "concepts.json";
    const declared = isObj(files) && isStr(files.concepts);
    if (declared || existsSync(join(root, rel))) {
      const r = readJson(rel, "concepts");
      if (r) validateConcepts(r.value, corpusSet, corpus !== null, problem, warn);
    }
  }

  // The competency map: what each lesson's completion shows, copied into shared records.
  if (isObj(files) && isStr(files.competencies)) {
    const r = readJson(files.competencies, "competencies");
    if (r) {
      const c = r.value;
      if (!isObj(c) || c.format !== "journeyman-competencies/1" || !isObj(c.chapters)) {
        problem("competencies", 'must be {"format": "journeyman-competencies/1", "chapters": {lesson id: sentence}}');
      } else {
        for (const [id, sentence] of Object.entries(c.chapters)) {
          if (!isStr(sentence) || !sentence.trim())
            problem(`competencies.chapters.${id}`, "must be a non-empty sentence");
          if (corpus && !corpusSet.has(id)) problem(`competencies.chapters.${id}`, "is not a corpus chapter id");
        }
      }
    }
  }

  // archive_manifest.json (the .jmpack per-file digest list). The pack's own manifest.json declares no
  // digests, so this is the only per-file digest declaration, present when a pack is unpacked from an archive.
  const am = join(root, "archive_manifest.json");
  if (existsSync(am)) {
    let parsed = null;
    try {
      parsed = JSON.parse(readFileSync(am, "utf8"));
    } catch (e) {
      problem("archive_manifest.json", `not valid JSON (${e.message})`);
    }
    if (parsed) {
      if (!isObj(parsed) || !isObj(parsed.files)) problem("archive_manifest.json", 'must be {"files": {path: sha256}}');
      else {
        const listed = new Set(Object.keys(parsed.files));
        for (const [p, d] of Object.entries(parsed.files)) {
          if (p.startsWith("toolchain/vendor/")) continue; // relocated to toolchains/<id>/vendor at install
          if (!isStr(d) || !SHA256.test(d.toLowerCase()))
            problem("archive_manifest.json", `"${p}": digest is not 64 hex characters`);
          else if (!safeRelPath(p)) problem("archive_manifest.json", `"${p}" is not a safe path`);
          else if (!existsSync(join(root, p))) problem("archive_manifest.json", `"${p}" is declared but missing`);
          else if (sha256Hex(readFileSync(join(root, p))) !== d.toLowerCase())
            problem("archive_manifest.json", `"${p}": sha256 does not match`);
        }
        for (const p of walk(root)) {
          if (p === "archive_manifest.json" || p === "signature.sig") continue;
          if (!listed.has(p))
            problem(
              "archive_manifest.json",
              `"${p}" is in the pack but not declared (the installer refuses an undeclared file)`,
            );
        }
      }
    }
  }

  return { problems, warnings, privileged: privilegedFields(manifest, root), manifest };
}

// ---------------------------------------------------------------------- toolchain
function placeholdersOk(str, where, warn) {
  for (const mm of str.matchAll(PLACEHOLDER)) {
    if (!KNOWN_PLACEHOLDERS.has(mm[1]))
      warn(
        where,
        `unknown placeholder \${${mm[1]}} (known: \${root}, \${vendor}, \${ws}); it is passed through literally`,
      );
  }
}

function validateToolchain(tc, problem, warn) {
  const W = "manifest.toolchain";
  if (!isObj(tc)) return problem(W, "must be an object");
  if (!isStr(tc.kind) || tc.kind === "")
    return problem(`${W}.kind`, 'required non-empty string ("none" for no compile loop)');
  if (tc.kind === "none") {
    for (const k of Object.keys(tc)) {
      if (k !== "kind" && !isCommentKey(k))
        warn(`${W}.${k}`, 'ignored: kind "none" opts out of the toolchain entirely');
    }
    return;
  }
  for (const f of [
    "id",
    "diagnostics_format",
    "checkpoints",
    "debugger",
    "source_url",
    "min_version",
    "binary",
    "entry_file",
    "entry_event",
    "workspace_layout",
  ]) {
    if (tc[f] !== undefined && tc[f] !== null && !isStr(tc[f])) problem(`${W}.${f}`, "must be a string");
  }
  if (tc.hash !== undefined && tc.hash !== null && !(isStr(tc.hash) && SHA256.test(tc.hash)))
    problem(`${W}.hash`, "must be null or 64 lowercase hex characters");
  if (tc.sha256 !== undefined && tc.sha256 !== null) {
    if (isStr(tc.sha256)) {
      if (!SHA256.test(tc.sha256)) problem(`${W}.sha256`, "digest must be 64 lowercase hex characters");
    } else if (isObj(tc.sha256)) {
      for (const [triple, d] of Object.entries(tc.sha256)) {
        if (!isStr(d)) problem(`${W}.sha256.${triple}`, "must be a string");
        else if (!SHA256.test(d)) warn(`${W}.sha256.${triple}`, "not 64 lowercase hex characters");
      }
    } else problem(`${W}.sha256`, "must be a digest string or a map of target triple to digest");
  }
  if (tc.fulfill !== undefined && tc.fulfill !== null && tc.fulfill !== "bundled" && tc.fulfill !== "host") {
    problem(
      `${W}.fulfill`,
      `must be "bundled" or "host", got ${JSON.stringify(tc.fulfill)} (the shell accepts any string and then behaves as bundled-if-bundle_dir)`,
    );
  }
  if (tc.sandbox !== undefined && tc.sandbox !== null) {
    if (!isObj(tc.sandbox)) problem(`${W}.sandbox`, 'must be an object like {"mode": "confined"}');
    else {
      for (const k of Object.keys(tc.sandbox)) {
        if (k !== "mode") problem(`${W}.sandbox.${k}`, 'unknown field: the shell rejects it (only "mode" is accepted)');
      }
      if (tc.sandbox.mode !== undefined && tc.sandbox.mode !== "confined" && tc.sandbox.mode !== "host") {
        problem(`${W}.sandbox.mode`, `must be "confined" or "host", got ${JSON.stringify(tc.sandbox.mode)}`);
      }
      if (tc.sandbox.mode === "host")
        warn(
          `${W}.sandbox.mode`,
          "host: the pack runs the learner's programs directly on the computer, without the sandbox; the app says so on screen",
        );
    }
  }
  if (tc.bundle_dir !== undefined && tc.bundle_dir !== null && !safeRelPath(tc.bundle_dir)) {
    problem(`${W}.bundle_dir`, "must be a safe relative path (it is joined onto install roots)");
  }
  if (tc.fulfill === "bundled" && !tc.bundle_dir)
    warn(`${W}.bundle_dir`, 'fulfill "bundled" without bundle_dir: the shell defaults to "toolchain"');
  if (tc.commands !== undefined && tc.commands.length > 0 && !isStr(tc.binary))
    warn(`${W}.binary`, 'absent: the shell defaults the binary to "cargo"');
  if (tc.entry_file !== undefined && !safeRelPath(tc.entry_file))
    problem(`${W}.entry_file`, "must be a safe relative path");

  if (tc.workspace_scaffold !== undefined) {
    if (!Array.isArray(tc.workspace_scaffold)) problem(`${W}.workspace_scaffold`, "must be an array");
    else {
      const seen = new Set();
      tc.workspace_scaffold.forEach((f, i) => {
        const w = `${W}.workspace_scaffold[${i}]`;
        if (!isObj(f) || !isStr(f.path) || !isStr(f.content)) return problem(w, "needs string path and string content");
        if (f.overwrite !== undefined && typeof f.overwrite !== "boolean")
          problem(`${w}.overwrite`, "must be a boolean");
        // The shell does NOT validate scaffold paths (workspace/setup.rs:160). The format does.
        if (!safeRelPath(f.path))
          problem(`${w}.path`, `"${f.path}" must be a relative path with no "..", empty or "." segment`);
        if (seen.has(f.path)) problem(`${w}.path`, `duplicate scaffold path "${f.path}"`);
        seen.add(f.path);
        placeholdersOk(f.content, `${w}.content`, warn);
      });
    }
  }

  if (tc.commands !== undefined) {
    if (!Array.isArray(tc.commands)) problem(`${W}.commands`, "must be an array");
    else {
      const names = new Set();
      tc.commands.forEach((c, i) => {
        const w = `${W}.commands[${i}]`;
        if (!isObj(c)) return problem(w, "must be an object");
        if (!isStr(c.name) || !/^[A-Za-z0-9_-]+$/.test(c.name))
          problem(`${w}.name`, "required string of [A-Za-z0-9_-]");
        else if (names.has(c.name)) problem(`${w}.name`, `duplicate command "${c.name}"`);
        else names.add(c.name);
        if (!isStrArr(c.argv)) problem(`${w}.argv`, "required array of strings");
        else c.argv.forEach((a) => placeholdersOk(a, `${w}.argv`, warn));
        if (c.program !== undefined && !isStr(c.program)) problem(`${w}.program`, "must be a string");
        if (c.passthrough_args !== undefined && typeof c.passthrough_args !== "boolean")
          problem(`${w}.passthrough_args`, "must be a boolean");
        if (!isObj(c.events)) problem(`${w}.events`, "required object (may be empty)");
        else {
          for (const [k, v] of Object.entries(c.events)) {
            if (!["rerun", "passed", "failed", "ok", "incomplete"].includes(k))
              warn(`${w}.events.${k}`, "unknown outcome key; the shell ignores it");
            if (!isStr(v) || v === "") problem(`${w}.events.${k}`, "must be a non-empty event name");
          }
        }
        if (c.flags !== undefined) {
          if (!isObj(c.flags)) problem(`${w}.flags`, "must be an object");
          else {
            for (const [fl, kind] of Object.entries(c.flags)) {
              if (!fl.startsWith("-")) problem(`${w}.flags.${fl}`, 'flag spelling must start with "-"');
              if (kind !== "switch" && kind !== "value") problem(`${w}.flags.${fl}`, 'must be "switch" or "value"');
            }
          }
        }
        const checkLimits = (l, lw) => {
          if (l === undefined) return;
          if (!isObj(l)) return problem(lw, "must be an object");
          for (const [k, v] of Object.entries(l)) {
            if (!["wall_secs", "cpu_secs", "address_space_mb", "file_mb", "disk_mb", "output_kb"].includes(k))
              warn(`${lw}.${k}`, "unknown limit; the shell ignores it");
            else if (!isPosInt(v))
              problem(`${lw}.${k}`, "must be a positive integer (the shell clamps it to its ceiling)");
          }
        };
        checkLimits(c.limits, `${w}.limits`);
        if (c.prepare !== undefined) {
          if (!isObj(c.prepare) || !isStrArr(c.prepare.argv)) problem(`${w}.prepare`, "needs argv: string[]");
          else {
            checkLimits(c.prepare.limits, `${w}.prepare.limits`);
            if (c.prepare.skip_with_flags !== undefined && !isStrArr(c.prepare.skip_with_flags))
              problem(`${w}.prepare.skip_with_flags`, "must be an array of strings");
            if (isObj(c.flags) && isStrArr(c.prepare.skip_with_flags)) {
              for (const f of c.prepare.skip_with_flags)
                if (!(f in c.flags))
                  warn(
                    `${w}.prepare.skip_with_flags`,
                    `"${f}" is not a declared flag of this command, so it can never match`,
                  );
            }
          }
        }
        if (c.loopback !== undefined && typeof c.loopback !== "boolean")
          problem(`${w}.loopback`, "must be true or false");
        if (c.priority !== undefined && !["background", "normal"].includes(c.priority))
          problem(`${w}.priority`, 'must be "background" or "normal"');
        if (
          c.env !== undefined &&
          (typeof c.env !== "object" || c.env === null || Object.values(c.env).some((v) => typeof v !== "string"))
        )
          problem(`${w}.env`, "must map variable names to strings");
        for (const f of ["match_args", "aliases", "bare_argv"]) {
          if (c[f] !== undefined && !isStrArr(c[f])) problem(`${w}.${f}`, "must be an array of strings");
        }
        if ((c.match_args !== undefined || c.aliases !== undefined) && !isStr(c.program))
          warn(w, "match_args and aliases apply only to a command with its own program");
        if (c.results_stream !== undefined && !["stdout", "both"].includes(c.results_stream))
          problem(`${w}.results_stream`, 'must be "stdout" or "both"');
        for (const f of ["success_pattern", "stdout_artifacts", "failed_artifacts"]) {
          if (c[f] === undefined) continue;
          if (!isStr(c[f])) problem(`${w}.${f}`, "must be a regular-expression string");
          else {
            try {
              new RegExp(c[f], f === "success_pattern" ? "" : "gm");
            } catch (e) {
              problem(`${w}.${f}`, `not a valid JavaScript regular expression (${e.message})`);
            }
            if (f !== "success_pattern" && !/\((?!\?)/.test(c[f]))
              problem(`${w}.${f}`, "must contain one capture group (it names the result)");
          }
        }
      });
    }
  }

  if (tc.run !== undefined && tc.run !== null) {
    const r = tc.run;
    const rw = `${W}.run`;
    if (!isObj(r)) problem(rw, "must be an object");
    else {
      if (r.env !== undefined) {
        if (!isObj(r.env) || !Object.values(r.env).every(isStr))
          problem(`${rw}.env`, "must be an object of string to string");
        else for (const [k, v] of Object.entries(r.env)) placeholdersOk(v, `${rw}.env.${k}`, warn);
      }
      if (r.learner_env !== undefined) {
        if (!isObj(r.learner_env) || !Object.values(r.learner_env).every(isStrArr))
          problem(`${rw}.learner_env`, "must be an object of string to string[]");
      }
      if (r.ro_binds !== undefined) {
        if (!isStrArr(r.ro_binds)) problem(`${rw}.ro_binds`, "must be an array of strings");
        else {
          for (const b of r.ro_binds) {
            placeholdersOk(b, `${rw}.ro_binds`, warn);
            if (!b.includes("${root}") && !b.includes("${vendor}")) {
              warn(
                `${rw}.ro_binds`,
                `"${b}" contains neither \${root} nor \${vendor}; the runner never mounts it (ro_bind_allowed), so it has no effect`,
              );
            } else if (!roBindAllowed(b)) {
              problem(
                `${rw}.ro_binds`,
                `"${b}" must be \${root} or \${vendor}, optionally followed by a relative path with no "..", "." or empty segment; the runner refuses it`,
              );
            }
          }
        }
      }
      // Accepted for compatibility and ignored by the shell: runs are always offline.
      if (r.offline !== undefined && typeof r.offline !== "boolean") problem(`${rw}.offline`, "must be a boolean");
      else if (r.offline === false)
        warn(
          `${rw}.offline`,
          "false asks for network, which the sandbox never grants; the shell ignores this field and every run is offline",
        );
    }
  }

  if (tc.events !== undefined && !isStrArr(tc.events)) problem(`${W}.events`, "must be an array of strings");
  for (const k of Object.keys(tc)) {
    if (
      ![
        "kind",
        "id",
        "diagnostics_format",
        "checkpoints",
        "debugger",
        "hash",
        "source_url",
        "min_version",
        "sha256",
        "fulfill",
        "bundle_dir",
        "binary",
        "entry_file",
        "entry_event",
        "workspace_scaffold",
        "workspace_layout",
        "commands",
        "run",
        "events",
        "sandbox",
      ].includes(k) &&
      !isCommentKey(k)
    ) {
      warn(`${W}.${k}`, "unknown key; the shell ignores it");
    }
  }
}

// ---------------------------------------------------------------------- portfolio
function validatePortfolio(ix, root, corpusSet, haveCorpus, worklists, problem, warn) {
  if (!isObj(ix)) return problem("portfolio", "must be an object");
  if (ix.format !== "journeyman-portfolio/1")
    problem("portfolio.format", `must be "journeyman-portfolio/1" (the shell refuses the whole index otherwise)`);
  const lessons = ix.lessons ?? {};
  const checkpoints = ix.checkpoints ?? {};
  if (!isObj(lessons) || !isObj(checkpoints)) return problem("portfolio", "lessons and checkpoints must be objects");

  const entry = (e, where, modes) => {
    if (!isObj(e)) return problem(where, "entry must be an object");
    if (!isStr(e.path) || e.path === "") problem(`${where}.path`, "required non-empty string");
    else if (!validWorkspacePath(e.path))
      problem(
        `${where}.path`,
        `"${e.path}" is not a valid workspace path (relative, [A-Za-z0-9._-] segments, no "..", first segment not dot-prefixed, 200 chars max)`,
      );
    if (!isStr(e.mode) || !modes.includes(e.mode)) problem(`${where}.mode`, `must be one of ${modes.join(", ")} here`);
    if (!isStr(e.sha256) || !SHA256.test(e.sha256)) problem(`${where}.sha256`, "must be 64 lowercase hex characters");
    if (!isStr(e.source) || e.source === "") return problem(`${where}.source`, "required non-empty string");
    if (!safeRelPath(e.source)) return problem(`${where}.source`, `"${e.source}" is not a safe pack-relative path`);
    const full = join(root, e.source);
    if (!existsSync(full) || !statSync(full).isFile())
      return problem(`${where}.source`, `file "${e.source}" does not exist`);
    if (isStr(e.sha256) && SHA256.test(e.sha256)) {
      // The shell hashes the UTF-8 text it fetched; for valid UTF-8 that equals the file bytes' digest.
      const actual = sha256Hex(readFileSync(full));
      if (actual !== e.sha256)
        problem(
          `${where}.sha256`,
          `declared ${e.sha256.slice(0, 12)}... but "${e.source}" hashes to ${actual.slice(0, 12)}...`,
        );
    }
  };

  for (const [lid, entries] of Object.entries(lessons)) {
    if (haveCorpus && !corpusSet.has(lid)) problem(`portfolio.lessons.${lid}`, "not a corpus chapter id");
    if (worklists && !worklists.teachable.includes(lid) && corpusSet.has(lid))
      warn(`portfolio.lessons.${lid}`, "lesson is not listed as teachable");
    if (!Array.isArray(entries)) {
      problem(`portfolio.lessons.${lid}`, "must be an array");
      continue;
    }
    const paths = new Set();
    entries.forEach((e, i) => {
      entry(e, `portfolio.lessons.${lid}[${i}]`, ["gate", "starter"]);
      if (isObj(e) && isStr(e.path)) {
        if (paths.has(e.path)) problem(`portfolio.lessons.${lid}[${i}]`, `duplicate path "${e.path}"`);
        paths.add(e.path);
      }
    });
  }
  for (const [cid, cp] of Object.entries(checkpoints)) {
    if (!isObj(cp) || !isStr(cp.title) || !Array.isArray(cp.files)) {
      problem(`portfolio.checkpoints.${cid}`, "needs string title and files[]");
      continue;
    }
    cp.files.forEach((e, i) => entry(e, `portfolio.checkpoints.${cid}.files[${i}]`, ["reference"]));
  }
}

// ---------------------------------------------------------------------- concepts
function validateConcepts(c, corpusSet, haveCorpus, problem, warn) {
  if (!isObj(c) || !Array.isArray(c.concepts)) return problem("concepts", 'must be an object with a "concepts" array');
  const ids = new Set();
  c.concepts.forEach((k, i) => {
    const w = `concepts[${i}]`;
    if (!isObj(k)) return problem(w, "must be an object");
    if (!isStr(k.id) || k.id === "") problem(`${w}.id`, "required non-empty string");
    else if (ids.has(k.id)) problem(`${w}.id`, `duplicate concept id "${k.id}"`);
    else ids.add(k.id);
    if (!isStr(k.name) || k.name === "") problem(`${w}.name`, "required non-empty string");
    if (!isStr(k.section) || k.section === "")
      problem(`${w}.section`, "required: the chapter id that teaches the concept");
    else if (haveCorpus && !corpusSet.has(k.section))
      problem(`${w}.section`, `"${k.section}" is not a corpus chapter id`);
    if (k.previewed !== undefined) {
      if (!isStrArr(k.previewed)) problem(`${w}.previewed`, "must be an array of chapter ids");
      else if (haveCorpus)
        for (const p of k.previewed)
          if (!corpusSet.has(p)) problem(`${w}.previewed`, `"${p}" is not a corpus chapter id`);
    }
    // kind, requires and used_in feed the Concept Map (app/src/features/lesson/conceptMap.ts). A skill or a tool is
    // taught but cannot be seen in code, so only a language or library concept (or one with no kind) needs a pattern.
    const KINDS = ["language", "library", "skill", "tool"];
    if (k.kind !== undefined && !KINDS.includes(k.kind)) problem(`${w}.kind`, `must be one of ${KINDS.join(", ")}`);
    if (k.requires !== undefined && !isStrArr(k.requires)) problem(`${w}.requires`, "must be an array of concept ids");
    if (k.used_in !== undefined) {
      if (!isStrArr(k.used_in)) problem(`${w}.used_in`, "must be an array of chapter ids");
      else if (haveCorpus)
        for (const u of k.used_in) if (!corpusSet.has(u)) problem(`${w}.used_in`, `"${u}" is not a corpus chapter id`);
    }
    const needsPattern = k.kind !== "skill" && k.kind !== "tool";
    if (!needsPattern && k.pattern === undefined) {
      // A skill or tool: nothing to detect.
    } else if (!isStr(k.pattern) || k.pattern === "")
      problem(`${w}.pattern`, "required: a regular expression that detects the concept in code");
    else {
      try {
        new RegExp(k.pattern, "m");
      } catch (e) {
        // The pattern is consumed by the pack repo's Python tool; JS and Python regex differ, so only warn.
        warn(
          `${w}.pattern`,
          `does not compile as a JavaScript regular expression (${e.message}); it may still be valid for the Python checker`,
        );
      }
    }
  });
  // Every prerequisite names a concept in this ledger.
  c.concepts.forEach((k, i) => {
    if (isObj(k) && isStrArr(k.requires))
      for (const r of k.requires)
        if (!ids.has(r)) problem(`concepts[${i}].requires`, `"${r}" is not a concept id in this ledger`);
  });
}

// ---------------------------------------------------------------------- privileged fields
/**
 * The privileged fields a manifest uses (spec section 6). Each item:
 * `{ field, value, category, why }`. Pure over the manifest, plus the pack root for portfolio gating.
 */
export function privilegedFields(manifest, _root) {
  const out = [];
  const add = (field, value, tier, category, why) => out.push({ field, value, tier, category, why });
  const tc = manifest?.toolchain;
  if (isObj(tc) && tc.kind && tc.kind !== "none") {
    if (tc.fulfill === "host")
      add(
        "toolchain.fulfill",
        "host",
        "high",
        "execution",
        "runs a binary found on the host's PATH, outside the pack's content-addressed bytes",
      );
    if (tc.sandbox?.mode === "host")
      add(
        "toolchain.sandbox.mode",
        "host",
        "high",
        "execution",
        "runs every command WITHOUT the sandbox (no Landlock, seccomp, supervisor or bubblewrap); only the wall clock, cpu and file limits, the memory scope and Stop remain",
      );
    if (isStr(tc.binary))
      add("toolchain.binary", tc.binary, "high", "execution", "names the program the sandbox runs for every command");
    if (isStr(tc.bundle_dir))
      add(
        "toolchain.bundle_dir",
        tc.bundle_dir,
        "high",
        "filesystem",
        "selects the directory treated as the toolchain root, which is mounted read-only into the sandbox",
      );
    if (isStr(tc.hash))
      add(
        "toolchain.hash",
        tc.hash,
        "high",
        "filesystem",
        "selects a content-addressed root under the resource dir that is mounted read-only into the sandbox",
      );
    const cmds = (Array.isArray(tc.commands) ? tc.commands : []).filter(isObj);
    for (const [i, c] of cmds.entries()) {
      if (isStr(c.program))
        add(
          `toolchain.commands[${i}].program`,
          c.program,
          "high",
          "execution",
          `runs "${c.program}" instead of toolchain.binary for command "${c.name}"`,
        );
    }
    if (cmds.length) {
      const pass = cmds.filter((c) => c.passthrough_args === true).length;
      add(
        "toolchain.commands[].argv",
        `${cmds.length} command(s), ${pass} with passthrough_args`,
        "standard",
        "execution",
        "fixes the arguments the program receives; passthrough_args appends learner-typed arguments (charset-checked, undeclared options refused)",
      );
      const lim = cmds.filter((c) => isObj(c.limits) || isObj(c.prepare?.limits)).length;
      if (lim)
        add(
          "toolchain.commands[].limits",
          `${lim} command(s)`,
          "standard",
          "resources",
          "requests more time, CPU, memory or file size than the default, clamped to the shell's ceilings",
        );
    }
    for (const [i, f] of (Array.isArray(tc.workspace_scaffold) ? tc.workspace_scaffold : []).entries()) {
      if (!isObj(f)) continue;
      if (f.overwrite === true)
        add(
          `toolchain.workspace_scaffold[${i}]`,
          f.path,
          "high",
          "workspace",
          "overwrite: true writes this file on EVERY scaffold, replacing the learner's copy; the path is not validated by the shell",
        );
      else
        add(
          `toolchain.workspace_scaffold[${i}]`,
          f.path,
          "standard",
          "workspace",
          "written once into the workspace; the path is not validated by the shell",
        );
    }
    if (isStr(tc.workspace_layout))
      add(
        "toolchain.workspace_layout",
        tc.workspace_layout,
        "standard",
        "workspace",
        "a change moves the learner's existing top-level files into archive/ before scaffolding",
      );
    const run = tc.run;
    if (isObj(run)) {
      for (const [k, v] of Object.entries(isObj(run.env) ? run.env : {}))
        add(
          `toolchain.run.env.${k}`,
          v,
          "high",
          "execution",
          "sets an environment variable in the sandboxed process (it can change which compiler, library or interpreter path the process uses); PATH, TMPDIR and PWD are set after it and cannot be overridden",
        );
      for (const [i, b] of (Array.isArray(run.ro_binds) ? run.ro_binds : []).entries())
        add(
          `toolchain.run.ro_binds[${i}]`,
          b,
          "high",
          "filesystem",
          "exposes a path read-only inside the sandbox (only ${root} or ${vendor} and paths beneath them take effect)",
        );
      for (const [k, v] of Object.entries(isObj(run.learner_env) ? run.learner_env : {}))
        add(
          `toolchain.run.learner_env.${k}`,
          JSON.stringify(v),
          "standard",
          "execution",
          "lets the learner set this environment variable to the listed values",
        );
    }
  }
  if (isObj(manifest?.tutor) && isStr(manifest.tutor.systemRules)) {
    add(
      "tutor.systemRules",
      `${manifest.tutor.systemRules.length} chars`,
      "standard",
      "mentor",
      "text placed in the mentor model's system prompt (the harm guard still runs regardless)",
    );
  }
  return out;
}

// ---------------------------------------------------------------------- CLI
function main(argv) {
  const args = argv.filter((a) => !a.startsWith("--"));
  const showPriv = argv.includes("--privileged");
  const asJson = argv.includes("--json");
  if (args.length !== 1) {
    console.error("usage: validate_pack.mjs <pack-dir> [--privileged] [--json]");
    return 2;
  }
  const r = validatePack(args[0]);
  if (asJson) {
    console.log(
      JSON.stringify(
        { problems: r.problems, warnings: r.warnings, privileged: showPriv ? r.privileged : undefined },
        null,
        2,
      ),
    );
  } else {
    for (const p of r.problems) console.error(`error: ${p}`);
    for (const w of r.warnings) console.error(`warning: ${w}`);
    if (showPriv) {
      console.log(`privileged fields used (${r.privileged.length}):`);
      for (const tier of ["high", "standard"]) {
        for (const p of r.privileged.filter((x) => x.tier === tier))
          console.log(`  [${tier}/${p.category}] ${p.field} = ${String(p.value).slice(0, 100)}\n      ${p.why}`);
      }
    }
    console.log(
      r.problems.length === 0
        ? `${args[0]}: OK${r.warnings.length ? ` (${r.warnings.length} warning(s))` : ""}`
        : `${args[0]}: ${r.problems.length} problem(s)${r.warnings.length ? `, ${r.warnings.length} warning(s)` : ""}`,
    );
  }
  return r.problems.length === 0 ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
