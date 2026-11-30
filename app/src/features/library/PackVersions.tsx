import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { InstalledPack } from "../../content/packLoader";
import { describeCheck, type UpdateCheck } from "./packUpdates";
import { offlineReason } from "../app/workOffline";

/**
 * Updates and going back, for a pack installed in app data (a pack built into the app has neither). Nothing reaches
 * the network until the learner asks: the check reads the pack's own update address, and an update installs through
 * the same signed path as any pack, keeping the version it replaces so the learner can go back to it.
 */
export function PackVersions({ pack, onChanged }: { pack: InstalledPack; onChanged: () => void }) {
  const [check, setCheck] = useState<UpdateCheck | null>(null);
  const [previous, setPrevious] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  // Going back asks once, in place: the button becomes a question with Yes and Cancel.
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    let live = true;
    invoke<string | null>("previous_pack_version", { packId: pack.id })
      .then((v) => live && setPrevious(v))
      .catch(() => live && setPrevious(null));
    return () => {
      live = false;
    };
  }, [pack.id, pack.version]);

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
    } finally {
      setBusy(false);
    }
  };

  const checkNow = () =>
    run(async () => {
      setNote("Checking for updates…");
      try {
        const found = await invoke<UpdateCheck>("check_pack_update", { packId: pack.id });
        setCheck(found);
        setNote(describeCheck(found));
      } catch (e) {
        console.warn(`[pack] update check for ${pack.id}: ${String(e)}`);
        // Work offline refuses the check before it starts (offline.rs): that reason, not "could not reach".
        setNote(
          offlineReason(e) ??
            "Could not reach the update address. Your installed pack keeps working offline, so try again when you are online.",
        );
      }
    });

  const installNow = () =>
    run(async () => {
      setNote(`Installing version ${check?.available}…`);
      try {
        const version = await invoke<string>("install_pack_update", { packId: pack.id });
        setCheck(null);
        setNote(`Version ${version} is installed. Your progress and your files are kept.`);
        onChanged();
      } catch (e) {
        setNote(`The update was not installed, and the pack you have is unchanged. ${String(e)}`);
      }
    });

  const goBack = () =>
    run(async () => {
      setConfirming(false);
      try {
        const version = await invoke<string>("rollback_pack", { packId: pack.id });
        setCheck(null);
        setNote(`${pack.name} is back on version ${version}.`);
        onChanged();
      } catch (e) {
        setNote(`Could not go back. ${String(e)}`);
      }
    });

  return (
    <div className="library-card-versions" data-qa={`pack-versions-${pack.id}`}>
      <div className="library-card-version-actions">
        <button
          type="button"
          className="btn btn-secondary"
          disabled={busy}
          onClick={() => void checkNow()}
          data-qa={`check-update-${pack.id}`}
        >
          Check for updates
        </button>
        {check?.status === "available" && (
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy}
            onClick={() => void installNow()}
            data-qa={`install-update-${pack.id}`}
          >
            Install version {check.available}
          </button>
        )}
        {previous && !confirming && (
          <button
            type="button"
            className="btn btn-secondary"
            disabled={busy}
            onClick={() => setConfirming(true)}
            data-qa={`rollback-${pack.id}`}
          >
            Go back to version {previous}
          </button>
        )}
      </div>
      {previous && confirming && (
        <div className="library-card-version-actions" role="group" aria-label={`Go back to version ${previous}`}>
          <span className="settings-hint">
            Go back to version {previous}? You can return to {pack.version ?? "this version"} the same way.
          </span>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy}
            onClick={() => void goBack()}
            data-qa={`rollback-yes-${pack.id}`}
          >
            Yes, go back
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            disabled={busy}
            onClick={() => setConfirming(false)}
            data-qa={`rollback-cancel-${pack.id}`}
          >
            Cancel
          </button>
        </div>
      )}
      <p role="status" className="settings-hint">
        {note}
      </p>
    </div>
  );
}
