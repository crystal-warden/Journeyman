import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { offlineReason } from "./workOffline";

/** What the direct build's updater offers (src-tauri/src/updater.rs, UpdateOffer). */
interface UpdateOffer {
  version: string;
  current_version: string;
  notes?: string | null;
}

type CheckState =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "offer"; offer: UpdateOffer }
  | { kind: "current" }
  | { kind: "installing"; offer: UpdateOffer }
  | { kind: "failed"; message: string }
  // Work offline is on (offline.rs): the reason is said as it is, not as a failure.
  | { kind: "offline"; message: string };

/** The state a refused or failed check or install ends in. */
function failure(e: unknown, prefix: string): CheckState {
  const offline = offlineReason(e);
  return offline ? { kind: "offline", message: offline } : { kind: "failed", message: `${prefix}${String(e)}` };
}

/**
 * Updates when the learner asks, never on their own: Help > Check for Updates bumps `request`,
 * which makes the one check (updater.rs `update_check`); the app does not go online at start. A newer version is
 * offered and installs only on the click (`update_install`, after checking its signature). The store build has no
 * menu item and no updater, so this never shows there.
 */
export function UpdateNotice({ request }: { request: number }) {
  // The outcome of the check made for request number `for`; a newer request than that is a check in progress.
  const [result, setResult] = useState<{ for: number; state: CheckState }>({ for: 0, state: { kind: "idle" } });
  useEffect(() => {
    if (request === 0) return;
    let live = true;
    invoke<UpdateOffer | null>("update_check")
      .then(
        (offer) => live && setResult({ for: request, state: offer ? { kind: "offer", offer } : { kind: "current" } }),
      )
      .catch((e: unknown) => live && setResult({ for: request, state: failure(e, "") }));
    return () => {
      live = false;
    };
  }, [request]);
  const state: CheckState = request > result.for ? { kind: "checking" } : result.state;
  const setState = (next: CheckState) => setResult({ for: request, state: next });

  if (state.kind === "idle") return null;
  const install = async (offer: UpdateOffer) => {
    setState({ kind: "installing", offer });
    try {
      await invoke("update_install"); // restarts the app when it succeeds
    } catch (e) {
      setState(failure(e, "The update did not install: "));
    }
  };
  const close = () => setState({ kind: "idle" });
  return (
    <div className="update-notice" role="status" data-qa="update-notice">
      <span>
        {state.kind === "checking" && "Checking for a newer version of Journeyman…"}
        {state.kind === "current" && "You have the latest version of Journeyman."}
        {state.kind === "offer" &&
          `Journeyman ${state.offer.version} is available (you have ${state.offer.current_version}).`}
        {state.kind === "installing" &&
          `Installing Journeyman ${state.offer.version}; the app restarts when it is done.`}
        {state.kind === "failed" && `Could not check for updates. ${state.message}`}
        {state.kind === "offline" && state.message}
      </span>
      {state.kind !== "installing" && state.kind !== "checking" && (
        <span className="update-actions">
          {state.kind === "offer" && (
            <button type="button" className="btn btn-primary" onClick={() => void install(state.offer)}>
              Install and restart
            </button>
          )}
          <button type="button" className="btn" onClick={close}>
            {state.kind === "offer" ? "Later" : "Close"}
          </button>
        </span>
      )}
    </div>
  );
}
