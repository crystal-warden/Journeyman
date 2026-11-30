import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useDialogFocus } from "./useDialogFocus";

// Mounted only while shown, so the focus hook runs once per opening.
export function DeleteDataModal(props: Omit<React.ComponentProps<typeof DeleteDataDialog>, "dataFolder">) {
  const [dataFolder, setDataFolder] = useState<string | null>(null);
  useEffect(() => {
    if (!props.show) return;
    // The folder that keeps what this deletion leaves, named exactly (no Tauri backend in a browser preview: unnamed).
    invoke<string>("app_data_folder").then(setDataFolder, () => setDataFolder(null));
  }, [props.show]);
  return props.show ? <DeleteDataDialog {...props} dataFolder={dataFolder} /> : null;
}

export function DeleteDataDialog({
  onClose,
  onConfirmPurge,
  dataFolder,
}: {
  show: boolean;
  onClose: () => void;
  onConfirmPurge: () => void;
  /** Where installed packs, toolchains and the mentor model are kept, or null when it cannot be read. */
  dataFolder: string | null;
}) {
  const ref = useDialogFocus(onClose);
  return (
    <div ref={ref} className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="modal-del-title">
      <div className="modal-content">
        <div className="modal-header">
          <span id="modal-del-title">Delete My Data</span>
          <button
            className="btn btn-icon-only"
            onClick={onClose}
            aria-label="Close dialog"
            style={{
              border: "none",
              background: "none",
              fontSize: "1.2rem",
              cursor: "pointer",
            }}
          >
            ✕
          </button>
        </div>
        <div className="modal-body">
          <p style={{ marginBottom: "12px" }}>
            This deletes, from this computer, your code in every pack&apos;s workspace, your Practice Record, your
            progress through the lessons, your settings (Network connection and the mentor model you chose among them),
            what Journeyman recorded about this computer (its first-run reports and readiness profiles), the log of the
            mentor&apos;s answers, the crash reports and the app&apos;s log. Installed packs stay installed.
          </p>
          <p style={{ marginBottom: "12px", fontSize: "0.85rem" }}>
            Journeyman keeps your work only on this computer, so there is no other copy to delete, and nothing can be
            recovered afterward.
          </p>
          <p style={{ marginBottom: "12px", fontSize: "0.85rem" }}>
            Installed packs, their toolchains and the mentor model stay, in Journeyman&apos;s data folder
            {dataFolder ? (
              <>
                , <code style={{ wordBreak: "break-all" }}>{dataFolder}</code>
              </>
            ) : (
              " on this computer"
            )}
            . Deleting that folder removes them. On Windows, the uninstaller that comes with the setup program offers to
            delete it as well. Removing the app on macOS or Linux leaves it in place. Help &gt; Uninstalling Journeyman
            explains how to remove everything, on each kind of computer.
          </p>
          <p>
            <strong>This cannot be undone.</strong>
          </p>
        </div>
        <div className="modal-footer">
          <button className="btn" onClick={onClose} aria-label="Cancel deletion">
            Cancel
          </button>
          <button className="btn btn-danger" onClick={onConfirmPurge}>
            Delete My Data
          </button>
        </div>
      </div>
    </div>
  );
}
