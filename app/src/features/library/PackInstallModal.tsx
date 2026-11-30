import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { installedPacksBase } from "../../content/packLoader";
import { stepAfterArchive, stepAfterToolchain, type InstallStep } from "./installSteps";
import { useDialogFocus } from "../app/useDialogFocus";
import { open as openDialog } from "@tauri-apps/plugin-dialog";

export interface HostToolchainCheck {
  valid: boolean;
  cargo_path: string | null;
  rustc_path: string | null;
  version: string | null;
  version_ok: boolean;
  fmt_ok: boolean;
  clippy_ok: boolean;
  missing: string[];
  fix_commands: string[];
  warnings: string[];
}

export interface ActivationRecord {
  pack_id: string;
  license_key_hash: string;
  purchase_email: string;
  activated_at: string;
  offline_unlock: boolean;
}

export interface PackInstallModalProps {
  isOpen: boolean;
  onClose: () => void;
  onInstalled: (packId: string) => void;
  /**
   * The Mac App Store build: there is no Gumroad activation step (its commands are compiled out;
   * purchases go through Apple), so installing goes straight from the toolchain step to done.
   */
  storeBuild?: boolean;
  /** This build has the paid pack code. Without it no pack is sold separately and installing asks for no license key. */
  paidPacks?: boolean;
}

interface FileStepProps {
  filePath: string;
  setFilePath: (path: string) => void;
  onInstall: () => void;
}

function PackInstallFileStep({ filePath, setFilePath, onInstall }: FileStepProps) {
  return (
    <div>
      <p style={{ marginBottom: "12px", fontSize: "0.9rem" }}>
        Select a signed Journeyman pack file (<code>.jmpack</code>) to install:
      </p>
      <input
        type="text"
        value={filePath}
        onChange={(e) => setFilePath(e.target.value)}
        placeholder="/path/to/pack.jmpack"
        aria-label="Pack file path"
        data-qa="pack-file-path"
        style={{ width: "100%", padding: "8px", marginBottom: "12px" }}
      />
      <div style={{ marginBottom: "16px" }}>
        {/* The system's file dialog, through Tauri: it returns the file's absolute path, which the install opens. A
            file input in a webview gives only the file's name (File.path is Electron's), so a picked file used
            to fail with "Failed to open archive" (fixed 2026-10-27). */}
        <button
          type="button"
          className="btn"
          data-qa="pack-file-choose"
          onClick={() => {
            void openDialog({
              multiple: false,
              directory: false,
              filters: [{ name: "Journeyman pack", extensions: ["jmpack"] }],
            })
              .then((picked) => {
                if (typeof picked === "string") setFilePath(picked);
              })
              .catch(() => undefined);
          }}
        >
          Choose a pack file…
        </button>
      </div>
      <button className="btn btn-primary" onClick={onInstall} data-qa="pack-install-verify">
        Verify & Install Pack
      </button>
    </div>
  );
}

function HostToolchainDetails({ hostCheck }: { hostCheck: HostToolchainCheck }) {
  return (
    <div style={{ marginTop: "12px", fontSize: "0.85rem" }}>
      <p>
        Found Rustc: {hostCheck.rustc_path || "Not found"} (v{hostCheck.version || "unknown"})
      </p>
      <p>Found Cargo: {hostCheck.cargo_path || "Not found"}</p>
      <p>rustfmt: {hostCheck.fmt_ok ? "Available" : "Missing"}</p>
      <p>clippy: {hostCheck.clippy_ok ? "Available" : "Missing"}</p>
      {hostCheck.warnings.map((w, i) => (
        <p key={i} style={{ color: "var(--warning-color)" }}>
          Warning: {w}
        </p>
      ))}
      {hostCheck.fix_commands.length > 0 && (
        <div style={{ marginTop: "8px" }}>
          <p>To install missing components, run:</p>
          {hostCheck.fix_commands.map((cmd, i) => (
            <code key={i} style={{ display: "block", padding: "4px", background: "var(--bg-active)" }}>
              {cmd}
            </code>
          ))}
        </div>
      )}
    </div>
  );
}

interface ToolchainStepProps {
  installedPackId: string;
  toolchainMode: "bundled" | "host";
  setToolchainMode: (mode: "bundled" | "host") => void;
  customHostPath: string;
  setCustomHostPath: (path: string) => void;
  hostCheck: HostToolchainCheck | null;
  onValidateHost: () => void;
  onConfirm: () => void;
}

function PackInstallToolchainStep({
  installedPackId,
  toolchainMode,
  setToolchainMode,
  customHostPath,
  setCustomHostPath,
  hostCheck,
  onValidateHost,
  onConfirm,
}: ToolchainStepProps) {
  return (
    <div>
      <h3>Choose Rust Toolchain</h3>
      <p style={{ fontSize: "0.85rem", color: "var(--text-secondary)", marginBottom: "12px" }}>
        Pack <code>{installedPackId}</code> requires Rust 1.97.0 (or version &gt;= 1.85.0) with cargo, rustc, rustfmt,
        and clippy.
      </p>
      <div style={{ marginBottom: "16px" }}>
        <label style={{ display: "block", marginBottom: "8px" }}>
          <input
            type="radio"
            name="toolchainMode"
            value="bundled"
            aria-label="Download the official Rust toolchain"
            checked={toolchainMode === "bundled"}
            onChange={() => setToolchainMode("bundled")}
          />{" "}
          <strong>Download the official Rust toolchain</strong> (Default, verified by checksum from
          static.rust-lang.org)
        </label>
        <label style={{ display: "block", marginBottom: "8px" }}>
          <input
            type="radio"
            name="toolchainMode"
            value="host"
            aria-label="Use my own Rust"
            checked={toolchainMode === "host"}
            onChange={() => setToolchainMode("host")}
          />{" "}
          <strong>Use my own Rust</strong> (allowed, but not guaranteed to work: the lessons are checked only against
          the official toolchain)
        </label>
      </div>
      {toolchainMode === "host" && (
        <div style={{ padding: "12px", background: "var(--bg-main)", borderRadius: "4px", marginBottom: "16px" }}>
          <label style={{ fontSize: "0.85rem" }}>Custom toolchain directory (optional):</label>
          <input
            type="text"
            value={customHostPath}
            onChange={(e) => setCustomHostPath(e.target.value)}
            placeholder="~/.cargo/bin or /usr/local/bin"
            aria-label="Custom toolchain directory"
            style={{ width: "100%", padding: "6px", marginTop: "4px", marginBottom: "8px" }}
          />
          <button className="btn btn-secondary" onClick={onValidateHost}>
            Check Host Toolchain
          </button>
          {hostCheck && <HostToolchainDetails hostCheck={hostCheck} />}
        </div>
      )}
      <button className="btn btn-primary" onClick={onConfirm}>
        Confirm Toolchain Choice
      </button>
    </div>
  );
}

interface ActivationStepProps {
  installedPackId: string;
  licenseKey: string;
  setLicenseKey: (key: string) => void;
  onActivate: () => void;
  onOfflineUnlock: (e: React.ChangeEvent<HTMLInputElement>) => void;
}

function PackInstallActivationStep({
  installedPackId,
  licenseKey,
  setLicenseKey,
  onActivate,
  onOfflineUnlock,
}: ActivationStepProps) {
  return (
    <div>
      <h3>Product Activation</h3>
      <p style={{ fontSize: "0.85rem", color: "var(--text-secondary)", marginBottom: "12px" }}>
        Enter your Gumroad license key for <code>{installedPackId}</code> (one-time activation, works offline forever on
        up to 5 devices):
      </p>
      <input
        type="text"
        value={licenseKey}
        onChange={(e) => setLicenseKey(e.target.value)}
        placeholder="XXXX-YYYY-ZZZZ-AAAA"
        aria-label="Gumroad license key"
        style={{ width: "100%", padding: "8px", marginBottom: "12px" }}
      />
      <button className="btn btn-primary" onClick={onActivate} style={{ marginRight: "8px" }}>
        Activate License
      </button>

      <div style={{ marginTop: "16px", borderTop: "1px solid var(--border-color)", paddingTop: "12px" }}>
        <p style={{ fontSize: "0.85rem" }}>
          Or select an offline unlock file (<code>.unlock</code>):
        </p>
        <input type="file" accept=".unlock,.json" aria-label="Upload offline unlock file" onChange={onOfflineUnlock} />
      </div>
    </div>
  );
}

function PackInstallDoneStep({
  activationRecord,
  onFinish,
}: {
  activationRecord: ActivationRecord | null;
  onFinish: () => void;
}) {
  return (
    <div>
      <h3>Installation Complete!</h3>
      {activationRecord && (
        <p style={{ color: "var(--success-color)", fontWeight: "bold" }}>
          Licensed to {activationRecord.purchase_email}
        </p>
      )}
      <button
        className="btn btn-primary"
        onClick={onFinish}
        style={{ marginTop: "16px" }}
        data-qa="pack-install-finish"
      >
        Open Pack in Library
      </button>
    </div>
  );
}

function useToolchainAndActivationState(
  installedPackId: string,
  setStep: (s: InstallStep) => void,
  storeBuild: boolean,
  soldSeparately: boolean,
) {
  const [toolchainMode, setToolchainMode] = useState<"bundled" | "host">("bundled");
  const [hostCheck, setHostCheck] = useState<HostToolchainCheck | null>(null);
  const [customHostPath, setCustomHostPath] = useState("");
  const [licenseKey, setLicenseKey] = useState("");
  const [activationRecord, setActivationRecord] = useState<ActivationRecord | null>(null);

  const validateHost = async (setError: (e: string) => void) => {
    setError("");
    try {
      setHostCheck(
        await invoke<HostToolchainCheck>("validate_host_rust", {
          customPath: customHostPath.trim() || null,
          minVersion: "1.85.0",
        }),
      );
    } catch (err: unknown) {
      setError(String(err));
    }
  };

  const confirmToolchain = async (setStatus: (s: string) => void, setError: (e: string) => void) => {
    setError("");
    try {
      if (toolchainMode === "bundled") {
        setStatus("Fetching official Rust toolchain from static.rust-lang.org...");
        await invoke<string>("fetch_pack_toolchain", { packId: installedPackId, version: "1.97.0" });
      }
      await invoke("set_toolchain_preference", {
        packId: installedPackId,
        fulfillment: toolchainMode,
        customPath: toolchainMode === "host" ? customHostPath.trim() || null : null,
      });
      setStatus("");
      setStep(stepAfterToolchain(soldSeparately, storeBuild));
    } catch (err: unknown) {
      setError(String(err));
      setStatus("");
    }
  };

  const activateOnline = async (setStatus: (s: string) => void, setError: (e: string) => void) => {
    if (!licenseKey.trim()) {
      setError("Please enter a license key.");
      return;
    }
    setError("");
    setStatus("Verifying license key with Gumroad...");
    try {
      const rec = await invoke<ActivationRecord>("activate_pack_online", {
        packId: installedPackId,
        licenseKey: licenseKey.trim(),
      });
      setActivationRecord(rec);
      setStatus(`Activated! Licensed to ${rec.purchase_email}`);
      setStep("done");
    } catch (err: unknown) {
      setError(String(err));
      setStatus("");
    }
  };

  const offlineUnlock = async (
    e: React.ChangeEvent<HTMLInputElement>,
    setStatus: (s: string) => void,
    setError: (e: string) => void,
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError("");
    setStatus("Reading offline unlock file...");
    try {
      const rec = await invoke<ActivationRecord>("activate_pack_offline", { unlockJson: await file.text() });
      setActivationRecord(rec);
      setStatus(`Activated! Licensed to ${rec.purchase_email}`);
      setStep("done");
    } catch (err: unknown) {
      setError(String(err));
      setStatus("");
    }
  };

  return {
    toolchainMode,
    setToolchainMode,
    hostCheck,
    customHostPath,
    setCustomHostPath,
    licenseKey,
    setLicenseKey,
    activationRecord,
    validateHost,
    confirmToolchain,
    activateOnline,
    offlineUnlock,
  };
}

function usePackInstallState(storeBuild: boolean, paidPacks: boolean) {
  const [step, setStep] = useState<InstallStep>("file");
  const [filePath, setFilePath] = useState("");
  const [statusMsg, setStatusMsg] = useState("");
  const [errorMsg, setErrorMsg] = useState("");
  const [installedPackId, setInstalledPackId] = useState("");
  const [soldSeparately, setSoldSeparately] = useState(false);
  const subState = useToolchainAndActivationState(installedPackId, setStep, storeBuild, soldSeparately);

  const handleInstallFile = async () => {
    if (!filePath.trim()) {
      setErrorMsg("Please select or specify a .jmpack file path.");
      return;
    }
    setErrorMsg("");
    setStatusMsg("Verifying signature, digests, and extracting pack...");
    try {
      const packId = await invoke<string>("install_pack_from_file", { archivePath: filePath.trim() });
      // What follows depends on the pack: its toolchain kind from its installed manifest, and whether it is sold.
      const base = installedPacksBase();
      const manifest = base
        ? await fetch(`${base}/${packId}/manifest.json`)
            .then((r) => (r.ok ? r.json() : null))
            .catch(() => null)
        : null;
      const sold =
        storeBuild || !paidPacks ? false : await invoke<boolean>("pack_sold_separately", { packId }).catch(() => false);
      setSoldSeparately(sold);
      setInstalledPackId(packId);
      setStatusMsg(`Pack '${packId}' installed successfully!`);
      setStep(stepAfterArchive(manifest?.toolchain?.kind, sold, storeBuild));
    } catch (err: unknown) {
      setErrorMsg(String(err));
      setStatusMsg("");
    }
  };

  return {
    step,
    filePath,
    setFilePath,
    statusMsg,
    errorMsg,
    installedPackId,
    toolchainMode: subState.toolchainMode,
    setToolchainMode: subState.setToolchainMode,
    hostCheck: subState.hostCheck,
    customHostPath: subState.customHostPath,
    setCustomHostPath: subState.setCustomHostPath,
    licenseKey: subState.licenseKey,
    setLicenseKey: subState.setLicenseKey,
    activationRecord: subState.activationRecord,
    handleInstallFile,
    handleValidateHost: () => subState.validateHost(setErrorMsg),
    handleConfirmToolchain: () => subState.confirmToolchain(setStatusMsg, setErrorMsg),
    handleActivateOnline: () => subState.activateOnline(setStatusMsg, setErrorMsg),
    handleOfflineUnlockUpload: (e: React.ChangeEvent<HTMLInputElement>) =>
      subState.offlineUnlock(e, setStatusMsg, setErrorMsg),
  };
}

export function PackInstallModal({
  isOpen,
  onClose,
  onInstalled,
  storeBuild = false,
  paidPacks = false,
}: PackInstallModalProps) {
  if (!isOpen) return null;
  return (
    <PackInstallDialog onClose={onClose} onInstalled={onInstalled} storeBuild={storeBuild} paidPacks={paidPacks} />
  );
}

// Split from the wrapper so the focus hook mounts only while the dialog is open.
function PackInstallDialog({
  onClose,
  onInstalled,
  storeBuild = false,
  paidPacks = false,
}: Omit<PackInstallModalProps, "isOpen">) {
  const state = usePackInstallState(storeBuild, paidPacks);
  const ref = useDialogFocus(onClose);

  return (
    <div ref={ref} className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Install Pack">
      <div className="modal-content" style={{ maxWidth: "560px", padding: "24px" }}>
        <div className="modal-header">
          <h2>Install Pack from File</h2>
          <button className="btn btn-icon-only" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>
        <div className="modal-body" style={{ marginTop: "16px" }}>
          {/* The live regions stay mounted and only their text changes, so a screen reader announces each message:
              a region inserted together with its text is often not read at all. */}
          <div role="alert" data-qa="pack-install-error">
            {state.errorMsg && (
              <div
                style={{
                  padding: "12px",
                  background: "var(--error-bg)",
                  border: "1px solid var(--error-color)",
                  borderRadius: "4px",
                  color: "var(--error-color)",
                  marginBottom: "16px",
                  fontSize: "0.9rem",
                }}
              >
                {state.errorMsg}
              </div>
            )}
          </div>
          <div role="status" aria-live="polite" data-qa="pack-install-status">
            {state.statusMsg && (
              <div
                style={{
                  padding: "12px",
                  background: "var(--accent-bg)",
                  border: "1px solid var(--accent-color, #00c8ff)",
                  borderRadius: "4px",
                  color: "var(--text-primary)",
                  marginBottom: "16px",
                  fontSize: "0.9rem",
                }}
              >
                {state.statusMsg}
              </div>
            )}
          </div>
          {state.step === "file" && (
            <PackInstallFileStep
              filePath={state.filePath}
              setFilePath={state.setFilePath}
              onInstall={state.handleInstallFile}
            />
          )}
          {state.step === "toolchain" && (
            <PackInstallToolchainStep
              installedPackId={state.installedPackId}
              toolchainMode={state.toolchainMode}
              setToolchainMode={state.setToolchainMode}
              customHostPath={state.customHostPath}
              setCustomHostPath={state.setCustomHostPath}
              hostCheck={state.hostCheck}
              onValidateHost={state.handleValidateHost}
              onConfirm={state.handleConfirmToolchain}
            />
          )}
          {state.step === "activation" && !storeBuild && paidPacks && (
            <PackInstallActivationStep
              installedPackId={state.installedPackId}
              licenseKey={state.licenseKey}
              setLicenseKey={state.setLicenseKey}
              onActivate={state.handleActivateOnline}
              onOfflineUnlock={state.handleOfflineUnlockUpload}
            />
          )}
          {state.step === "done" && (
            <PackInstallDoneStep
              activationRecord={state.activationRecord}
              onFinish={() => {
                onInstalled(state.installedPackId);
                onClose();
              }}
            />
          )}
        </div>
      </div>
    </div>
  );
}
