// Readiness instrumentation for acceptance runs of a lesson.
//
// Turns the eyeballed numbers into captured ones, without a heavyweight profiler. It watches the
// three things a machine measures better than a person — editor typing latency, mentor time-to-first-
// token / throughput, and (via the backend) resident memory + storage footprint — accumulates them
// across a run, and writes a filled profile to a file on demand. Everything else in an acceptance run
// (keyboard traversal, screen-reader conveyance, felt judgment) stays human, by design.
//
// Usage during a walkthrough: press Ctrl+Alt+R (Cmd+Alt+R on macOS) at the end to snapshot resources
// and write the profile; a toast shows the path. Nothing here changes product behaviour — it only
// observes — so it is safe to leave enabled during measurement builds.

import { invoke } from "@tauri-apps/api/core";

const isTauri =
  typeof window !== "undefined" &&
  (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ !== undefined;

function summarize(xs: number[]): Record<string, number> | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const at = (q: number) => s[Math.min(s.length - 1, Math.floor(q * s.length))];
  const round = (v: number) => Math.round(v * 10) / 10;
  return {
    n: s.length,
    min: round(s[0]),
    median: round(at(0.5)),
    p95: round(at(0.95)),
    max: round(s[s.length - 1]),
  };
}

class Readiness {
  private typing: number[] = [];
  private typingDuringGen: number[] = []; // keydowns landing WHILE the mentor generates
  private nav: number[] = [];
  private mentorResponses: number[] = []; // full request->answer latency, ms (non-streaming endpoint)
  private mentorTokPerSec: number[] = [];
  private guardInbound: number[] = []; // the input safety-guard embed, ms
  private guardOutbound: number[] = []; // the output safety-guard embed of the finished answer, ms
  private generating = false; // true between the fetch start and the answer landing
  private cleanup: Array<() => void> = [];

  /** keydown -> next paint, for events inside the editor. A proxy for "does typing feel instant". */
  private installTypingProbe() {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (!t || !t.closest?.(".cm-editor")) return;
      const t0 = performance.now();
      const wasGenerating = this.generating;
      requestAnimationFrame(() => {
        const dt = performance.now() - t0;
        // Guard against tab-away/background frames skewing the tail.
        if (dt >= 0 && dt < 2000) {
          this.typing.push(dt);
          // The acid test: does the editor stay smooth WHILE the mentor is working? Bucket samples
          // that landed during generation separately so a stutter there is visible, not averaged out.
          if (wasGenerating) this.typingDuringGen.push(dt);
        }
      });
    };
    document.addEventListener("keydown", onKey, { capture: true });
    this.cleanup.push(() => document.removeEventListener("keydown", onKey, { capture: true } as EventListenerOptions));
  }

  /** Chapter navigation latency: call mark() on the click, the collector records to next paint. */
  markNav() {
    const t0 = performance.now();
    requestAnimationFrame(() => this.nav.push(performance.now() - t0));
  }

  /**
   * Record one mentor exchange. The mentor endpoint is NON-streaming — the shell awaits the whole
   * JSON response — so there is no separate time-to-first-token to observe; the honest number is the
   * full request→answer latency. tokens/sec is derived from that latency and an approximate token
   * count (chars/4). Call once, after the answer arrives, passing the perf timestamp taken just
   * before the fetch and the returned message text.
   */
  mentorExchange(startPerfMs: number, message: string) {
    this.generating = false;
    const latency = performance.now() - startPerfMs;
    if (latency <= 0) return;
    this.mentorResponses.push(latency);
    const tokens = Math.max(1, Math.round((message?.length ?? 0) / 4));
    this.mentorTokPerSec.push(tokens / (latency / 1000));
    // The first answer of the launch goes into the first-run record (its Rust side keeps only the first).
    if (isTauri && this.mentorTokPerSec.length === 1) {
      invoke("record_first_answer_speed", { tokensPerSecond: tokens / (latency / 1000) }).catch(() => undefined);
    }
  }

  /** Mark the model-generation window open — called just before the fetch, closed by mentorExchange.
   *  Lets the typing probe tell "typing while idle" from "typing while the mentor works". */
  mentorGenerationStarted() {
    this.generating = true;
  }

  /**
   * Record a safety-guard embed phase. The answer is BATCHED behind the output guard by design, so
   * "outbound" is the time the finished response spends being embedded before it reaches the screen —
   * the most likely spot for the end-of-answer blip, isolated here from the generation latency.
   */
  mentorGuardPhase(phase: "inbound" | "outbound", ms: number) {
    if (ms < 0) return;
    (phase === "inbound" ? this.guardInbound : this.guardOutbound).push(ms);
  }

  /** Snapshot resources + serving model, assemble the profile, write it to a file, return path. */
  async exportProfile(): Promise<string> {
    if (!isTauri) {
      console.warn("[readiness] no backend (browser preview) — profile not written");
      return "";
    }
    const [snap, model] = await Promise.all([
      invoke<{
        app_rss_mb: number;
        sidecar_rss_mb: number | null;
        app_data_mb: number;
        sidecar_running: boolean;
      }>("readiness_snapshot"),
      invoke<string | null>("serving_model").catch(() => null),
    ]);
    const profile = {
      captured_at: new Date().toISOString(),
      benchmark_version: "v0",
      model: model ?? "none (deterministic only)",
      responsiveness: {
        typing_ms: summarize(this.typing),
        // Typing latency for the keystrokes that landed while the mentor was generating — the acid
        // test that background model work never stutters the editor. null when nobody typed then.
        typing_during_generation_ms: summarize(this.typingDuringGen),
        chapter_nav_ms: summarize(this.nav),
        // Non-streaming endpoint: this is full request->answer latency, not true TTFT. tok/s is
        // derived (chars/4 over that latency), so it is an estimate, not a decode-rate measurement.
        mentor_response_ms: summarize(this.mentorResponses),
        mentor_tok_per_sec_est: summarize(this.mentorTokPerSec),
        // The safety-guard embeds, isolated from generation. Outbound is the finished answer being
        // checked before it reaches the screen — the batched-by-design tail latency to watch.
        mentor_guard_inbound_ms: summarize(this.guardInbound),
        mentor_guard_outbound_ms: summarize(this.guardOutbound),
      },
      resources: {
        app_rss_mb: snap.app_rss_mb,
        sidecar_rss_mb: snap.sidecar_rss_mb,
        total_rss_mb: snap.app_rss_mb + (snap.sidecar_rss_mb ?? 0),
        app_data_mb: snap.app_data_mb,
      },
      note: "Raw capture — no thresholds. Fill keyboard/screen-reader and felt judgment by hand.",
    };
    const path = await invoke<string>("write_readiness_profile", {
      json: JSON.stringify(profile, null, 2),
    });
    return path;
  }

  private toast(text: string) {
    const el = document.createElement("div");
    el.textContent = text;
    el.setAttribute("role", "status");
    Object.assign(el.style, {
      position: "fixed",
      bottom: "16px",
      left: "50%",
      transform: "translateX(-50%)",
      zIndex: "9999",
      maxWidth: "80vw",
      padding: "8px 14px",
      borderRadius: "8px",
      background: "var(--tooltip-bg)",
      color: "var(--tooltip-text)",
      fontSize: "0.8rem",
      fontFamily: "system-ui, sans-serif",
      boxShadow: "var(--shadow-md)",
      pointerEvents: "none",
    } as CSSStyleDeclaration);
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 6000);
  }

  install() {
    this.installTypingProbe();
    const onShortcut = (e: KeyboardEvent) => {
      // Ctrl+Alt+R (or Cmd+Alt+R): write the readiness profile.
      // Match on e.code, not e.key: on macOS, holding Option composes the character, so Option+R
      // arrives as e.key === "®" and an e.key === "r" test never fires. e.code is the physical key,
      // unaffected by modifiers or layout.
      if ((e.ctrlKey || e.metaKey) && e.altKey && e.code === "KeyR") {
        e.preventDefault();
        this.exportProfile()
          .then((path) => this.toast(path ? `Readiness profile written: ${path}` : "Readiness: no backend (preview)"))
          .catch((err) => this.toast(`Readiness export failed: ${String(err)}`));
      }
    };
    document.addEventListener("keydown", onShortcut);
    this.cleanup.push(() => document.removeEventListener("keydown", onShortcut));
    return () => {
      this.cleanup.forEach((fn) => fn());
      this.cleanup = [];
    };
  }
}

/** The process-wide collector. Instrumentation points import this singleton. */
export const readiness = new Readiness();
