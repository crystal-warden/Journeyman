import { describe, it, expect } from "vitest";
import { reconcileTabs } from "./useAppWorkspaceFiles";

describe("reconcileTabs", () => {
  const files = ["triage.py", "qdesk/capa.py", "qdesk/week.py"];

  it("keeps the tabs and the active file while the active file is on disk", () => {
    expect(reconcileTabs(["triage.py", "qdesk/capa.py"], "qdesk/capa.py", files, "triage.py")).toEqual({
      open: ["triage.py", "qdesk/capa.py"],
      active: "qdesk/capa.py",
    });
  });

  it("when the file on screen is deleted, the other tabs stay and the last one takes its place", () => {
    // shared.py was open and active, then deleted; its tab was already dropped
    expect(reconcileTabs(["qdesk/capa.py", "qdesk/week.py"], "shared.py", files, "triage.py")).toEqual({
      open: ["qdesk/capa.py", "qdesk/week.py"],
      active: "qdesk/week.py",
    });
  });

  it("with no tab left, opens the entry file, else the first file, else nothing", () => {
    expect(reconcileTabs([], "", files, "triage.py")).toEqual({ open: ["triage.py"], active: "triage.py" });
    expect(reconcileTabs([], "", files, "main.rs")).toEqual({ open: ["triage.py"], active: "triage.py" });
    expect(reconcileTabs([], "", [], "triage.py")).toEqual({ open: [], active: "" });
  });
});
