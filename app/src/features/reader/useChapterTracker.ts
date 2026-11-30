import { useEffect, useRef } from "react";
import { logReadingTime } from "../../utils/timeSeriesPacing";

interface UseChapterTrackerProps {
  activeChapterId?: string;
  isReaderTabActive: boolean;
}

/** No keyboard, pointer, or scroll input for this long and the reader is not being read. */
export const IDLE_AFTER_MS = 2 * 60 * 1000;
/** Reading time is saved this often (and on leaving the chapter), not every few seconds. */
export const FLUSH_EVERY_SECONDS = 60;

/**
 * Counts active reading time per chapter. A second counts only while the window is in front and someone has used
 * the keyboard, pointer, or scroll wheel within IDLE_AFTER_MS. Until 2026-10-12 an open window counted around the
 * clock and saved every 5 seconds, which inflated the pacing data and filled the disk over a weekend (see
 * compactReadingEvents).
 */
export function useChapterTracker({ activeChapterId, isReaderTabActive }: UseChapterTrackerProps) {
  const accumulatedSecondsRef = useRef(0);
  // 0 until the first input; set on mount so the reader counts from the moment it opens.
  const lastInputAtRef = useRef(0);

  useEffect(() => {
    lastInputAtRef.current = Date.now();
    const markActive = () => {
      lastInputAtRef.current = Date.now();
    };
    const events = ["keydown", "pointerdown", "pointermove", "wheel", "scroll"] as const;
    for (const e of events) window.addEventListener(e, markActive, { passive: true, capture: true });
    return () => {
      for (const e of events) window.removeEventListener(e, markActive, { capture: true });
    };
  }, []);

  useEffect(() => {
    if (!activeChapterId || !isReaderTabActive) return;

    const interval = setInterval(() => {
      const present = !document.hidden && document.hasFocus() && Date.now() - lastInputAtRef.current < IDLE_AFTER_MS;
      if (!present) return;
      accumulatedSecondsRef.current += 1;
      if (accumulatedSecondsRef.current >= FLUSH_EVERY_SECONDS) {
        logReadingTime(activeChapterId, accumulatedSecondsRef.current);
        accumulatedSecondsRef.current = 0;
      }
    }, 1000);

    return () => {
      clearInterval(interval);
      if (accumulatedSecondsRef.current > 0) {
        logReadingTime(activeChapterId, accumulatedSecondsRef.current);
        accumulatedSecondsRef.current = 0;
      }
    };
  }, [activeChapterId, isReaderTabActive]);
}
