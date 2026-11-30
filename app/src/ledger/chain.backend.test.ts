import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Forest, SessionRecord } from "./chain";

/**
 * The app path: the backend owns the ledger and the webview holds a read cache. `invoke` is
 * replaced by a stand-in backend; the real one (src-tauri/src/ledger) is tested in Rust against
 * the same canonical vectors, so here what matters is the webview's side of the contract:
 * adoption of the localStorage ledger, the read cache, and never losing the old copy.
 */
const backend: {
  lineageId: string;
  adopted: boolean;
  lineages: Forest;
  tamper: boolean;
} = {
  lineageId: "backend-minted",
  adopted: false,
  lineages: {},
  tamper: false,
};
const calls: string[] = [];

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
    calls.push(cmd);
    const state = () => structuredClone({ version: 1, ...backend });
    if (cmd === "ledger_state") return state();
    if (cmd === "ledger_adopt") {
      if (args.lineageId) backend.lineageId = args.lineageId as string;
      backend.lineages = structuredClone(args.lineages as Forest);
      if (backend.tamper) {
        for (const recs of Object.values(backend.lineages)) recs.pop();
      }
      backend.adopted = true;
      return state();
    }
    if (cmd === "ledger_append") {
      const { chapterId } = args.input as { chapterId: string };
      const record = {
        seq: 0,
        chapterId,
        hash: "h".repeat(64),
      } as unknown as SessionRecord;
      (backend.lineages[backend.lineageId] ??= []).push(record);
      return record;
    }
    throw new Error(`unexpected ${cmd}`);
  },
}));

const store = new Map<string, string>();

async function loadChain() {
  vi.resetModules();
  return import("./chain");
}

beforeEach(() => {
  store.clear();
  calls.length = 0;
  Object.assign(backend, {
    lineageId: "backend-minted",
    adopted: false,
    lineages: {},
    tamper: false,
  });
  (globalThis as unknown as { localStorage: Storage }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
    key: (i: number) => [...store.keys()][i] ?? null,
    get length() {
      return store.size;
    },
  } as Storage;
  (globalThis as unknown as { window: unknown }).window = {
    __TAURI_INTERNALS__: {},
  };
});

afterEach(() => {
  delete (globalThis as unknown as { window?: unknown }).window;
});

/** A localStorage ledger as the webview wrote it before the move. */
async function seedLocalStorageLedger() {
  delete (globalThis as unknown as { window?: unknown }).window;
  const chain = await loadChain();
  await chain.appendSession({
    started: 1,
    ended: 2,
    chapterId: "ch01",
    flowHash: "f",
    events: [{ kind: "compile_ok", t: 1 }],
  });
  await chain.appendSession({
    started: 3,
    ended: 4,
    chapterId: "ch02",
    flowHash: "f",
    events: [{ kind: "quiz_graded", t: 3 }],
  });
  const lineage = chain.localLineageId();
  (globalThis as unknown as { window: unknown }).window = {
    __TAURI_INTERNALS__: {},
  };
  return lineage;
}

describe("ledger in the app (backend-owned)", () => {
  it("adopts the localStorage ledger once, keeping its lineage, then removes the old copy", async () => {
    const lineage = await seedLocalStorageLedger();
    const chain = await loadChain();
    await chain.initLedger();
    expect(calls).toEqual(["ledger_state", "ledger_adopt"]);
    expect(chain.localLineageId()).toBe(lineage);
    expect(chain.readLedger().map((r) => r.chapterId)).toEqual(["ch01", "ch02"]);
    expect((await chain.verifyChain()).valid).toBe(true);
    expect(store.has(chain.FOREST_KEY)).toBe(false);
    expect(store.has(chain.LINEAGE_KEY)).toBe(false);

    // A later launch reads the backend and adopts nothing.
    calls.length = 0;
    const again = await loadChain();
    await again.initLedger();
    expect(calls).toEqual(["ledger_state"]);
  });

  it("keeps the localStorage copy when the backend did not return every record", async () => {
    await seedLocalStorageLedger();
    backend.tamper = true;
    const chain = await loadChain();
    await chain.initLedger();
    expect(store.has(chain.FOREST_KEY)).toBe(true);
  });

  it("appends through the backend and updates the read cache", async () => {
    const chain = await loadChain();
    await chain.initLedger();
    expect(chain.localLineageId()).toBe("backend-minted");
    await chain.appendSession({
      started: 5,
      ended: 6,
      chapterId: "ch03",
      flowHash: "f",
      events: [{ kind: "compile_ok", t: 5 }],
    });
    expect(calls).toContain("ledger_append");
    expect(chain.readLedger().map((r) => r.chapterId)).toEqual(["ch03"]);
    expect(store.size).toBe(0); // nothing written to localStorage
  });

  it("refuses to append before the ledger is loaded, rather than starting a second chain", async () => {
    const chain = await loadChain();
    await expect(
      chain.appendSession({
        started: 5,
        ended: 6,
        chapterId: "ch03",
        flowHash: "f",
        events: [{ kind: "compile_ok", t: 5 }],
      }),
    ).rejects.toThrow();
  });
});
