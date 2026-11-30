import { setActiveCompetencies } from "../../content/competencies";
import { useState, useEffect, useMemo, useCallback } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { tutorScopeFrom } from "../../safety/mentorScope";
import {
  loadPack,
  discoverInstalledPacks,
  getRememberedPack,
  resolveInitialPack,
  type InstalledPack,
  type PackState,
} from "../../content/packLoader";
import { setRetrievalSource } from "../../utils/semanticRagTauri";
import { migrateProgressToPack } from "../../utils/timeSeriesPacing";
import { activeToolchain } from "../../flows/toolchain";
import type { Chapter, ContentBankEntry } from "../../types";

async function discoverAndLoadPack(
  packOverride: string | null,
  noAutoPick: boolean,
  cancelled: () => boolean,
  setInstalledPacks: (packs: InstalledPack[]) => void,
  setPackState: (state: PackState) => void,
) {
  const installed = await discoverInstalledPacks();
  if (cancelled()) return;
  setInstalledPacks(installed);
  // Runtime discovery — the shell hardwires no pack. A remembered pick wins; then a build-time
  // VITE_JOURNEYMAN_PACK default; then, if exactly one pack is installed, it loads automatically;
  // otherwise the shell starts in the Library view (or empty shell if 0 packs installed).
  const envPack = import.meta.env.VITE_JOURNEYMAN_PACK as string | undefined;
  const remembered = getRememberedPack();
  // After the open pack was removed, nothing opens by itself: the learner chooses in the Library.
  const chosen = packOverride || (noAutoPick ? null : resolveInitialPack(installed, remembered, envPack));
  if (!chosen) {
    setPackState({
      status: "none",
      reason:
        installed.length > 1
          ? `${installed.length} content packs are installed — choose one to begin.`
          : installed.length === 1
            ? "One content pack is installed — choose it to begin."
            : "No content pack is installed. This is a bare shell; install a pack to load a curriculum.",
      installed,
    });
    return;
  }
  // An installed pack is served from app data, a placed one from the webview's /packs/ (discovery
  // records which); a chosen id not in the list is tried at /packs/ as before.
  const appVersion = await getVersion().catch(() => undefined);
  if (cancelled()) return;
  const state = await loadPack(chosen, installed.find((p) => p.id === chosen)?.baseUrl, appVersion);
  if (cancelled()) return;
  if (state.status === "ready") {
    // Progress recorded before it was pack-scoped moves to `packId:chapterId` keys, re-keyed only
    // for this pack's own chapter ids. Runs before the pack is set so the first render reads the
    // migrated records. Idempotent.
    migrateProgressToPack(
      state.pack.manifest.id,
      state.pack.chapters.map((c) => c.id),
    );
  }
  // Carry the installed list into a `none` result too, so the empty UI can still offer the picker.
  setPackState(state.status === "none" ? { ...state, installed } : state);
  if (state.status === "ready") {
    const { baseUrl, manifest } = state.pack;
    setRetrievalSource(`${baseUrl}/${manifest.files.corpus}`, `${baseUrl}/${manifest.files.index ?? "index.json"}`);
  }
}

export function useAppPackManager() {
  // The content pack — the shell's curriculum, loaded at runtime, never compiled in. `none` is
  // an explicit, explained state: a fully equipped classroom with no teacher and no curriculum.
  const [packState, setPackState] = useState<PackState>({ status: "loading" });
  // A learner's explicit choice when several packs are installed (the no-pack picker). null = decide
  // by discovery: remembered choice, VITE override, single installed pack, else the Library view.
  const [packOverride, setOverride] = useState<string | null>(null);
  // Set once the open pack is removed (`closePack`), so discovery opens no pack by itself until the learner picks one.
  const [noAutoPick, setNoAutoPick] = useState(false);
  const setPackOverride = useCallback((packId: string | null) => {
    setNoAutoPick(false);
    setOverride(packId);
  }, []);
  const [isLibraryOpen, setIsLibraryOpen] = useState<boolean>(false);
  const [installedPacks, setInstalledPacks] = useState<InstalledPack[]>([]);
  // Bumped when a pack is updated or goes back a version, so the list and the open pack are read again.
  const [reloadKey, setReloadKey] = useState(0);
  const reloadPacks = useCallback(() => setReloadKey((k) => k + 1), []);
  // The open pack was removed: list the packs again with none open, and show the Library to choose from.
  const closePack = useCallback(() => {
    setNoAutoPick(true);
    setOverride(null);
    setIsLibraryOpen(true);
    setReloadKey((k) => k + 1);
  }, []);

  const pack = packState.status === "ready" ? packState.pack : null;
  // The practice record's export copies the active pack's competency map (content/competencies.ts).
  useEffect(() => setActiveCompetencies(pack?.competencies ?? null), [pack]);
  // The active compile loop: the pack's declared toolchain, or null when it declares none or opts out
  // (`kind: "none"`): no terminal compile grammar, no entry-file signal. The shell names no default
  // language, so an absent toolchain is no toolchain.
  // Grammar, event mapping, and the entry event all read this one source.
  const toolchain = activeToolchain(pack?.manifest.toolchain);

  // The pack's language/persona scope for the mentor gate — pack policy the shell executes. Rebuilt
  // only when the pack changes (it constructs a Set). Null for a bare shell / a scopeless pack.
  const tutorScope = useMemo(() => tutorScopeFrom(pack?.manifest.tutor), [pack]);

  const chapters: Chapter[] = pack?.chapters ?? [];
  const contentBank: Record<string, ContentBankEntry> = pack?.contentBank ?? {};

  useEffect(() => {
    let cancelled = false;
    discoverAndLoadPack(packOverride, noAutoPick, () => cancelled, setInstalledPacks, setPackState).catch(
      (e: unknown) => {
        // Anything the loader did not foresee still ends in an explained state, never "Loading" for good.
        console.error("[pack] loading failed:", e);
        if (!cancelled) setPackState({ status: "none", reason: `The content pack could not be loaded: ${String(e)}` });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [packOverride, noAutoPick, reloadKey]);

  return {
    packState,
    setPackState,
    packOverride,
    setPackOverride,
    isLibraryOpen,
    setIsLibraryOpen,
    installedPacks,
    reloadPacks,
    closePack,
    pack,
    toolchain,
    tutorScope,
    chapters,
    contentBank,
  };
}
