/** The details a problem report needs, as plain lines the learner can paste: version, build, computer, pack, lesson. */
export interface ReportContext {
  pack?: { id: string; version?: string };
  chapterId?: string;
  tier?: string;
  storeBuild?: boolean;
}

export function reportDetails(o: ReportContext & { version?: string; firstRun?: unknown }): string {
  const ua = typeof navigator === "undefined" ? "unknown" : navigator.userAgent;
  const lines = [
    `Journeyman ${o.version ?? "(version unknown)"} (${o.storeBuild ? "Mac App Store" : "direct download"} build)`,
    `Computer: ${ua}`,
    `Device tier: ${o.tier ?? "not measured"}`,
    `Pack: ${o.pack ? `${o.pack.id} ${o.pack.version ?? ""}`.trim() : "none open"}`,
    `Lesson: ${o.chapterId ?? "none"}`,
  ];
  // What the device profile made of this computer (src-tauri/src/mentor/first_run.rs): no path and nothing the learner wrote.
  if (o.firstRun) lines.push("Device profile:", JSON.stringify(o.firstRun, null, 2));
  return lines.join("\n");
}
