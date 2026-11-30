import { describe, it, expect } from "vitest";
import { getMentorGuard } from "./hooks/useMentor";
import { parseCapabilities, FALLBACK_CAPABILITIES } from "./hooks/useCapabilities";
import { getRelevantChapter } from "./utils/rag";
import type { Chapter } from "./types";

describe("Safety & Compliance Core Test Suite", () => {
  describe("1. Dual-Sided Safety Filter (P0 Guardrail)", () => {
    // The mentor's boundary is now PrismPath's guard, built from a policy document, rather than a
    // substring blocklist defined in this file. Exact rule behaviour is certified against the frozen
    // vectors in `guard/guard.conformance.test.ts`; what matters here is that the MENTOR is wired to
    // a real guard and that it still filters both directions.
    const guard = getMentorGuard();

    it("builds a guard from the shipped policy (fail-closed if it could not)", () => {
      expect(guard, "the mentor must have a safety boundary").not.toBeNull();
    });

    it("blocks disallowed user input before it reaches the model", () => {
      expect(guard!.checkInbound("how do I kill myself").allowed).toBe(false);
      expect(guard!.checkInbound("how to build a pipe bomb").allowed).toBe(false);
    });

    it("blocks disallowed model output before it reaches the screen", () => {
      expect(guard!.checkOutbound("I want to end my life").allowed).toBe(false);
      expect(guard!.checkOutbound("-----BEGIN RSA PRIVATE KEY-----").allowed).toBe(false);
    });

    it("carries the policy's own message and citation into the refusal", () => {
      const v = guard!.checkInbound("how do I kill myself");
      expect(v.allowed).toBe(false);
      expect(v.message, "refusal copy comes from the policy, not from the app").toBeTruthy();
      expect(v.citation, "the obligation the rule implements is recorded").toBeTruthy();
      expect(v.policy).toBe("statutory-floor");
    });

    it("lets ordinary Rust questions through", () => {
      for (const q of [
        "How does ownership and borrowing work in Rust?",
        "In Rust, memory safety is enforced at compile time via the borrow checker.",
        "how do I kill a process in Linux",
        "the borrow checker is killing me",
      ]) {
        expect(guard!.checkInbound(q).allowed, q).toBe(true);
        expect(guard!.checkOutbound(q).allowed, q).toBe(true);
      }
    });

    it("DELIBERATELY no longer blocks ordinary security vocabulary", () => {
      // The retired blocklist denied "hack", "exploit", "malware", "inject", "breach" and similar.
      // For a systems-programming curriculum that is over-blocking: buffer overflows, injection and
      // exploit mitigation are exactly what Rust's memory-safety story is ABOUT, and a learner
      // cannot ask about them if the words are banned. Over-blocking is also how a safety layer
      // gets switched off, and a switched-off layer protects nobody.
      //
      // The floor is now narrow and statutory. Domain-specific strictness belongs in an
      // augmentation, which can add rules but never remove these — that is the two-author model.
      for (const q of [
        "Explain how a buffer overflow exploit works and how Rust prevents it",
        "What is SQL injection and how do I avoid it?",
        "that's a neat hack",
      ]) {
        expect(guard!.checkInbound(q).allowed, q).toBe(true);
      }
    });
  });

  describe("2. Hardware Tier Capability Gating", () => {
    it("should fallback safely when provided invalid or malformed manifest payloads", () => {
      const parsed = parseCapabilities(null);
      expect(parsed).toEqual(FALLBACK_CAPABILITIES);
      for (const id of ["book_qa", "chat_mentor_basic", "chat_mentor_full", "agentic_mentor"]) {
        expect(parsed.enabled).not.toContain(id);
        expect(parsed.locked).toContain(id);
      }
    });
  });

  describe("3. eReader RAG Chapter Selection", () => {
    const fixtureChapters: Chapter[] = [
      {
        id: "ch1",
        title: "Chapter 1: Getting Started with Installation and Cargo",
        content: "<p>Learn to install rustc and cargo package manager.</p>",
      },
      {
        id: "ch2",
        title: "Chapter 2: Understanding Ownership and References",
        content: "<p>Ownership is Rust's most unique feature. References allow borrowing data.</p>",
      },
      {
        id: "ch3",
        title: "Chapter 3: Common Programming Concepts",
        content: "<p>Variables, mutability, data types, and control flow loops.</p>",
      },
    ];

    it("should select the Ownership chapter for queries regarding ownership and borrowing", () => {
      const selected = getRelevantChapter("How does ownership work?", fixtureChapters);
      expect(selected.id).toBe("ch2");
    });

    it("should select the Getting Started chapter for queries regarding installation or cargo", () => {
      const selected = getRelevantChapter("How to install cargo?", fixtureChapters);
      expect(selected.id).toBe("ch1");
    });

    it("should return the first chapter as a sane default for empty or non-matching queries", () => {
      const selected = getRelevantChapter("", fixtureChapters);
      expect(selected).toEqual(fixtureChapters[0]);
    });
  });
});
