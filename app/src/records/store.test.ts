import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The app path: the backend owns the documents and the webview holds a read cache. `invoke` is
 * replaced by a stand-in backend (the real one, src-tauri/src/records, has its own Rust tests), so
 * what is checked here is the webview's side of the contract: adoption once, removal of the old
 * copy only when the backend returned an equal value, and writes that are never lost or reordered.
 */
const backend: {
  docs: Record<string, unknown>;
  /** When set, `records_put` waits on it, so a test can hold a put in flight. */
  gate: Promise<void> | null;
  /** When set, `records_adopt` returns a mangled copy of what it was given. */
  tamper: boolean;
} = { docs: {}, gate: null, tamper: false };
const calls: { cmd: string; args: Record<string, unknown> }[] = [];

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
    calls.push({ cmd, args: structuredClone(args) });
    if (cmd === "records_load_all") return structuredClone(backend.docs);
    if (cmd === "records_adopt") {
      for (const [k, v] of Object.entries(args.docs as Record<string, unknown>)) {
        if (!(k in backend.docs)) backend.docs[k] = backend.tamper ? "mangled" : v;
      }
      return structuredClone(backend.docs);
    }
    if (cmd === "records_put") {
      if (backend.gate) await backend.gate;
      backend.docs[args.name as string] = structuredClone(args.value);
      return;
    }
    if (cmd === "records_clear") {
      backend.docs = {};
      return;
    }
    throw new Error(`unexpected ${cmd}`);
  },
}));

const local = new Map<string, string>();

async function load() {
  vi.resetModules();
  return import("./store");
}

const puts = () => calls.filter((c) => c.cmd === "records_put");

beforeEach(() => {
  local.clear();
  calls.length = 0;
  Object.assign(backend, { docs: {}, gate: null, tamper: false });
  (globalThis as unknown as { localStorage: Storage }).localStorage = {
    getItem: (k: string) => local.get(k) ?? null,
    setItem: (k: string, v: string) => void local.set(k, v),
    removeItem: (k: string) => void local.delete(k),
    clear: () => local.clear(),
    key: (i: number) => [...local.keys()][i] ?? null,
    get length() {
      return local.size;
    },
  } as Storage;
  (globalThis as unknown as { window: unknown }).window = {
    __TAURI_INTERNALS__: {},
  };
});

afterEach(() => {
  delete (globalThis as unknown as { window?: unknown }).window;
});

describe("records in the app (backend-owned)", () => {
  it("adopts the localStorage copy once, then removes it", async () => {
    local.set("journeyman.flowProgress.v1", JSON.stringify({ a: { current: "s1" } }));
    local.set("journeyman.theme", "dark"); // a preference: never touched
    const records = await load();
    await records.initRecords();
    expect(calls.map((c) => c.cmd)).toEqual(["records_load_all", "records_adopt"]);
    expect(records.readRecord("flow_progress")).toEqual({ a: { current: "s1" } });
    expect(local.has("journeyman.flowProgress.v1")).toBe(false);
    expect(local.get("journeyman.theme")).toBe("dark");

    // A later launch reads the backend and adopts nothing.
    calls.length = 0;
    const again = await load();
    await again.initRecords();
    expect(calls.map((c) => c.cmd)).toEqual(["records_load_all"]);
    expect(again.readRecord("flow_progress")).toEqual({ a: { current: "s1" } });
  });

  it("never adopts a stale copy over a document the backend holds, and removes it", async () => {
    backend.docs.guard_trail = { version: 1, entries: ["new"] };
    local.set("journeyman.guardtrail.v1", JSON.stringify({ version: 1, entries: ["old"] }));
    const records = await load();
    await records.initRecords();
    expect(calls.map((c) => c.cmd)).toEqual(["records_load_all"]);
    expect(records.readRecord("guard_trail")).toEqual({ version: 1, entries: ["new"] });
    // The backend's copy is the newer one; the leftover browser copy would sit there unread for good.
    expect(local.has("journeyman.guardtrail.v1")).toBe(false);
  });

  it("keeps the localStorage copy when the backend did not return an equal value", async () => {
    local.set("journeyman.quizSetComplete.v1", JSON.stringify(["p:ch1"]));
    local.set("journeyman.coverage.v1", "{not json");
    backend.tamper = true;
    const records = await load();
    await records.initRecords();
    expect(local.has("journeyman.quizSetComplete.v1")).toBe(true);
    expect(local.has("journeyman.coverage.v1")).toBe(true); // unreadable: neither adopted nor removed
  });

  it("compares by value, not by the backend's key order", async () => {
    local.set("journeyman.flowProgress.v1", '{"b":1,"a":{"y":2,"x":1}}');
    const records = await load();
    await records.initRecords();
    expect(local.has("journeyman.flowProgress.v1")).toBe(false);
  });

  it("updates the read cache synchronously and persists afterwards", async () => {
    const records = await load();
    await records.initRecords();
    records.writeRecord("anchors", [{ root: "r" }]);
    expect(records.readRecord("anchors")).toEqual([{ root: "r" }]);
    expect(records.readRecordRaw("anchors")).toBe('[{"root":"r"}]');
    expect(local.has("journeyman.ledger.anchors.v1")).toBe(false);
    await records.flushRecords();
    expect(backend.docs.anchors).toEqual([{ root: "r" }]);
  });

  it("coalesces rapid writes and keeps them in order", async () => {
    const records = await load();
    await records.initRecords();
    let release!: () => void;
    backend.gate = new Promise<void>((r) => (release = r));
    records.writeRecord("flow_progress", { n: 1 }); // goes out, held in flight
    records.writeRecord("flow_progress", { n: 2 }); // superseded while waiting
    records.writeRecord("flow_progress", { n: 3 });
    records.writeRecord("guard_trail", { m: 1 }); // another name has its own chain
    expect(records.readRecord("flow_progress")).toEqual({ n: 3 });
    backend.gate = null;
    release();
    await records.flushRecords();
    expect(
      puts()
        .filter((c) => c.args.name === "flow_progress")
        .map((c) => c.args.value),
    ).toEqual([{ n: 1 }, { n: 3 }]);
    expect(backend.docs.flow_progress).toEqual({ n: 3 });
    expect(backend.docs.guard_trail).toEqual({ m: 1 });
  });

  it("keeps writing after a failed put", async () => {
    const records = await load();
    await records.initRecords();
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    let fail = true;
    const core = await import("@tauri-apps/api/core");
    const real = core.invoke;
    vi.spyOn(core, "invoke").mockImplementation(((cmd: string, args: Record<string, unknown>) =>
      fail && cmd === "records_put" ? Promise.reject(new Error("too big")) : real(cmd, args)) as typeof core.invoke);
    records.writeRecord("anchors", [1]);
    await records.flushRecords();
    expect(records.recordsError()).toContain("too big");
    fail = false;
    records.writeRecord("anchors", [2]);
    await records.flushRecords();
    expect(backend.docs.anchors).toEqual([2]);
    expect(records.recordsError()).toBeNull();
    err.mockRestore();
  });

  it("removes a record as an explicit null, which is never re-adopted", async () => {
    backend.docs.coverage_telemetry = [1];
    const records = await load();
    await records.initRecords();
    records.removeRecord("coverage_telemetry");
    expect(records.readRecord("coverage_telemetry")).toBeUndefined();
    await records.flushRecords();
    local.set("journeyman.coverage.v1", "[9]"); // a stale copy appears later
    const again = await load();
    await again.initRecords();
    expect(again.readRecord("coverage_telemetry")).toBeUndefined();
  });

  it("clearRecords drops pending writes and empties the backend and the cache", async () => {
    const records = await load();
    await records.initRecords();
    records.writeRecord("anchors", [1]);
    records.writeRecord("anchors", [2]); // waiting behind the first
    local.set("journeyman.snapshots.v1", "{}");
    await records.clearRecords();
    expect(backend.docs).toEqual({});
    expect(records.readRecord("anchors")).toBeUndefined();
    expect(local.has("journeyman.snapshots.v1")).toBe(false);
    expect(calls.at(-1)?.cmd).toBe("records_clear");
  });
});

describe("records outside the app (localStorage)", () => {
  it("reads and writes the old keys and never calls the backend", async () => {
    delete (globalThis as unknown as { window?: unknown }).window;
    const records = await load();
    await records.initRecords();
    expect(records.readRecord("anchors")).toBeUndefined();
    records.writeRecord("anchors", [{ root: "r" }]);
    expect(local.get("journeyman.ledger.anchors.v1")).toBe('[{"root":"r"}]');
    expect(records.readRecord("anchors")).toEqual([{ root: "r" }]);
    records.removeRecord("anchors");
    expect(records.readRecordRaw("anchors")).toBeNull();
    expect(calls).toEqual([]);
  });
});
