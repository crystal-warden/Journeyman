import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { ToolchainManifest } from "../../flows/toolchain";
import { describeAwaited } from "./awaitText";

// The Python pack is not in this repo; the test runs when a checkout is beside it (JM_PYTHON_PACK, or journeyman-pack-python
// in the folder that holds this checkout).
const REPO = join(dirname(fileURLToPath(import.meta.url)), "../../../..");
const packDir = process.env.JM_PYTHON_PACK ?? join(REPO, "..", "journeyman-pack-python/packs/python");

describe.skipIf(!existsSync(join(packDir, "lessons")))(
  "every event the Python pack's lessons wait for has words",
  () => {
    it("never shows a raw event id in the Moves on line", () => {
      const toolchain = JSON.parse(readFileSync(join(packDir, "manifest.json"), "utf8")).toolchain as ToolchainManifest;
      const names = new Set<string>();
      const lessons = join(packDir, "lessons");
      for (const f of readdirSync(lessons).filter((n: string) => n.endsWith(".expected.json"))) {
        const doc = JSON.parse(readFileSync(join(lessons, f), "utf8")) as {
          nodes: Record<string, { edges?: { isEvent?: boolean; eventName: string }[] }>;
        };
        for (const node of Object.values(doc.nodes))
          for (const e of node.edges ?? []) if (e.isEvent) names.add(e.eventName);
      }
      expect(names.size).toBeGreaterThan(5);
      for (const name of names) {
        const text = describeAwaited(name, toolchain);
        expect(text, name).not.toContain(name.split("@")[0]);
        expect(text.replace(/`[^`]*`/g, ""), name).not.toContain("_");
      }
    });
  },
);
