import { useState, useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";

export interface CapabilityStatus {
  id: string;
  enabled: boolean;
  /** Why a capability is locked, e.g. "needs 8B @ interactive, budget 3B". */
  reason: string;
  panel?: string | null;
  tier?: string | null;
}

export interface DeviceInfo {
  ram_gb: number;
  /** "host" | "cgroup-limit" | "forced" — explains a surprising tier. */
  ram_source: string;
  vram_gb: number;
  /** Where vram_gb was read: "nvidia-smi", "amdgpu-sysfs", "xe-sysfs", "windows-registry", "unified", "forced", "none". */
  vram_source?: string;
  /** Physical cores, capped by the logical processors the app may use; the CPU threshold counts these. */
  cpu_cores: number;
  /** Logical processors the app may use (hyperthreads included). */
  cpu_threads?: number;
  unified: boolean;
}

export interface CapabilitiesManifest {
  enabled: string[];
  locked: string[];
  /** The device tier: "floor" (no local model at all), "mid" or "full". Absent when the device was not probed. */
  tier?: string;
  device?: DeviceInfo;
  capabilities?: CapabilityStatus[];
  /**
   * This is the Mac App Store build. A build fact, not a device one, delivered with the capabilities
   * because the UI reads it the same way: that build has no step debugger, no Gumroad activation and
   * no button that runs Apple's Command Line Tools installer (it shows how to install them instead),
   * because the backend commands behind them are compiled out. Absent means the direct build.
   */
  store_build?: boolean;
  /** This build has the updater (the Cargo feature `updater`). Absent means it does not, as in the release build. */
  updater?: boolean;
  /**
   * This build has the paid pack code (the Cargo feature `paid_packs` in the backend, `paid-packs` in Cargo). Absent
   * means it does not, as in the release build, which shows no activation, purchase or sold separately UI and locks no
   * pack.
   */
  paid_packs?: boolean;
}

/**
 * Used only when the device cannot be probed — i.e. a plain browser during development, where there
 * is no Tauri backend. Deliberately the FLOOR set: if we cannot measure the machine, promise least.
 *
 * This used to be the effective behaviour of the *shipped* app. `useCapabilities` fetched
 * `http://127.0.0.1:8080/capabilities` from a Python server that is neither shipped nor started,
 * then fell back to `/src/capabilities.floor.json` — a Vite **dev-server** path that does not exist
 * in a packaged build — and landed here. So every device on every platform silently resolved to the
 * floor tier, and "ship everything; the gate is the device" was never actually running. The device
 * is now probed in the Rust backend (`src-tauri/src/capabilities.rs`) and delivered over `invoke`.
 */
export const FALLBACK_CAPABILITIES: CapabilitiesManifest = {
  enabled: ["book_reader", "terminal", "ide_syntax", "guided_path"],
  locked: ["book_qa", "fim_autocomplete", "chat_mentor_basic", "chat_mentor_full", "code_review", "agentic_mentor"],
};

const isTauri =
  typeof window !== "undefined" &&
  (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ !== undefined;

export function parseCapabilities(data: unknown): CapabilitiesManifest {
  if (
    data &&
    typeof data === "object" &&
    "enabled" in data &&
    "locked" in data &&
    Array.isArray((data as CapabilitiesManifest).enabled) &&
    Array.isArray((data as CapabilitiesManifest).locked)
  ) {
    return data as CapabilitiesManifest;
  }
  return FALLBACK_CAPABILITIES;
}

/** The capabilities that need the mentor's model (every one the manifest gives a model size). */
const MODEL_CAPABILITIES = [
  "book_qa",
  "fim_autocomplete",
  "chat_mentor_basic",
  "chat_mentor_full",
  "code_review",
  "agentic_mentor",
];
export const NO_MENTOR_REASON = "This edition has no mentor.";

/**
 * The device's capabilities as they hold for the open pack. An edition can leave the mentor out (manifest `mentor:
 * false`); the device may still be able to run a model, and the model server is not started for such a pack
 * (`set_mentor_wanted`), so nothing that needs the model is offered either. This is the one place the pack's setting
 * and the device's meet, and the window reads only the result.
 */
export function withPackMentor(manifest: CapabilitiesManifest, packHasMentor: boolean): CapabilitiesManifest {
  if (packHasMentor) return manifest;
  const off = new Set(MODEL_CAPABILITIES);
  return {
    ...manifest,
    enabled: manifest.enabled.filter((id) => !off.has(id)),
    locked: [...new Set([...manifest.locked, ...MODEL_CAPABILITIES])],
    capabilities: manifest.capabilities?.map((c) =>
      off.has(c.id.replace(/^cap\./, "")) ? { ...c, enabled: false, reason: NO_MENTOR_REASON } : c,
    ),
  };
}

/** True in the Mac App Store build (see `CapabilitiesManifest.store_build`). */
export function isStoreBuild(manifest: CapabilitiesManifest): boolean {
  return manifest.store_build === true;
}

/** True when the build has the updater, so Help > Check for Updates has a command behind it. */
export function hasUpdater(manifest: CapabilitiesManifest): boolean {
  return manifest.updater === true;
}

/** True when the build has the paid pack code, so the activation commands exist and a pack's sample may be locked. */
export function hasPaidPacks(manifest: CapabilitiesManifest): boolean {
  return manifest.paid_packs === true;
}

/** The device's capabilities, resolved again whenever `refresh` changes (after the learner chose a mentor model or
 *  undid the choice, which changes the tier). */
export function useCapabilities(refresh = 0) {
  const [capabilities, setCapabilities] = useState<CapabilitiesManifest>(FALLBACK_CAPABILITIES);

  useEffect(() => {
    if (!isTauri) {
      // Browser-only dev: no backend to probe the device with. Stay on the floor set.
      return;
    }
    invoke<CapabilitiesManifest>("resolve_capabilities", {})
      .then((data) => setCapabilities(parseCapabilities(data)))
      .catch((err) => {
        console.warn("Capability resolution failed, using floor set:", err);
        setCapabilities(FALLBACK_CAPABILITIES);
      });
  }, [refresh]);

  return capabilities;
}
