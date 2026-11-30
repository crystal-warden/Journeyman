import { buildProgressBundle, serializeProgressBundle } from "./bundle";

/**
 * Save the progress bundle as the learner's PRIVATE BACKUP (journeyman-private-backup-<date>.json). One function
 * for every place that offers it: the Practice Record's backup section, File > Save Private Backup, and
 * Settings > Data.
 *
 * Named for what it is, not "progress": it holds far more than the practice record a learner shares (their
 * place in every lesson, the topics they asked the mentor about, the safety guard's log of their mentor
 * messages), and a file called "progress" is exactly what someone would send when asked for their progress.
 */
export async function downloadProgressBundle(): Promise<void> {
  const json = serializeProgressBundle(await buildProgressBundle());
  const url = URL.createObjectURL(new Blob([json], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `journeyman-private-backup-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
}
