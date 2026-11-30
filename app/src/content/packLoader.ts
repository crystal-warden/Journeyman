import type { PackPart, PackSample } from "./sample";
import { parseCompetencyMap, type CompetencyMap } from "./competencies";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { appSatisfies, isNewerVersion, tooOldMessage } from "./packVersion";
import type { Chapter, ContentBankEntry } from "../types";
import { parseConceptLedger, type Concept } from "../features/lesson/conceptMap";
import { parsePortfolioIndex, type PortfolioIndex } from "../portfolio/portfolio";
import { parseErrorMap, type ErrorMap } from "./errorTranslation";
import type { TutorScopeManifest } from "../safety/mentorScope";
import type { ToolchainManifest } from "../flows/toolchain";
import type { LessonLock } from "../flows/lock";
import type { DetourCorpus } from "../flows/suggestion";

/**
 * The content-pack loader — the shell's ONE doorway to curriculum.
 *
 * Journeyman is a harness: IDE, terminal, sandbox, ledger, mentor plumbing. Everything a
 * learner READS or is guided THROUGH — corpus, practice bank, lessons, worklists, retrieval
 * index — is a content pack: swappable data with its own license, loaded here at runtime and
 * never compiled into the shell. Without a pack the shell still boots to a fully equipped
 * classroom with no teacher and no curriculum, and SAYS SO — the old behavior silently fell
 * back to a hardcoded two-chapter fake book, which made the separation a fiction.
 *
 * A pack is pure data (markdown, JSON, vectors). Nothing in a pack executes; lessons may only
 * await events from the shell's observable-events contract, and the shell verifies what it
 * loads rather than trusting it.
 */

export interface PackManifest {
  format: string;
  id: string;
  name: string;
  version: string;
  /** The pack's own license (packs are commercial IP unless stated otherwise). */
  license?: string;
  /** Third-party material the pack contains, each under its own terms (see the pack NOTICE). */
  third_party?: Record<string, { role?: string; license?: string; upstream?: string; notice?: string }>;
  embedder?: { id: string; revision?: string; dim?: number };
  /** The oldest app that can run this pack; an older app refuses it with a message (pack/version.rs). */
  requires_app?: string;
  /** Where the pack's releases are listed, for the Library's update check (pack/update.rs). */
  updates?: { url?: string };
  /**
   * The pack's language/persona SCOPE — pack policy the shell's scope gate executes (Rust-only
   * rules, native/auxiliary code tags, optional topicality threshold). Absent means the shell
   * enforces no language scope for this pack; the harm guard runs regardless. This is why a Python
   * pack cannot be broken by a shell that once hardcoded Rust: the language decision lives here.
   */
  tutor?: TutorScopeManifest;
  /**
   * `false` makes an edition with no AI in it: the mentor, its panel and the AI-disclosure badge are absent while this
   * pack is open, and the local model server is stopped (a publisher's choice, for example an edition of a book that ships without AI).
   * Absent or `true`, the mentor is offered wherever the device can run it.
   */
  mentor?: boolean;
  /**
   * The pack's TOOLCHAIN — the compile/run environment it brings.
   * Declared like `embedder`: the pack declares, the shell probes/fulfills, gating the compile loop.
   * Absent or `kind: "none"` ⇒ a reading/mentor/quiz pack with no toolchain surface. This is why a
   * Python pack can run on the same shell a Rust pack runs on — the toolchain lives here, not baked in.
   */
  toolchain?: ToolchainManifest;
  /** The free chapters, through this id; later ones are locked until the pack is activated (content/sample.ts). */
  sample?: PackSample;
  /** The course's acts or parts, each with what it teaches: the content map (content/sample.ts). */
  parts?: PackPart[];
  files: {
    corpus: string;
    content_bank?: string;
    index?: string;
    worklists?: string;
    lessons_dir?: string;
    notice?: string;
    /** Pack-declared compiler-error map (code → plain-language + fix + citation); optional. */
    errors?: string;
    /**
     * The portfolio index (src/portfolio/portfolio.ts): the files each lesson brings into the
     * workspace (gate and starter) and the catch-up checkpoints a learner may adopt. Optional; a pack
     * without one delivers no files and its lessons work as before.
     */
    portfolio?: string;
    /**
     * The concept ledger (each concept, the lesson that teaches it, and optionally its kind, what it builds on
     * and where it is used next), read by Go > Concept Map. Optional; when the manifest does not name it, `concepts.json` is tried, which is where the
     * pack build places it.
     */
    concepts?: string;
    /** What each lesson's completion shows, in the pack's words (content/competencies.ts); optional. */
    competencies?: string;
  };
  counts?: Record<string, number>;
}

export interface Worklists {
  teachable: string[];
  readingOnly: string[];
}

export interface LoadedPack {
  manifest: PackManifest;
  baseUrl: string;
  chapters: Chapter[];
  contentBank: Record<string, ContentBankEntry>;
  worklists: Worklists;
  /** The pack's compiler-error map (validated), or empty when it declares none. */
  errorMap: ErrorMap;
  /** The pack's portfolio index (validated), or null when it declares none or it is malformed. */
  portfolio: PortfolioIndex | null;
  /** The pack's concept ledger, or null when it has none (the Concept Map is then disabled). */
  concepts: Concept[] | null;
  /** The pack's competency map, or null when it declares none or it is malformed. */
  competencies: CompetencyMap | null;
}

export type PackState =
  | { status: "loading" }
  | { status: "none"; reason: string; installed?: InstalledPack[] }
  | { status: "ready"; pack: LoadedPack };

/**
 * A path a manifest names inside its pack: relative, forward slashes, no empty, "." or ".." segment,
 * no drive or backslash, at most 200 characters. The same rule as the native `pack_rel_path_ok`
 * (toolchain/toolchain.rs) and the validator's `safeRelPath`. Manifest paths are concatenated into
 * URLs, so a pack that names `../other-pack/corpus.json` must be refused, not followed.
 */
export function safePackPath(p: unknown): boolean {
  if (typeof p !== "string" || p.length === 0 || p.length > 200) return false;
  if (p.startsWith("/") || p.includes("\\") || p.includes(":")) return false;
  return p.split("/").every((seg) => seg !== "" && seg !== "." && seg !== "..");
}

/** The first manifest path that is not a safe pack path, described for the learner, or null. */
export function unsafeManifestPath(manifest: PackManifest): string | null {
  const files = (manifest.files ?? {}) as Record<string, unknown>;
  for (const [key, value] of Object.entries(files)) {
    if (value === undefined || value === null) continue;
    // A directory may be written with a trailing slash (`lessons/`).
    const path = typeof value === "string" && key.endsWith("_dir") ? value.replace(/\/$/, "") : value;
    if (!safePackPath(path)) return `files.${key} (${JSON.stringify(value)})`;
  }
  const tc = manifest.toolchain;
  for (const key of ["bundle_dir", "entry_file"] as const) {
    const value = tc?.[key];
    if (value !== undefined && value !== null && !safePackPath(value)) {
      return `toolchain.${key} (${JSON.stringify(value)})`;
    }
  }
  return null;
}

/** The pack id rule, everywhere (workspace/fs.rs `valid_pack_id`; one table checks every copy, scripts/pack_id_cases.json). */
export const PACK_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** Mirrors the native `valid_pack_id` (workspace/fs.rs): 1 to 64 of `[A-Za-z0-9._-]`, starting with a letter or digit. */
export function validPackId(id: unknown): boolean {
  return typeof id === "string" && id !== "." && id !== ".." && PACK_ID_PATTERN.test(id);
}

/** Fetch text or null: the competency map is hashed as the bytes the pack shipped, so it is read as text. */
async function fetchText(url: string): Promise<string | null> {
  try {
    const res = await fetch(url);
    return res.ok ? await res.text() : null;
  } catch {
    return null;
  }
}

/** Fetch JSON or null — a pack file that is absent is a state, not an exception. */
async function fetchJson<T>(url: string): Promise<T | null> {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

/**
 * A pack the shell can load, as listed by a `packs/index.json`. Two sources write that shape: the
 * developer's placed packs (`scripts/gen-pack-index.py`, served from the webview's own `/packs/`) and
 * packs the learner installed from an archive (`pack::install`, served from app data over the
 * `jmpack` scheme by `pack/serve.rs`).
 */
export interface InstalledPack {
  id: string;
  name: string;
  version?: string;
  description?: string;
  lessons?: number;
  chapters?: number;
  toolchain?: string;
  /** "host" when the pack runs the learner's programs without the sandbox (from its manifest); absent or "confined" otherwise. */
  sandbox?: "confined" | "host";
  /** Where the pack's files are fetched from. Set by discovery; absent means `/packs/<id>`. */
  baseUrl?: string;
}

/** The URI scheme the backend serves installed packs under (`pack::serve::PACK_SCHEME`). */
export const INSTALLED_PACK_SCHEME = "jmpack";

function inTauri(): boolean {
  return (
    typeof window !== "undefined" &&
    (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ !== undefined
  );
}

/**
 * The base URL of installed packs (`jmpack://localhost`, or `http://jmpack.localhost` on Windows),
 * or null outside the desktop app, where nothing is installed.
 */
export function installedPacksBase(): string | null {
  if (!inTauri()) return null;
  try {
    return convertFileSrc("", INSTALLED_PACK_SCHEME).replace(/\/+$/, "");
  } catch {
    return null;
  }
}

/**
 * One list from the two sources, each entry carrying where it is served from. When both hold a pack, the newer
 * version wins: a bundled seed or an update the learner installed replaces an older copy built into the app. A tie,
 * or a version that does not parse, keeps the placed copy, the developer's deliberate override.
 */
export function mergePackLists(
  placed: InstalledPack[],
  installed: InstalledPack[],
  installedBase: string | null,
): InstalledPack[] {
  const out: InstalledPack[] = placed.map((p) => ({ ...p, baseUrl: `/packs/${p.id}` }));
  if (installedBase) {
    for (const p of installed) {
      const entry = { ...p, baseUrl: `${installedBase}/${p.id}` };
      const at = out.findIndex((q) => q.id === p.id);
      if (at < 0) out.push(entry);
      else if (isNewerVersion(p.version, out[at].version)) out[at] = entry;
    }
  }
  return out;
}

/**
 * Corpus HTML names its images by absolute path (`/packs/<id>/img/...`), which only the placed copy
 * serves. For a pack served from elsewhere, point those references at where it actually is.
 */
export function rebaseChapterAssets(chapters: Chapter[], packId: string, baseUrl: string): Chapter[] {
  const placed = `/packs/${packId}/`;
  if (baseUrl === `/packs/${packId}`) return chapters;
  return chapters.map((c) =>
    typeof c.content === "string" && c.content.includes(placed)
      ? { ...c, content: c.content.split(`"${placed}`).join(`"${baseUrl}/`).split(`'${placed}`).join(`'${baseUrl}/`) }
      : c,
  );
}

export const LAST_PACK_STORAGE_KEY = "journeyman.lastPack";

/** Read the remembered pack choice from localStorage safely. */
export function getRememberedPack(): string | null {
  try {
    return localStorage.getItem(LAST_PACK_STORAGE_KEY);
  } catch {
    return null;
  }
}

/** Remember the learner's pack choice in localStorage safely. */
export function setRememberedPack(packId: string): void {
  try {
    localStorage.setItem(LAST_PACK_STORAGE_KEY, packId);
  } catch {
    /* storage unavailable — it just won't be remembered */
  }
}

/** Forget the remembered choice when it names this pack (the pack was removed). */
export function forgetRememberedPack(packId: string): void {
  try {
    if (localStorage.getItem(LAST_PACK_STORAGE_KEY) === packId) localStorage.removeItem(LAST_PACK_STORAGE_KEY);
  } catch {
    /* storage unavailable — nothing was remembered */
  }
}

/**
 * Pure function to resolve the initial pack on launch.
 * Precedence:
 * 1. Remembered choice (if that pack is still installed)
 * 2. VITE_JOURNEYMAN_PACK env default (first-launch default, if installed)
 * 3. Single installed pack (if exactly one pack is installed)
 * 4. null (meaning land in the Library view)
 */
export function resolveInitialPack(
  installed: InstalledPack[],
  remembered: string | null,
  envDefault?: string | null,
): string | null {
  if (remembered && installed.some((p) => p.id === remembered)) {
    return remembered;
  }
  if (envDefault && installed.some((p) => p.id === envDefault)) {
    return envDefault;
  }
  if (installed.length === 1) {
    return installed[0].id;
  }
  return null;
}

/**
 * Install the packs the app carries (`seed-packs/`) before anything is listed: the backend applies each seed once
 * per version, through the same signed install path as any pack, so a seed never undoes a newer update or a
 * rollback. Outside the desktop app there is nothing to seed; a failure leaves what is installed as it was.
 */
let seeding: Promise<void> | null = null;
export function seedBundledPacks(): Promise<void> {
  if (!inTauri()) return Promise.resolve();
  seeding ??= invoke<{ archive: string; result: string; detail?: string }[]>("seed_bundled_packs")
    .then((outcomes) => {
      for (const o of outcomes) {
        if (o.result === "failed" || o.result === "too-new")
          console.warn(`[pack] seed ${o.archive}: ${o.result} ${o.detail ?? ""}`);
      }
    })
    .catch((e) => console.warn(`[pack] seeding the bundled packs failed: ${String(e)}`));
  return seeding;
}

/**
 * Which packs are installed, discovered at runtime — the shell hardwires none. `packs/index.json`
 * is regenerated whenever a pack is placed (scripts/gen-pack-index.py), listing every pack dir that
 * carries a manifest. A bare shell with no packs returns [] and loads empty; a
 * shipped app with one pack loads it; several offer a choice.
 */
export async function discoverInstalledPacks(): Promise<InstalledPack[]> {
  await seedBundledPacks();
  const listOf = (index: { packs?: InstalledPack[] } | null) =>
    Array.isArray(index?.packs) ? index!.packs.filter((p) => validPackId(p?.id)) : [];
  const placed = listOf(await fetchJson<{ packs?: InstalledPack[] }>("/packs/index.json"));
  const base = installedPacksBase();
  const installed = base ? listOf(await fetchJson<{ packs?: InstalledPack[] }>(`${base}/index.json`)) : [];
  return mergePackLists(placed, installed, base);
}

/**
 * Load a pack by id from the packs directory. Returns a `none` state with a human reason when
 * anything essential is missing — the caller renders that state; nothing here invents content.
 */
export async function loadPack(
  packId: string,
  baseUrl: string = `/packs/${packId}`,
  appVersion?: string,
): Promise<PackState> {
  if (!validPackId(packId)) {
    return { status: "none", reason: `"${packId}" is not a valid pack id` };
  }
  const manifest = await fetchJson<PackManifest>(`${baseUrl}/manifest.json`);
  if (!manifest) {
    return {
      status: "none",
      reason: `no content pack at packs/${packId} — the shell is running without curriculum`,
    };
  }
  if (manifest.format !== "journeyman-pack/1") {
    return {
      status: "none",
      reason: `pack ${packId} declares format "${manifest.format}", which this shell does not speak`,
    };
  }
  // The directory and the declared id must agree: the loader fetches by directory, but progress, the
  // ledger and the workspace all key off manifest.id, so a pack whose id differs from its directory is refused.
  if (manifest.id !== packId) {
    return {
      status: "none",
      reason: `pack at packs/${packId} declares id "${manifest.id}"; a pack's directory must be named by its id`,
    };
  }
  // The fields every later step reads are checked here, so a malformed manifest is refused with a reason instead of
  // throwing in the middle of loading (which left the shell on "Loading" for good) or in the first render.
  if (typeof manifest.version !== "string" || manifest.version === "") {
    return { status: "none", reason: `pack ${packId} declares no version` };
  }
  if (typeof manifest.files !== "object" || manifest.files === null || typeof manifest.files.corpus !== "string") {
    return { status: "none", reason: `pack ${packId} names no corpus file` };
  }
  // A pack built for a newer app is refused whole, never run half broken. Outside the desktop app the version is
  // unknown and nothing is refused.
  if (appVersion && !appSatisfies(manifest.requires_app, appVersion)) {
    return { status: "none", reason: tooOldMessage(manifest.name || packId, manifest.requires_app ?? "", appVersion) };
  }
  const unsafePath = unsafeManifestPath(manifest);
  if (unsafePath) {
    return {
      status: "none",
      reason: `pack ${packId} names a path outside itself: ${unsafePath}; the pack is refused`,
    };
  }
  const fetched = await fetchJson<Chapter[]>(`${baseUrl}/${manifest.files.corpus}`);
  const wellFormed =
    Array.isArray(fetched) && fetched.every((c) => typeof c === "object" && c !== null && typeof c.id === "string");
  const chapters = wellFormed ? rebaseChapterAssets(fetched, packId, baseUrl) : null;
  if (!chapters || chapters.length === 0) {
    return {
      status: "none",
      reason: `pack ${packId} has no readable corpus (${manifest.files.corpus})`,
    };
  }
  const contentBank = manifest.files.content_bank
    ? ((await fetchJson<Record<string, ContentBankEntry>>(`${baseUrl}/${manifest.files.content_bank}`)) ?? {})
    : {};
  const worklists = manifest.files.worklists
    ? ((await fetchJson<Worklists>(`${baseUrl}/${manifest.files.worklists}`)) ?? { teachable: [], readingOnly: [] })
    : { teachable: [], readingOnly: [] };

  const errorMap = manifest.files.errors
    ? parseErrorMap(await fetchJson<unknown>(`${baseUrl}/${manifest.files.errors}`))
    : {};

  // A declared but malformed index is refused whole and said so, never half-used: a lesson whose gate
  // silently failed to arrive would complete on nothing.
  let portfolio: PortfolioIndex | null = null;
  if (manifest.files.portfolio) {
    portfolio = parsePortfolioIndex(await fetchJson<unknown>(`${baseUrl}/${manifest.files.portfolio}`));
    if (!portfolio) {
      console.warn(`[pack] ${packId}: portfolio index ${manifest.files.portfolio} is missing or malformed`);
    }
  }

  const concepts = parseConceptLedger(
    await fetchJson<unknown>(`${baseUrl}/${manifest.files.concepts ?? "concepts.json"}`),
  );

  const competencies = manifest.files.competencies
    ? await parseCompetencyMap(
        await fetchText(`${baseUrl}/${manifest.files.competencies}`),
        manifest.id,
        manifest.version,
      )
    : null;

  return {
    status: "ready",
    pack: { manifest, baseUrl, chapters, contentBank, worklists, errorMap, portfolio, concepts, competencies },
  };
}

/**
 * A lesson's detour artifacts, loaded on demand when that lesson becomes active. Both are OPTIONAL
 * pack content: a lesson with neither is an ordinary deterministic lesson. `suggest` is the floor
 * lookup table (every device); `lock` enables the capable-tier semantic route (subject to the
 * embedder-fingerprint check). Absent files are a state, not an error — the lesson runs deterministic.
 */
export interface LessonDetours {
  suggest: DetourCorpus[] | null;
  lock: LessonLock | null;
  /** The raw lock bytes, verbatim — the ledger binds sha256(flowText + "\n" + sha256(lockBytes)). */
  lockBytes: string | null;
}

/**
 * Load a lesson's `.suggest.json` and `.lock.json` from the pack, if present. The lock bytes are
 * kept verbatim (not re-serialized) so the ledger's lock binding is over exactly what shipped.
 */
export async function loadLessonDetours(pack: LoadedPack, lessonId: string): Promise<LessonDetours> {
  const dir = pack.manifest.files.lessons_dir ?? "lessons/";
  const base = `${pack.baseUrl}/${dir.replace(/\/?$/, "/")}${lessonId}`;
  const suggest = await fetchJson<DetourCorpus[]>(`${base}.suggest.json`);
  let lock: LessonLock | null = null;
  let lockBytes: string | null = null;
  try {
    const res = await fetch(`${base}.lock.json`);
    if (res.ok) {
      lockBytes = await res.text();
      lock = JSON.parse(lockBytes) as LessonLock;
    }
  } catch {
    lock = null;
    lockBytes = null;
  }
  return { suggest: suggest ?? null, lock, lockBytes };
}

/**
 * The pack-qualified identity of a chapter — what the LEDGER records. A transcript claiming
 * "studied ch04-01" is incomplete without whose ch04-01: the pack id and version are part of
 * the claim, carried inside the existing hashed chapterId field (no record-shape change).
 */
/**
 * The key a learner's PROGRESS for a chapter is stored under: `packId:chapterId`. Distinct from
 * `packQualifiedChapterId` on purpose. The ledger's claim must name the exact pack version studied,
 * but progress (lesson position, spaced repetition, pacing, completed quiz sets) must SURVIVE a pack
 * update, so the version is left out. The pack id is kept, so two packs that share a chapter id never
 * read or overwrite each other's progress. Pack ids never contain ':' (they are validated plain
 * identifiers), so the prefix up to the first ':' names the pack.
 */
export function progressChapterKey(pack: LoadedPack | null, chapterId: string | undefined): string {
  const chapter = chapterId ?? "unknown";
  return pack ? `${pack.manifest.id}:${chapter}` : chapter;
}

export function packQualifiedChapterId(pack: LoadedPack | null, chapterId: string | undefined): string {
  const chapter = chapterId ?? "unknown";
  if (!pack) return chapter;
  // The release, not the build: an alpha pack carries semver build metadata (`0.9.0-alpha+20261012.8a71e0f`) that
  // changes on every internal rebuild, and the practice record should not split one chapter across builds.
  const release = pack.manifest.version.split("+")[0];
  return `${pack.manifest.id}@${release}:${chapter}`;
}
