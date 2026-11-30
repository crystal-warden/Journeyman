import { appendSession, type SessionRecord, type WorkEvent } from "./chain";

/**
 * The session's accumulation-and-flush core, extracted from `useStudySession` so the flush
 * behavior is TESTABLE. The hook is a thin React binding (refs + effect); this class owns the
 * semantics: events accumulate, a flush drains them into ONE chained record stamped with the
 * chapter and flow identity handed to it at flush time, and an empty session never writes —
 * an empty record would assert presence, exactly the unwitnessed claim the ledger refuses.
 *
 * Flush-on-context-change (the learner switches chapter or flow) and flush-on-unload both go
 * through `flush`, so what the tests prove is what every path does.
 */
export class SessionAccumulator {
  private events: WorkEvent[] = [];
  private started: number | null = null;

  record(event: Omit<WorkEvent, "t"> & { t?: number }): void {
    const t = event.t ?? Date.now();
    if (this.started === null) this.started = t;
    this.events.push({ ...event, t } as WorkEvent);
  }

  get pending(): number {
    return this.events.length;
  }

  /**
   * Drain everything recorded so far into one chained session record. Returns null (and writes
   * nothing) when nothing was recorded. The accumulator is drained before the append, so a flush
   * racing a flush cannot double-write the same events; a failed append puts them back.
   */
  async flush(chapterId: string, flowHash: string): Promise<SessionRecord | null> {
    if (!this.events.length || this.started === null) return null;
    const events = this.events;
    const started = this.started;
    this.events = [];
    this.started = null;
    try {
      return await appendSession({
        started,
        ended: events[events.length - 1].t,
        chapterId,
        flowHash,
        events,
      });
    } catch (e) {
      // The backend refused or could not be reached: keep the events for the next flush rather
      // than lose the work. They go back in front of anything recorded since.
      console.error("practice session not recorded:", e);
      this.events = [...events, ...this.events];
      this.started = started;
      return null;
    }
  }
}
