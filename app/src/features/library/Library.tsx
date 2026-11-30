import { useEffect, useState } from "react";
import { weeklyRhythm } from "../../utils/activeDays";
import { invoke } from "@tauri-apps/api/core";
import type { InstalledPack } from "../../content/packLoader";
import { HostModeNotice } from "../terminal/HostModeNotice";
import { readFlowProgress } from "../../flows/flowProgress";
import { computePackProgress, readQuizSetCompleteFromStorage } from "../../utils/libraryProgress";
import { useDialogFocus } from "../app/useDialogFocus";
import { PackInstallModal, type ActivationRecord } from "./PackInstallModal";
import { PackVersions } from "./PackVersions";
import { RemovePackDialog } from "./RemovePackDialog";
import { formatBytes, notRemovableReason, readPackSize, removePack, type PackSize } from "./removePack";

export interface LibraryProps {
  installedPacks: InstalledPack[];
  currentPackId: string | null;
  onSelectPack: (packId: string) => void;
  onClose?: () => void;
  canClose?: boolean;
  /** The Mac App Store build: no Gumroad activation (purchases go through Apple). */
  storeBuild?: boolean;
  /** This build has the paid pack code. Without it the Library reads no activation and shows no license line. */
  paidPacks?: boolean;
  /** Open with the Install Pack dialog showing (File > Install Pack from File). */
  startWithInstall?: boolean;
  /** A pack was updated or went back a version: list and load the packs again. */
  onPacksChanged?: () => void;
  /**
   * Close the open pack before it is removed (stop what runs in it, save and leave its workspace). Resolves false
   * when the learner chose to keep it open.
   */
  onCloseOpenPack?: () => Promise<boolean>;
  /** A removal ran (it may have failed part way): list the packs again, and with none open when it was the open one. */
  onPackRemoved?: (packId: string, wasOpen: boolean) => void;
}

interface PackCardProps {
  pack: InstalledPack;
  isCurrent: boolean;
  activation: ActivationRecord | null;
  flowProgress: ReturnType<typeof readFlowProgress>;
  quizSets: ReturnType<typeof readQuizSetCompleteFromStorage>;
  onSelectPack: (packId: string) => void;
  onPacksChanged?: () => void;
  /** Offered only where removal is wired (the app); absent, the card shows no Remove button. */
  onRemove?: (pack: InstalledPack, size: PackSize | null) => void;
}

/** What removing an installed pack would free, read for its card; nothing for a pack placed in `/packs/`. */
function usePackSize(pack: InstalledPack, enabled: boolean) {
  const [size, setSize] = useState<PackSize | null>(null);
  const placed = !pack.baseUrl || pack.baseUrl.startsWith("/packs/");
  useEffect(() => {
    if (!enabled || placed) return;
    let live = true;
    void readPackSize(pack.id).then((s) => live && setSize(s));
    return () => {
      live = false;
    };
  }, [pack.id, pack.version, placed, enabled]);
  return size;
}

function PackRemoval({ pack, onRemove }: { pack: InstalledPack; onRemove?: PackCardProps["onRemove"] }) {
  const size = usePackSize(pack, Boolean(onRemove));
  if (!onRemove) return null;
  const reason = notRemovableReason(pack, size);
  if (reason) {
    return (
      <span className="library-meta-tag" data-qa={`pack-origin-${pack.id}`}>
        {reason}
      </span>
    );
  }
  return (
    <button
      type="button"
      className="btn btn-secondary"
      data-qa={`remove-pack-${pack.id}`}
      onClick={() => onRemove(pack, size)}
      aria-label={`Remove ${pack.name}…`}
    >
      Remove…
    </button>
  );
}

interface ProgressProps {
  progress: ReturnType<typeof computePackProgress>;
}

function LibraryCardProgress({ progress }: ProgressProps) {
  const pct = Math.min(100, Math.round((progress.completed / progress.total) * 100));
  return (
    <div className="library-card-progress">
      <div className="progress-label">
        <span>
          {progress.completed} of {progress.total} completed
        </span>
      </div>
      {progress.total > 0 && (
        <div className="progress-bar-bg">
          <div className="progress-bar-fill" style={{ width: `${pct}%` }} />
        </div>
      )}
    </div>
  );
}

function LibraryPackCard({
  pack,
  isCurrent,
  activation,
  flowProgress,
  quizSets,
  onSelectPack,
  onPacksChanged,
  onRemove,
}: PackCardProps) {
  const totalLessons = pack.lessons ?? pack.chapters ?? 0;
  const progress = computePackProgress(pack.id, totalLessons, flowProgress, quizSets);
  const buttonText = progress.hasProgress ? "Continue" : "Open";

  return (
    <div className={`library-card${isCurrent ? " is-current" : ""}`} data-qa={`pack-card-${pack.id}`}>
      <div className="library-card-header">
        <h3 className="library-card-title">{pack.name}</h3>
        {isCurrent && <span className="library-badge current-badge">Open now</span>}
      </div>

      {pack.description && <p className="library-card-desc">{pack.description}</p>}

      <div className="library-card-meta">
        {pack.version && <span className="library-meta-tag">v{pack.version}</span>}
        {totalLessons > 0 && (
          <span className="library-meta-tag">
            {totalLessons} {pack.lessons ? "lessons" : "chapters"}
          </span>
        )}
        {pack.toolchain && <span className="library-meta-tag toolchain-tag">{pack.toolchain}</span>}
        {pack.sandbox && pack.toolchain !== "none" && (
          <span className="library-meta-tag" data-qa={`pack-sandbox-${pack.id}`}>
            {pack.sandbox === "host" ? "No sandbox" : "Sandboxed"}
          </span>
        )}
      </div>
      {pack.sandbox === "host" && <HostModeNotice className="library-card-desc host-mode-notice" />}

      {activation && (
        <div style={{ fontSize: "0.8rem", color: "var(--accent-color, #00c8ff)", marginTop: "4px" }}>
          Licensed to {activation.purchase_email}
        </div>
      )}

      <LibraryCardProgress progress={progress} />

      {/* Only a pack installed in app data can be updated or go back; one built into the app is served from /packs/. */}
      {pack.baseUrl && !pack.baseUrl.startsWith("/packs/") && onPacksChanged && (
        <PackVersions pack={pack} onChanged={onPacksChanged} />
      )}

      <div className="library-card-footer">
        <PackRemoval pack={pack} onRemove={onRemove} />
        <button
          className={`btn ${isCurrent ? "btn-secondary" : "btn-primary"}`}
          data-qa={`open-pack-${pack.id}`}
          onClick={() => onSelectPack(pack.id)}
          aria-label={`${buttonText} ${pack.name}`}
        >
          {buttonText}
        </button>
      </div>
    </div>
  );
}

function useLibraryActivations(installedPacks: InstalledPack[], storeBuild: boolean, paidPacks: boolean) {
  const [activations, setActivations] = useState<Record<string, ActivationRecord | null>>({});

  useEffect(() => {
    // The store build has no Gumroad activation records (or the command that reads them), and neither has a build
    // without paid packs.
    if (installedPacks.length === 0 || storeBuild || !paidPacks) return;

    const loadActivations = async () => {
      const records: Record<string, ActivationRecord | null> = {};
      for (const pack of installedPacks) {
        try {
          const rec = await invoke<ActivationRecord | null>("get_pack_activation", {
            packId: pack.id,
          });
          records[pack.id] = rec;
        } catch {
          records[pack.id] = null;
        }
      }
      setActivations(records);
    };
    loadActivations();
  }, [installedPacks, storeBuild, paidPacks]);

  return activations;
}

function LibraryHeader({
  onOpenInstallModal,
  onClose,
  canClose,
}: {
  onOpenInstallModal: () => void;
  onClose?: () => void;
  canClose: boolean;
}) {
  return (
    <div className="modal-header library-header">
      <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
        <span aria-hidden="true" style={{ fontSize: "1.3rem" }}>
          📚
        </span>
        {/* The dialog's heading, one level above the pack cards' h3; it inherits the look the span had. */}
        <h2 style={{ margin: 0, font: "inherit" }}>Library</h2>
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
        <button
          className="btn btn-secondary"
          onClick={onOpenInstallModal}
          style={{ fontSize: "0.85rem", padding: "4px 10px" }}
        >
          Install a pack from a file...
        </button>
        {canClose && onClose && (
          <button
            className="btn btn-icon-only"
            onClick={onClose}
            aria-label="Close Library"
            style={{
              border: "none",
              background: "none",
              fontSize: "1.2rem",
              cursor: "pointer",
            }}
          >
            ✕
          </button>
        )}
      </div>
    </div>
  );
}

function LibraryContent({
  installedPacks,
  currentPackId,
  activations,
  onSelectPack,
  onPacksChanged,
  onRemove,
  removedNote,
}: {
  installedPacks: InstalledPack[];
  currentPackId: string | null;
  activations: Record<string, ActivationRecord | null>;
  onSelectPack: (packId: string) => void;
  onPacksChanged?: () => void;
  onRemove?: PackCardProps["onRemove"];
  removedNote: string;
}) {
  const flowProgress = readFlowProgress();
  const quizSets = readQuizSetCompleteFromStorage();
  const rhythm = weeklyRhythm();

  return (
    <div className="modal-body library-body">
      <p style={{ marginBottom: "16px", color: "var(--text-secondary)", fontSize: "0.9rem" }}>
        {installedPacks.length > 0
          ? "Select a content pack to begin or resume learning."
          : "No content pack is installed. Install a pack to load a curriculum."}
      </p>
      {/* What the last removal did. Focus comes here once the removed pack's card is gone, so it is not lost. */}
      <p role="status" className="settings-hint" tabIndex={-1} data-library-status="" data-qa="library-removed-note">
        {removedNote}
      </p>
      {/* A quiet weekly rhythm, from days kept on this device only (utils/activeDays.ts). */}
      {rhythm && (
        <p className="library-rhythm" data-qa="library-rhythm">
          {rhythm}
        </p>
      )}

      {installedPacks.length > 0 && (
        <div className="library-grid">
          {installedPacks.map((pack) => (
            <LibraryPackCard
              key={pack.id}
              pack={pack}
              isCurrent={pack.id === currentPackId}
              activation={activations[pack.id]}
              flowProgress={flowProgress}
              quizSets={quizSets}
              onSelectPack={onSelectPack}
              onPacksChanged={onPacksChanged}
              onRemove={onRemove}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export function Library({
  installedPacks,
  currentPackId,
  onSelectPack,
  onClose,
  canClose = true,
  storeBuild = false,
  paidPacks = false,
  startWithInstall = false,
  onPacksChanged,
  onCloseOpenPack,
  onPackRemoved,
}: LibraryProps) {
  const [isInstallModalOpen, setIsInstallModalOpen] = useState(startWithInstall);
  const activations = useLibraryActivations(installedPacks, storeBuild, paidPacks);
  const [removing, setRemoving] = useState<{ pack: InstalledPack; size: PackSize | null } | null>(null);
  const [removedNote, setRemovedNote] = useState("");

  // Focus is trapped and returned by the shared hook; Escape closes only when the Library may be closed.
  const dialogRef = useDialogFocus(() => {
    if (canClose && onClose) onClose();
  });

  // The removed pack's card, and the Remove… button focus would return to, are gone: focus the note saying what
  // happened. This runs after the Remove dialog's own cleanup has tried to return focus.
  useEffect(() => {
    if (removedNote) dialogRef.current?.querySelector<HTMLElement>("[data-library-status]")?.focus();
  }, [removedNote, dialogRef]);

  const removeNow = async (pack: InstalledPack, deleteWork: boolean) => {
    const wasOpen = pack.id === currentPackId;
    // The open pack is closed first, so nothing runs in or writes to what is about to be deleted.
    if (wasOpen && onCloseOpenPack && !(await onCloseOpenPack())) {
      setRemoving(null);
      return;
    }
    try {
      const freed = await removePack(pack.id, deleteWork);
      setRemoving(null);
      setRemovedNote(`Removed ${pack.name}. Freed ${formatBytes(freed)}.`);
    } finally {
      onPackRemoved?.(pack.id, wasOpen);
    }
  };

  return (
    <>
      <div
        ref={dialogRef}
        className="modal-backdrop library-backdrop"
        role="dialog"
        aria-modal="true"
        aria-label="Library"
      >
        <div className="modal-content library-content">
          <LibraryHeader onOpenInstallModal={() => setIsInstallModalOpen(true)} onClose={onClose} canClose={canClose} />
          <LibraryContent
            installedPacks={installedPacks}
            currentPackId={currentPackId}
            activations={activations}
            onSelectPack={onSelectPack}
            onPacksChanged={onPacksChanged}
            onRemove={onPackRemoved ? (pack, size) => setRemoving({ pack, size }) : undefined}
            removedNote={removedNote}
          />
        </div>
      </div>

      {removing && (
        <RemovePackDialog
          pack={removing.pack}
          bytes={removing.size?.bytes ?? null}
          onCancel={() => setRemoving(null)}
          onRemove={(deleteWork) => removeNow(removing.pack, deleteWork)}
        />
      )}

      <PackInstallModal
        isOpen={isInstallModalOpen}
        onClose={() => setIsInstallModalOpen(false)}
        onInstalled={(packId) => {
          // The installed list changed, and the pack may be a newer copy of the one open now: read both again.
          onPacksChanged?.();
          onSelectPack(packId);
        }}
        storeBuild={storeBuild}
        paidPacks={paidPacks}
      />
    </>
  );
}
