import { describe, it, expect, afterAll } from "vitest";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";

// @ts-expect-error -- plain .mjs helper, typed only where consumed
import { validatePack, privilegedFields, safeRelPath, validWorkspacePath } from "./validate_pack.mjs";

// The standalone pack validator (scripts/validate_pack.mjs). Each test
// builds a tiny pack in a temp dir, so the suite needs no placed pack and runs on a bare shell.

const roots: string[] = [];
afterAll(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

const sha = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
const LESSON = (id: string) => `---\nname: ${id}\nstart: a\n---\n\n## a\nHello.\n`;

type Files = Record<string, string | object>;

/** Write a pack; `mutate` edits the file map before writing. Returns the directory. */
function makePack(mutate?: (f: Files) => void, dirName = "mini"): string {
  const base = mkdtempSync(join(tmpdir(), "jm-pack-"));
  roots.push(base);
  const dir = join(base, dirName);
  const corpus = [
    { id: "ch01", title: "One", content: "first", raw_markdown: "first" },
    { id: "ch02", title: "Two", content: "second", raw_markdown: "second" },
  ];
  const starter = "fn main() {}\n";
  const f: Files = {
    "manifest.json": {
      format: "journeyman-pack/1",
      id: "mini",
      name: "Mini",
      version: "0.1.0",
      files: {
        corpus: "corpus.json",
        content_bank: "content_bank.json",
        worklists: "worklists.json",
        lessons_dir: "lessons/",
        portfolio: "portfolio/index.json",
      },
      counts: { chapters: 2, teachable: 1, reading_only: 1, lessons: 1 },
    },
    "corpus.json": JSON.stringify(corpus),
    "content_bank.json": { ch01: { title: "One", quizzes: [{ question: "q", correct: "a", distractors: ["b"] }] } },
    "worklists.json": { teachable: ["ch01"], readingOnly: ["ch02"] },
    "lessons/ch01.md": LESSON("ch01"),
    "portfolio/files/main.rs": starter,
    "portfolio/index.json": {
      format: "journeyman-portfolio/1",
      lessons: {
        ch01: [{ path: "src/main.rs", source: "portfolio/files/main.rs", sha256: sha(starter), mode: "starter" }],
      },
      checkpoints: {},
    },
    "concepts.json": { concepts: [{ id: "fn-main", name: "fn main", section: "ch01", pattern: "fn main" }] },
  };
  mutate?.(f);
  for (const [rel, v] of Object.entries(f)) {
    const full = join(dir, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, typeof v === "string" ? v : JSON.stringify(v, null, 2));
  }
  return dir;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const manifestOf = (f: Files) => f["manifest.json"] as Any;
const problemsOf = (dir: string) => validatePack(dir).problems as string[];
const has = (problems: string[], needle: string) => problems.some((p) => p.includes(needle));

describe("validate_pack: a valid pack", () => {
  it("passes a minimal pack with no problems", () => {
    expect(problemsOf(makePack())).toEqual([]);
  });

  it("passes a pack with a declared toolchain", () => {
    const dir = makePack((f) => {
      manifestOf(f).toolchain = {
        kind: "python",
        fulfill: "host",
        binary: "python3",
        entry_file: "main.py",
        entry_event: "python_file_opened",
        workspace_scaffold: [{ path: "main.py", content: "print(1)\n" }],
        commands: [
          {
            name: "run",
            argv: ["main.py"],
            passthrough_args: true,
            events: { passed: "python_run_passed", failed: "python_run_failed" },
          },
        ],
        run: { env: { PYTHONUTF8: "1" }, ro_binds: [], offline: true },
        events: ["python_version_checked"],
      };
    });
    expect(problemsOf(dir)).toEqual([]);
  });
});

describe("validate_pack: manifest", () => {
  it("rejects a missing manifest", () => {
    const dir = makePack();
    rmSync(join(dir, "manifest.json"));
    expect(has(problemsOf(dir), "manifest.json")).toBe(true);
  });

  it("rejects a manifest that is not JSON", () => {
    expect(
      has(
        problemsOf(
          makePack((f) => {
            f["manifest.json"] = "{nope";
          }),
        ),
        "not valid JSON",
      ),
    ).toBe(true);
  });

  it("rejects a wrong format string", () => {
    const p = problemsOf(
      makePack((f) => {
        manifestOf(f).format = "journeyman-pack/2";
      }),
    );
    expect(has(p, "manifest.format")).toBe(true);
  });

  it("rejects missing or mistyped id, name and version", () => {
    const p = problemsOf(
      makePack((f) => {
        const m = manifestOf(f);
        delete m.id;
        m.name = 3;
        delete m.version;
      }),
    );
    expect(has(p, "manifest.id")).toBe(true);
    expect(has(p, "manifest.name")).toBe(true);
    expect(has(p, "manifest.version")).toBe(true);
  });

  it("rejects an unsafe pack id", () => {
    expect(
      has(
        problemsOf(
          makePack((f) => {
            manifestOf(f).id = "../evil";
          }),
        ),
        "not a valid pack id",
      ),
    ).toBe(true);
  });

  it("rejects a missing files.corpus and a path that escapes the pack", () => {
    const p = problemsOf(
      makePack((f) => {
        manifestOf(f).files.corpus = "../corpus.json";
      }),
    );
    expect(has(p, "safe pack-relative path")).toBe(true);
    const q = problemsOf(
      makePack((f) => {
        delete manifestOf(f).files.corpus;
      }),
    );
    expect(has(q, "manifest.files.corpus")).toBe(true);
  });

  it("rejects a mistyped embedder and counts", () => {
    const p = problemsOf(
      makePack((f) => {
        const m = manifestOf(f);
        m.embedder = { id: 7 };
        m.counts.chapters = -1;
      }),
    );
    expect(has(p, "manifest.embedder.id")).toBe(true);
    expect(has(p, "manifest.counts.chapters")).toBe(true);
  });

  it("accepts a min_pack_version that is a version and rejects one that is not", () => {
    expect(
      problemsOf(
        makePack((f) => {
          manifestOf(f).min_pack_version = "1.1.0";
        }),
      ),
    ).toEqual([]);
    expect(
      has(
        problemsOf(
          makePack((f) => {
            manifestOf(f).min_pack_version = "soon";
          }),
        ),
        "manifest.min_pack_version",
      ),
    ).toBe(true);
  });

  it("warns, without failing, on an unknown top-level key", () => {
    const r = validatePack(
      makePack((f) => {
        manifestOf(f).surprise = 1;
      }),
    );
    expect(r.problems).toEqual([]);
    expect((r.warnings as string[]).some((w) => w.includes("surprise"))).toBe(true);
  });

  it("knows every command limit the shell reads, disk_mb included, and warns on another", () => {
    const withLimits = (limits: Record<string, number>) =>
      makePack((f) => {
        manifestOf(f).toolchain = { kind: "rust", commands: [{ name: "build", argv: ["build"], events: {}, limits }] };
      });
    const known = validatePack(
      withLimits({
        wall_secs: 300,
        cpu_secs: 120,
        address_space_mb: 3072,
        file_mb: 512,
        disk_mb: 4096,
        output_kb: 256,
      }),
    );
    expect(known.problems).toEqual([]);
    expect((known.warnings as string[]).some((w) => w.includes("unknown limit"))).toBe(false);
    const odd = validatePack(withLimits({ gpu_mb: 1 }));
    expect((odd.warnings as string[]).some((w) => w.includes("gpu_mb"))).toBe(true);
  });

  it("knows generated_from as recipegen writes it, and warns on another shape", () => {
    const g = {
      recipe: "recipe/python.recipe.toml",
      recipe_sha256: "ab".repeat(32),
      generator: "recipegen",
      generator_commit: "23e9a96",
    };
    const ok = validatePack(
      makePack((f) => {
        manifestOf(f).generated_from = g;
      }),
    );
    expect(ok.problems).toEqual([]);
    expect((ok.warnings as string[]).some((w) => w.includes("generated_from"))).toBe(false);
    const odd = validatePack(
      makePack((f) => {
        manifestOf(f).generated_from = "recipe";
      }),
    );
    expect(odd.problems).toEqual([]);
    expect((odd.warnings as string[]).some((w) => w.includes("generated_from"))).toBe(true);
  });
});

describe("validate_pack: toolchain", () => {
  const withTc = (tc: unknown) =>
    makePack((f) => {
      manifestOf(f).toolchain = tc;
    });

  it("requires a kind", () => {
    expect(has(problemsOf(withTc({ binary: "x" })), "toolchain.kind")).toBe(true);
  });

  it("rejects an unknown fulfill value", () => {
    expect(has(problemsOf(withTc({ kind: "python", fulfill: "magic" })), "toolchain.fulfill")).toBe(true);
  });

  it("accepts sandbox mode confined or host, and nothing else", () => {
    expect(problemsOf(withTc({ kind: "python", sandbox: { mode: "confined" } }))).toEqual([]);
    expect(problemsOf(withTc({ kind: "python", sandbox: { mode: "host" } }))).toEqual([]);
    expect(
      has(problemsOf(withTc({ kind: "python", sandbox: { mode: "unrestricted" } })), "toolchain.sandbox.mode"),
    ).toBe(true);
    expect(has(problemsOf(withTc({ kind: "python", sandbox: { mode: true } })), "toolchain.sandbox.mode")).toBe(true);
    expect(
      has(problemsOf(withTc({ kind: "python", sandbox: { mode: "host", gpu: true } })), "toolchain.sandbox.gpu"),
    ).toBe(true);
    expect(has(problemsOf(withTc({ kind: "python", sandbox: "host" })), "toolchain.sandbox")).toBe(true);
  });

  it("knows the sandbox key, so a declared sandbox is not reported as unknown", () => {
    const r = validatePack(withTc({ kind: "python", sandbox: { mode: "confined" } }));
    expect((r.warnings as string[]).some((w) => w.includes("toolchain.sandbox: unknown key"))).toBe(false);
  });

  it("discloses host mode among the pack's privileged fields", () => {
    const fields = privilegedFields({ toolchain: { kind: "python", sandbox: { mode: "host" } } }) as {
      field: string;
    }[];
    expect(fields.some((x) => x.field === "toolchain.sandbox.mode")).toBe(true);
    const none = privilegedFields({ toolchain: { kind: "python", sandbox: { mode: "confined" } } }) as {
      field: string;
    }[];
    expect(none.some((x) => x.field === "toolchain.sandbox.mode")).toBe(false);
  });

  it("rejects scaffold paths that escape the workspace, and duplicates", () => {
    const p = problemsOf(
      withTc({
        kind: "python",
        workspace_scaffold: [
          { path: "../x", content: "" },
          { path: "a", content: "" },
          { path: "a", content: "" },
        ],
      }),
    );
    expect(has(p, "workspace_scaffold[0].path")).toBe(true);
    expect(has(p, "duplicate scaffold path")).toBe(true);
  });

  it("rejects malformed commands: missing events, bad flag kind, bad regex, duplicate name", () => {
    const p = problemsOf(
      withTc({
        kind: "python",
        commands: [
          { name: "run", argv: ["x"] },
          { name: "run", argv: ["x"], events: {}, flags: { "-p": "maybe", bad: "switch" }, success_pattern: "(" },
        ],
      }),
    );
    expect(has(p, "commands[0].events")).toBe(true);
    expect(has(p, "duplicate command")).toBe(true);
    expect(has(p, 'must be "switch" or "value"')).toBe(true);
    expect(has(p, "success_pattern")).toBe(true);
  });

  it("requires stdout_artifacts to carry a capture group", () => {
    const p = problemsOf(
      withTc({ kind: "python", commands: [{ name: "t", argv: [], events: {}, stdout_artifacts: "^ok$" }] }),
    );
    expect(has(p, "capture group")).toBe(true);
  });

  it("rejects mistyped run fields and a non-hex hash", () => {
    const p = problemsOf(
      withTc({
        kind: "python",
        hash: "abc",
        run: { env: { A: 1 }, ro_binds: "x", learner_env: { A: "1" }, offline: "yes" },
      }),
    );
    for (const needle of ["toolchain.hash", "run.env", "run.ro_binds", "run.learner_env", "run.offline"])
      expect(has(p, needle)).toBe(true);
  });

  it("warns that a ro_bind with no placeholder is ignored", () => {
    const r = validatePack(withTc({ kind: "python", run: { ro_binds: ["/etc"] } }));
    expect((r.warnings as string[]).some((w) => w.includes("no effect"))).toBe(true);
  });

  it("rejects a ro_bind that climbs out of the toolchain root", () => {
    for (const b of ["${root}/../..", "${vendor}/a/../../b", "x${root}"]) {
      const r = validatePack(withTc({ kind: "python", run: { ro_binds: [b] } }));
      expect(has(r.problems as string[], "run.ro_binds"), b).toBe(true);
    }
    expect(problemsOf(withTc({ kind: "python", run: { ro_binds: ["${root}/site-packages", "${vendor}"] } }))).toEqual(
      [],
    );
  });

  it("accepts kind none with nothing else", () => {
    expect(problemsOf(withTc({ kind: "none" }))).toEqual([]);
  });
});

describe("validate_pack: files exist, parse and agree", () => {
  it("catches a missing corpus file", () => {
    const dir = makePack();
    rmSync(join(dir, "corpus.json"));
    expect(has(problemsOf(dir), "does not exist")).toBe(true);
  });

  it("catches a corpus that does not parse or is empty", () => {
    expect(
      has(
        problemsOf(
          makePack((f) => {
            f["corpus.json"] = "[oops";
          }),
        ),
        "not valid JSON",
      ),
    ).toBe(true);
    expect(
      has(
        problemsOf(
          makePack((f) => {
            f["corpus.json"] = "[]";
          }),
        ),
        "non-empty array",
      ),
    ).toBe(true);
  });

  it("catches duplicate chapter ids and an id with a colon", () => {
    const p = problemsOf(
      makePack((f) => {
        f["corpus.json"] = JSON.stringify([
          { id: "a:b", title: "t", content: "c" },
          { id: "x", title: "t", content: "c" },
          { id: "x", title: "t", content: "c" },
        ]);
      }),
    );
    expect(has(p, "must be [A-Za-z0-9._-]+")).toBe(true);
    expect(has(p, "duplicate chapter id")).toBe(true);
  });

  it("catches a content_bank key that is not a chapter", () => {
    expect(
      has(
        problemsOf(
          makePack((f) => {
            f["content_bank.json"] = { nope: {} };
          }),
        ),
        "not a corpus chapter id",
      ),
    ).toBe(true);
  });

  it("catches a malformed quiz", () => {
    const p = problemsOf(
      makePack((f) => {
        f["content_bank.json"] = { ch01: { quizzes: [{ question: "q" }] } };
      }),
    );
    expect(has(p, "quizzes[0]")).toBe(true);
  });

  it("accepts a quiz's explanation and its distractor lines, and catches them malformed", () => {
    const quiz = (extra: object) => (f: Files) => {
      f["content_bank.json"] = {
        ch01: { quizzes: [{ question: "q", correct: "a", distractors: ["b", "c"], ...extra }] },
      };
    };
    expect(
      has(
        problemsOf(makePack(quiz({ explain: "Because a.", distractor_why: ["b is the old name.", "c is a type."] }))),
        "quizzes[0]",
      ),
    ).toBe(false);
    expect(has(problemsOf(makePack(quiz({ explain: "" }))), "quizzes[0].explain")).toBe(true);
    expect(has(problemsOf(makePack(quiz({ explain: 3 }))), "quizzes[0].explain")).toBe(true);
    expect(has(problemsOf(makePack(quiz({ distractor_why: ["only one"] }))), "one line per distractor")).toBe(true);
    expect(has(problemsOf(makePack(quiz({ distractor_why: "b is wrong" }))), "quizzes[0].distractor_why")).toBe(true);
  });

  it("catches a malformed errors.json entry and a dangling chapterId", () => {
    const p = problemsOf(
      makePack((f) => {
        manifestOf(f).files.errors = "errors.json";
        f["errors.json"] = { E1: { title: "t" }, E2: { title: "t", plain: "p", fix: "f", chapterId: "ghost" } };
      }),
    );
    expect(has(p, "errors.E1")).toBe(true);
    expect(has(p, "errors.E2")).toBe(true);
  });

  it("checks the retrieval index against the corpus", () => {
    const good = (corpusText: string) => ({
      version: 2,
      embedder_id: "e|candle|f32",
      query_instruction: "q",
      corpus_sha256: sha(corpusText),
      chunk_chars: 10,
      overlap_chars: 0,
      breadcrumb: true,
      dim: 2,
      chapters: ["ch01", "ch02"],
      chunks: [{ c: 0, s: 0, e: 1 }],
      vectors: Buffer.alloc(8).toString("base64"),
    });
    const withIndex = (edit: (ix: Any) => Any) =>
      makePack((f) => {
        manifestOf(f).files.index = "index.json";
        f["index.json"] = edit(good(f["corpus.json"] as string));
      });
    expect(problemsOf(withIndex((ix) => ix))).toEqual([]);
    expect(has(problemsOf(withIndex((ix) => ({ ...ix, corpus_sha256: sha("other") }))), "index.corpus_sha256")).toBe(
      true,
    );
    expect(has(problemsOf(withIndex((ix) => ({ ...ix, vectors: "AAAA" }))), "index.vectors")).toBe(true);
    expect(has(problemsOf(withIndex((ix) => ({ ...ix, chapters: ["ch02", "ch01"] }))), "index.chapters")).toBe(true);
  });

  it("catches a declared notice that is missing", () => {
    expect(
      has(
        problemsOf(
          makePack((f) => {
            manifestOf(f).files.notice = "NOTICE.md";
          }),
        ),
        "manifest.files.notice",
      ),
    ).toBe(true);
  });
});

describe("validate_pack: lessons and worklists", () => {
  it("catches a teachable chapter with no lesson", () => {
    const dir = makePack();
    rmSync(join(dir, "lessons/ch01.md"));
    expect(has(problemsOf(dir), "has no lesson file")).toBe(true);
  });

  it("catches a lesson for a reading-only chapter", () => {
    expect(
      has(
        problemsOf(
          makePack((f) => {
            f["lessons/ch02.md"] = LESSON("ch02");
          }),
        ),
        "reading-only but has a lesson",
      ),
    ).toBe(true);
  });

  it("catches a corpus chapter in neither list, in both, or an unknown id", () => {
    const p = problemsOf(
      makePack((f) => {
        f["worklists.json"] = { teachable: ["ch01", "ghost"], readingOnly: ["ch01"] };
      }),
    );
    expect(has(p, "in both lists")).toBe(true);
    expect(has(p, "ghost")).toBe(true);
    expect(has(p, 'corpus id "ch02" is in neither list')).toBe(true);
  });

  it("catches a malformed worklists file", () => {
    expect(
      has(
        problemsOf(
          makePack((f) => {
            f["worklists.json"] = { teachable: "ch01" };
          }),
        ),
        "worklists",
      ),
    ).toBe(true);
  });

  it("catches frontmatter that is missing, misnamed, or lacks start", () => {
    expect(
      has(
        problemsOf(
          makePack((f) => {
            f["lessons/ch01.md"] = "no frontmatter";
          }),
        ),
        "must start with",
      ),
    ).toBe(true);
    expect(
      has(
        problemsOf(
          makePack((f) => {
            f["lessons/ch01.md"] = LESSON("other");
          }),
        ),
        "must equal the chapter id",
      ),
    ).toBe(true);
    expect(
      has(
        problemsOf(
          makePack((f) => {
            f["lessons/ch01.md"] = "---\nname: ch01\n---\n";
          }),
        ),
        "start:",
      ),
    ).toBe(true);
  });

  it("catches an orphan golden and an orphan detour artifact", () => {
    const p = problemsOf(
      makePack((f) => {
        f["lessons/zzz.expected.json"] = {};
        f["lessons/zzz.suggest.json"] = [];
      }),
    );
    expect(has(p, "orphan golden")).toBe(true);
    expect(has(p, "does not exist")).toBe(true);
  });

  it("catches counts that disagree with the pack", () => {
    const p = problemsOf(
      makePack((f) => {
        Object.assign(manifestOf(f).counts, { chapters: 9, teachable: 5, reading_only: 4, lessons: 3 });
      }),
    );
    for (const k of ["chapters", "teachable", "reading_only", "lessons"])
      expect(has(p, `manifest.counts.${k}`)).toBe(true);
  });
});

describe("validate_pack: portfolio", () => {
  const entry = (f: Files): Any => (f["portfolio/index.json"] as Any).lessons.ch01[0];

  it("catches a digest mismatch", () => {
    expect(
      has(
        problemsOf(
          makePack((f) => {
            entry(f).sha256 = "0".repeat(64);
          }),
        ),
        "hashes to",
      ),
    ).toBe(true);
  });

  it("catches a source file that does not exist or escapes the pack", () => {
    expect(
      has(
        problemsOf(
          makePack((f) => {
            entry(f).source = "portfolio/files/ghost.rs";
          }),
        ),
        "does not exist",
      ),
    ).toBe(true);
    expect(
      has(
        problemsOf(
          makePack((f) => {
            entry(f).source = "../outside";
          }),
        ),
        "safe pack-relative path",
      ),
    ).toBe(true);
  });

  it("catches a bad mode, workspace path and digest shape", () => {
    expect(
      has(
        problemsOf(
          makePack((f) => {
            entry(f).mode = "reference";
          }),
        ),
        "must be one of gate, starter",
      ),
    ).toBe(true);
    expect(
      has(
        problemsOf(
          makePack((f) => {
            entry(f).path = ".git/hooks/x";
          }),
        ),
        "not a valid workspace path",
      ),
    ).toBe(true);
    expect(
      has(
        problemsOf(
          makePack((f) => {
            entry(f).sha256 = "XYZ";
          }),
        ),
        "64 lowercase hex",
      ),
    ).toBe(true);
  });

  it("catches a wrong index format and an unknown lesson id", () => {
    expect(
      has(
        problemsOf(
          makePack((f) => {
            (f["portfolio/index.json"] as Any).format = "x";
          }),
        ),
        "portfolio.format",
      ),
    ).toBe(true);
    expect(
      has(
        problemsOf(
          makePack((f) => {
            (f["portfolio/index.json"] as Any).lessons.ghost = [];
          }),
        ),
        "portfolio.lessons.ghost",
      ),
    ).toBe(true);
  });

  it("requires reference mode in checkpoints and checks their files", () => {
    const p = problemsOf(
      makePack((f) => {
        (f["portfolio/index.json"] as Any).checkpoints = {
          cp: {
            title: "t",
            files: [{ path: "a.rs", source: "portfolio/files/main.rs", sha256: sha("fn main() {}\n"), mode: "gate" }],
          },
        };
      }),
    );
    expect(has(p, "must be one of reference")).toBe(true);
  });

  it("catches a declared portfolio that is missing", () => {
    const dir = makePack();
    rmSync(join(dir, "portfolio/index.json"));
    expect(has(problemsOf(dir), "portfolio")).toBe(true);
  });
});

describe("validate_pack: concepts.json", () => {
  it("passes when absent", () => {
    const dir = makePack();
    rmSync(join(dir, "concepts.json"));
    expect(problemsOf(dir)).toEqual([]);
  });

  it("catches a wrong shape, duplicate ids, unknown sections and previews, and missing fields", () => {
    expect(
      has(
        problemsOf(
          makePack((f) => {
            f["concepts.json"] = [];
          }),
        ),
        '"concepts" array',
      ),
    ).toBe(true);
    const p = problemsOf(
      makePack((f) => {
        f["concepts.json"] = {
          concepts: [
            { id: "a", name: "A", section: "ch01", pattern: "x" },
            { id: "a", name: "A2", section: "ghost", previewed: ["nope"], pattern: "" },
            { id: "c", section: "ch01", pattern: "x" },
          ],
        };
      }),
    );
    expect(has(p, "duplicate concept id")).toBe(true);
    expect(has(p, '"ghost" is not a corpus chapter id')).toBe(true);
    expect(has(p, '"nope" is not a corpus chapter id')).toBe(true);
    expect(has(p, "concepts[1].pattern")).toBe(true);
    expect(has(p, "concepts[2].name")).toBe(true);
  });

  it("lets a skill or a tool go without a pattern, and checks the Concept Map's fields", () => {
    const ok = problemsOf(
      makePack((f) => {
        f["concepts.json"] = {
          concepts: [
            { id: "fn", name: "functions", section: "ch01", pattern: "def ", kind: "language", used_in: ["ch01"] },
            { id: "tb", name: "reading a traceback", section: "ch01", kind: "skill", requires: ["fn"] },
            { id: "dbg", name: "the debugger", section: "ch01", kind: "tool" },
          ],
        };
      }),
    );
    expect(ok).toEqual([]);
    const p = problemsOf(
      makePack((f) => {
        f["concepts.json"] = {
          concepts: [
            { id: "fn", name: "functions", section: "ch01", kind: "language" },
            {
              id: "x",
              name: "X",
              section: "ch01",
              kind: "gadget",
              pattern: "x",
              requires: ["ghost"],
              used_in: ["nowhere"],
            },
          ],
        };
      }),
    );
    expect(has(p, "concepts[0].pattern")).toBe(true);
    expect(has(p, "concepts[1].kind")).toBe(true);
    expect(has(p, '"ghost" is not a concept id')).toBe(true);
    expect(has(p, '"nowhere" is not a corpus chapter id')).toBe(true);
  });
});

describe("validate_pack: per-file digests (archive_manifest.json)", () => {
  const withArchive = (override?: (files: Record<string, string>) => void) =>
    makePack((f) => {
      const files: Record<string, string> = {};
      for (const [rel, v] of Object.entries(f))
        files[rel] = sha(typeof v === "string" ? v : JSON.stringify(v, null, 2));
      override?.(files);
      f["archive_manifest.json"] = { files };
    });

  it("passes when every file matches", () => {
    expect(problemsOf(withArchive())).toEqual([]);
  });

  it("catches a wrong digest, a missing declared file, and an undeclared file", () => {
    expect(
      has(
        problemsOf(
          withArchive((d) => {
            d["corpus.json"] = "0".repeat(64);
          }),
        ),
        "sha256 does not match",
      ),
    ).toBe(true);
    expect(
      has(
        problemsOf(
          withArchive((d) => {
            d["ghost.txt"] = "0".repeat(64);
          }),
        ),
        "declared but missing",
      ),
    ).toBe(true);
    expect(
      has(
        problemsOf(
          withArchive((d) => {
            delete d["concepts.json"];
          }),
        ),
        "not declared",
      ),
    ).toBe(true);
  });
});

describe("validate_pack: helpers and the privileged report", () => {
  it("safeRelPath and validWorkspacePath mirror the shell's path rules", () => {
    expect(safeRelPath("a/b.json")).toBe(true);
    for (const bad of ["", "/a", "a/../b", "a//b", "a\\b", "./a"]) expect(safeRelPath(bad)).toBe(false);
    expect(validWorkspacePath("receive/src/main.rs")).toBe(true);
    for (const bad of [".cargo/config.toml", "a b", "a/../b", ""]) expect(validWorkspacePath(bad)).toBe(false);
  });

  it("lists exactly the privileged fields a manifest uses", () => {
    const m = {
      toolchain: {
        kind: "rust",
        fulfill: "host",
        binary: "cargo",
        bundle_dir: "toolchain",
        workspace_scaffold: [
          { path: ".cargo/config.toml", content: "x", overwrite: true },
          { path: "main.rs", content: "y" },
        ],
        commands: [{ name: "rustc", program: "rustc", argv: ["a"], passthrough_args: true, events: {} }],
        run: { env: { RUSTC: "${root}/bin/rustc" }, ro_binds: ["${vendor}"], learner_env: { RUST_BACKTRACE: ["1"] } },
      },
      tutor: { systemRules: "be nice" },
    };
    const fields = privilegedFields(m) as { field: string; tier: string }[];
    const high = fields.filter((x) => x.tier === "high").map((x) => x.field);
    expect(high).toEqual(
      expect.arrayContaining([
        "toolchain.fulfill",
        "toolchain.binary",
        "toolchain.bundle_dir",
        "toolchain.commands[0].program",
        "toolchain.workspace_scaffold[0]",
        "toolchain.run.env.RUSTC",
        "toolchain.run.ro_binds[0]",
      ]),
    );
    expect(high).not.toContain("toolchain.workspace_scaffold[1]");
    expect(fields.map((x) => x.field)).toContain("tutor.systemRules");
  });

  it("reports no privileged toolchain fields for kind none or no toolchain", () => {
    expect(privilegedFields({ toolchain: { kind: "none" } })).toEqual([]);
    expect(privilegedFields({})).toEqual([]);
  });
});

describe("validate_pack: free sample and content map", () => {
  it("accepts a sample and parts that name chapters in order", () => {
    const dir = makePack((f) => {
      manifestOf(f).sample = { through: "ch01", note: "Chapter 1 is free." };
      manifestOf(f).parts = [
        { title: "Part one", summary: "The start.", first: "ch01" },
        { title: "Part two", first: "ch02" },
      ];
    });
    expect(problemsOf(dir)).toEqual([]);
  });

  it("rejects a sample or a part that names no chapter, and parts out of order", () => {
    const dir = makePack((f) => {
      manifestOf(f).sample = { through: "ch99" };
      manifestOf(f).parts = [
        { title: "Two", first: "ch02" },
        { title: "One", first: "ch01" },
        { title: "Lost", first: "nowhere" },
      ];
    });
    const problems = problemsOf(dir);
    expect(has(problems, "manifest.sample.through")).toBe(true);
    expect(has(problems, "does not come after the previous part")).toBe(true);
    expect(has(problems, '"nowhere" is not a corpus chapter id')).toBe(true);
  });
});

describe("validate_pack: competency map", () => {
  it("accepts a map whose lessons are chapters, and refuses one that names a chapter the pack lacks", () => {
    const ok = makePack((f) => {
      manifestOf(f).files.competencies = "competencies.json";
      f["competencies.json"] = { format: "journeyman-competencies/1", chapters: { ch01: "Prints its first line." } };
    });
    expect(problemsOf(ok)).toEqual([]);
    const bad = makePack((f) => {
      manifestOf(f).files.competencies = "competencies.json";
      f["competencies.json"] = { format: "journeyman-competencies/1", chapters: { ch99: "Nothing.", ch01: " " } };
    });
    const problems = problemsOf(bad);
    expect(has(problems, "competencies.chapters.ch99")).toBe(true);
    expect(has(problems, "must be a non-empty sentence")).toBe(true);
  });
});
