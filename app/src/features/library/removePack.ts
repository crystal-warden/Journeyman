import { invoke } from "@tauri-apps/api/core";
import { forgetRememberedPack, type InstalledPack } from "../../content/packLoader";
import { clearPackFlowPositions } from "../../flows/flowProgress";
import { clearPackQuizSets } from "../../flows/quizSetState";
import { forgetPackPlaces } from "../../portfolio/workingLesson";
import { forgetPackPacing } from "../../utils/timeSeriesPacing";

/**
 * Removing a pack from the Library. The backend deletes the pack's files (`pack/remove.rs`): the pack, the version
 * kept for going back and its toolchain, and with "Also delete my work" the pack's workspace. The learner's progress
 * through the pack lives in the record documents the webview keeps, so those are cleared here, and only when the
 * learner asked for their work to go: lesson positions, completed question sets, reading time and spaced repetition,
 * the working lesson and the furthest page read. The Practice Record and activations are never touched.
 */

/** What `pack_size` reports (`pack::remove::PackSize`). */
export interface PackSize {
  bytes: number;
  work_bytes: number;
  bundled: boolean;
  installed: boolean;
}

/**
 * Why a pack's card offers no Remove button, or null when it may offer one. Mirrors discovery (`mergePackLists`): a
 * pack served from the webview's own `/packs/` was placed there, by the developer in a development build or inside
 * the app by a release build; only a pack served from app data was installed. Of those, the backend knows which are
 * the app's own seeds (`bundled`), which the next launch would install again.
 */
export function notRemovableReason(
  pack: InstalledPack,
  size: PackSize | null,
  dev: boolean = import.meta.env.DEV,
): string | null {
  if (!pack.baseUrl || pack.baseUrl.startsWith("/packs/")) return dev ? "Placed for development" : "Built into the app";
  if (size?.bundled) return "Built into the app";
  return null;
}

/** A byte count as a person reads it: "410 MB", "1.2 GB". */
export function formatBytes(bytes: number): string {
  const units = ["KB", "MB", "GB", "TB"];
  if (bytes < 1024) return bytes === 1 ? "1 byte" : `${bytes} bytes`;
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value < 10 ? value.toFixed(1).replace(/\.0$/, "") : Math.round(value)} ${units[unit]}`;
}

/** Clear the learner's progress through one pack, held in the record documents. */
export function forgetPackProgress(packId: string): void {
  clearPackFlowPositions(packId);
  clearPackQuizSets(packId);
  forgetPackPacing(packId);
  forgetPackPlaces(packId);
}

/** The size of what removing the pack would free, or null outside the app or when it cannot be read. */
export async function readPackSize(packId: string): Promise<PackSize | null> {
  try {
    return await invoke<PackSize>("pack_size", { packId });
  } catch {
    return null;
  }
}

/** Remove a pack, and with `deleteWork` the learner's work and progress for it. Returns the bytes freed. */
export async function removePack(packId: string, deleteWork: boolean): Promise<number> {
  const freed = await invoke<number>("remove_pack", { packId, deleteWork });
  forgetRememberedPack(packId);
  if (deleteWork) forgetPackProgress(packId);
  return freed;
}
