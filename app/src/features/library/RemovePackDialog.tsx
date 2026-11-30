import { useState } from "react";
import type { InstalledPack } from "../../content/packLoader";
import { useDialogFocus } from "../app/useDialogFocus";
import { formatBytes } from "./removePack";

/**
 * Library > Remove…: what removing a pack deletes and what it keeps, asked once. Cancel has the focus when it opens,
 * so Enter or Space never removes a pack by accident, and Escape cancels. Deleting the learner's work is a separate,
 * unticked choice. Mounted only while shown, so the focus hook runs once per opening.
 */
export function RemovePackDialog({
  pack,
  bytes,
  onCancel,
  onRemove,
}: {
  pack: InstalledPack;
  /** What removing it frees, or null when the size could not be read. */
  bytes: number | null;
  onCancel: () => void;
  /** Removes the pack; a rejection is shown in the dialog, which stays open. */
  onRemove: (deleteWork: boolean) => Promise<void>;
}) {
  const [deleteWork, setDeleteWork] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ref = useDialogFocus(() => {
    if (!busy) onCancel();
  }, "[data-remove-cancel]");
  const titleId = `remove-pack-title-${pack.id}`;
  const bodyId = `remove-pack-body-${pack.id}`;
  const size = bytes === null ? "" : ` (${formatBytes(bytes)})`;

  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      await onRemove(deleteWork);
    } catch (e) {
      setError(`${pack.name} was not removed. ${String(e)}`);
      setBusy(false);
    }
  };

  return (
    <div
      ref={ref}
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      data-qa={`remove-pack-dialog-${pack.id}`}
    >
      <div className="modal-content">
        <div className="modal-header">
          <h2 id={titleId} style={{ margin: 0, font: "inherit" }}>
            Remove {pack.name}
          </h2>
        </div>
        <div className="modal-body">
          <div id={bodyId}>
            <p style={{ marginBottom: "12px" }}>
              Removes {pack.name}
              {size}: its reading, lessons, study material and toolchain.
            </p>
            <p style={{ marginBottom: "12px" }}>Your Practice Record is kept.</p>
            <p style={{ marginBottom: "12px" }}>You can install it again from its file.</p>
          </div>
          <label
            htmlFor={`remove-pack-work-${pack.id}`}
            style={{ display: "flex", gap: "8px", alignItems: "flex-start" }}
          >
            <input
              id={`remove-pack-work-${pack.id}`}
              type="checkbox"
              checked={deleteWork}
              disabled={busy}
              onChange={(e) => setDeleteWork(e.target.checked)}
              data-qa={`remove-pack-work-${pack.id}`}
            />
            <span>Also delete my work and progress for this pack</span>
          </label>
          {error && (
            <p role="alert" style={{ marginTop: "12px", color: "var(--warning-color)" }}>
              {error}
            </p>
          )}
        </div>
        <div className="modal-footer">
          <button type="button" className="btn" data-remove-cancel="" disabled={busy} onClick={onCancel}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-danger"
            disabled={busy}
            onClick={() => void remove()}
            data-qa={`remove-pack-confirm-${pack.id}`}
          >
            {busy ? "Removing…" : "Remove"}
          </button>
        </div>
      </div>
    </div>
  );
}
