import { useCallback, useEffect, useRef } from "react";
import { SessionAccumulator } from "./sessionAccumulator";
import type { WorkEvent } from "./chain";

/**
 * Accumulates observed work into a session, and commits it to the ledger.
 *
 * Events are recorded when the app *observes* something — a compile finishing, a quiz being graded,
 * a lesson step advancing. Nothing here records an assertion by the learner, because a claim is not
 * evidence and the whole value of the ledger is that its contents were witnessed by the tool.
 *
 * A session is committed when it ends (page unload), when the learner asks — or when the CONTEXT
 * changes: `commit` is recreated when chapterId/flowHash change, the effect below re-runs, and its
 * cleanup flushes the pending events under the OLD identity. The semantics live in
 * `SessionAccumulator` (tested directly); this hook is the React binding that decides WHEN.
 *
 * Session *duration* is simply first-event to last-event: no idle detection, deliberately. Someone
 * who leaves the app open overnight and answers one question has answered one question, and the
 * work counts say so without the app watching them to prove it.
 */
export function useStudySession(chapterId: string, flowHash: string) {
  const accumulator = useRef(new SessionAccumulator());

  const record = useCallback((event: Omit<WorkEvent, "t"> & { t?: number }) => {
    accumulator.current.record(event);
  }, []);

  const commit = useCallback(() => accumulator.current.flush(chapterId, flowHash), [chapterId, flowHash]);

  // Commit on unload so a closed tab does not silently discard the session's work — and on
  // dependency change (cleanup runs with the OLD closure), so work done under one chapter/flow
  // is never stamped with the next one's identity.
  useEffect(() => {
    const onLeave = () => void commit();
    window.addEventListener("beforeunload", onLeave);
    return () => {
      window.removeEventListener("beforeunload", onLeave);
      void commit();
    };
  }, [commit]);

  return { record, commit };
}
