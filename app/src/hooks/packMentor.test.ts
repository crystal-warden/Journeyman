import { describe, expect, it } from "vitest";
import { NO_MENTOR_REASON, withPackMentor, type CapabilitiesManifest } from "./useCapabilities";

// A device that runs everything, as the resolver reports it.
const full: CapabilitiesManifest = {
  enabled: [
    "book_reader",
    "terminal",
    "book_qa",
    "fim_autocomplete",
    "chat_mentor_basic",
    "chat_mentor_full",
    "code_review",
    "agentic_mentor",
  ],
  locked: [],
  tier: "full",
  capabilities: [
    { id: "terminal", enabled: true, reason: "always available" },
    { id: "chat_mentor_basic", enabled: true, reason: "ok" },
  ],
};

describe("the capabilities for the open pack", () => {
  it("are the device's own when the pack has a mentor", () => {
    expect(withPackMentor(full, true)).toBe(full);
  });

  it("lock everything that needs the model in an edition without a mentor, and keep the rest", () => {
    const r = withPackMentor(full, false);
    for (const id of [
      "book_qa",
      "fim_autocomplete",
      "chat_mentor_basic",
      "chat_mentor_full",
      "code_review",
      "agentic_mentor",
    ]) {
      expect(r.enabled).not.toContain(id);
      expect(r.locked).toContain(id);
    }
    expect(r.enabled).toContain("book_reader");
    expect(r.enabled).toContain("terminal");
    expect(r.locked).not.toContain("terminal");
    expect(r.tier).toBe("full");
    const reason = (id: string) => r.capabilities?.find((c) => c.id === id);
    expect(reason("chat_mentor_basic")).toMatchObject({ enabled: false, reason: NO_MENTOR_REASON });
    expect(reason("terminal")).toMatchObject({ enabled: true });
  });

  it("do not list a locked capability twice when the device had locked it already", () => {
    const floor: CapabilitiesManifest = { enabled: ["terminal"], locked: ["chat_mentor_basic", "book_qa"] };
    const r = withPackMentor(floor, false);
    expect(r.locked.filter((id) => id === "chat_mentor_basic")).toHaveLength(1);
  });
});
