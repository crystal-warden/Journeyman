import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Snapshots in the app: one backend file per commit (src-tauri/src/records/snapshots.rs). `invoke` is a
 * stand-in; the backend's own hash check and size bound are tested in Rust. Here: the webview stores
 * through the backend, a refusal reaches the caller (so the commit records nothing), and the old single
 * document is moved out once.
 */
const files = new Map<string, unknown>();
const calls: string[] = [];
let refuse: string | null = null;

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
    calls.push(cmd);
    if (cmd === "snapshot_put") {
      if (refuse) throw refuse;
      files.set(args.hash as string, { files: args.files, t: args.t });
      return null;
    }
    if (cmd === "snapshot_get") return files.get(args.hash as string) ?? null;
    if (cmd === "snapshots_clear") return void files.clear();
    throw new Error(`unexpected ${cmd}`);
  },
}));

const legacy: Record<string, unknown> = {};
vi.mock("../records/store", () => ({
  readRecord: (name: string) => legacy[name],
  writeRecord: (name: string, v: unknown) => void (legacy[name] = v),
  removeRecord: (name: string) => void delete legacy[name],
}));

async function load() {
  vi.resetModules();
  return import("./snapshot");
}

beforeEach(() => {
  files.clear();
  calls.length = 0;
  refuse = null;
  for (const k of Object.keys(legacy)) delete legacy[k];
  (globalThis as unknown as { window: unknown }).window = {
    __TAURI_INTERNALS__: {},
  };
});

afterEach(() => {
  delete (globalThis as unknown as { window?: unknown }).window;
});

describe("workspace snapshots in the app", () => {
  it("stores each snapshot through the backend under its manifest hash", async () => {
    const snap = await load();
    const hash = await snap.storeSnapshot({
      "receive/src/main.rs": "fn main() {}\n",
    });
    expect(hash).toBe(await snap.manifestHash({ "receive/src/main.rs": "fn main() {}\n" }));
    expect((await snap.readSnapshot(hash))?.files).toEqual({
      "receive/src/main.rs": "fn main() {}\n",
    });
    expect(legacy.workspace_snapshots).toBeUndefined(); // not the old single document
  });

  it("passes a refusal to the caller, so the commit records nothing", async () => {
    refuse = "this commit's files come to 9.0 MB; a snapshot keeps at most 8 MB";
    const snap = await load();
    await expect(snap.storeSnapshot({ "big.txt": "x" })).rejects.toBe(refuse);
  });

  it("moves the old single document's snapshots into files once, then drops it", async () => {
    legacy.workspace_snapshots = {
      ["a".repeat(64)]: { files: { "a.rs": "1" }, t: 5 },
    };
    const snap = await load();
    await snap.migrateSnapshots();
    expect(files.get("a".repeat(64))).toEqual({ files: { "a.rs": "1" }, t: 5 });
    expect(legacy.workspace_snapshots).toBeUndefined();
  });

  it("keeps the old document when the move fails, to try again next launch", async () => {
    legacy.workspace_snapshots = {
      ["b".repeat(64)]: { files: { "b.rs": "2" }, t: 6 },
    };
    refuse = "disk full";
    const snap = await load();
    await snap.migrateSnapshots();
    expect(legacy.workspace_snapshots).toBeDefined();
  });
});
