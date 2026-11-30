/** One progress report: bytes downloaded at a moment (ms). */
export interface ProgressSample {
  at: number;
  downloaded: number;
}

/** The window the speed is averaged over: long enough to steady the estimate, short enough to follow a change. */
export const ETA_WINDOW_MS = 10_000;

/** Keep the samples inside the window ending at the newest one. */
export function trimSamples(samples: ProgressSample[]): ProgressSample[] {
  const newest = samples[samples.length - 1];
  return newest ? samples.filter((s) => newest.at - s.at <= ETA_WINDOW_MS) : [];
}

/** Seconds left at the recent average speed, or null while there is too little to go on. */
export function etaSeconds(samples: ProgressSample[], total: number): number | null {
  if (samples.length < 2 || total <= 0) return null;
  const first = samples[0];
  const last = samples[samples.length - 1];
  const elapsed = (last.at - first.at) / 1000;
  const bytes = last.downloaded - first.downloaded;
  if (elapsed < 1 || bytes <= 0) return null;
  return Math.max(0, (total - last.downloaded) / (bytes / elapsed));
}

/** "About 3 minutes left", "About 40 seconds left", "Less than 10 seconds left"; "" while it is unknown. */
export function formatEta(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return "";
  if (seconds < 10) return "Less than 10 seconds left";
  if (seconds < 60) return `About ${Math.round(seconds / 5) * 5} seconds left`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `About ${minutes} ${minutes === 1 ? "minute" : "minutes"} left`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return `About ${hours} h ${rest} min left`;
}
