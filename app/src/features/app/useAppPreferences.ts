import { useState, useEffect, useMemo } from "react";
import type { SetStateAction } from "react";
import type { Theme, FontSize } from "../../types";
import {
  applyPreferenceClasses,
  type DisplayPreferences,
  type ReadingFont,
  type CodeFont,
  type TextWeight,
} from "../../a11y/prefClasses";
import { resolveTheme, useSystemPrefersDark } from "../../a11y/systemTheme";
import { readDisplayPrefs, subscribeDisplayPrefs, writeDisplayPrefs } from "./displayPrefs";
import { useUiStore } from "../../store/uiStore";
import { invoke } from "@tauri-apps/api/core";
import { clearRecords } from "../../records/store";
import { DebouncedPersistence } from "../../utils/debouncedPersistence";
import { qaBuild } from "../../hooks/useQaBuild";

function useAppWelcome() {
  // First-run orientation: a one-time, dismissible strip pointing at the four panels. Gated on a
  // localStorage flag so it shows once and never nags.
  const [showWelcome, setShowWelcome] = useState<boolean>(() => {
    try {
      return localStorage.getItem("journeyman.seenWelcome") !== "1";
    } catch {
      return false;
    }
  });
  const dismissWelcome = () => {
    setShowWelcome(false);
    try {
      localStorage.setItem("journeyman.seenWelcome", "1");
    } catch {
      /* storage unavailable — it just won't be remembered */
    }
  };
  return { showWelcome, dismissWelcome };
}

function useAppSetup() {
  // The first-run setup (features/setup): shown once, on the first launch after install, and again from Help, Run Setup
  // Again. Remembered the way the welcome note is, so finishing or skipping it means it never nags.
  const [showSetup, setShowSetup] = useState<boolean>(() => {
    try {
      return localStorage.getItem("journeyman.setupDone") !== "1";
    } catch {
      return false;
    }
  });
  const finishSetup = () => {
    setShowSetup(false);
    try {
      localStorage.setItem("journeyman.setupDone", "1");
    } catch {
      /* storage unavailable: it just won't be remembered */
    }
  };
  // A QA build starts past the setup, so a walker driving a fresh app data folder is not stopped by its dialog. Nothing
  // is stored, so Run Setup Again still shows it there.
  useEffect(() => {
    let live = true;
    void qaBuild().then((qa) => {
      if (live && qa) setShowSetup(false);
    });
    return () => {
      live = false;
    };
  }, []);
  const runSetupAgain = () => setShowSetup(true);
  return { showSetup, finishSetup, runSetupAgain };
}

export function useAppPreferences() {
  const { showWelcome, dismissWelcome } = useAppWelcome();
  const { showSetup, finishSetup, runSetupAgain } = useAppSetup();

  // Display preferences: one object, stored in localStorage (displayPrefs.ts), so a choice made in
  // Settings or the View menu survives a restart and reaches every window.
  const [display, setDisplay] = useState<DisplayPreferences>(() => readDisplayPrefs());
  const { theme, fontSize, readingFont, codeFont, textWeight, reducedMotion } = display;
  // Per-field setters with the useState signature the callers already use (a value or an updater).
  const { setTheme, setFontSize, setReadingFont, setCodeFont, setTextWeight, setReducedMotion } = useMemo(() => {
    const field =
      <K extends keyof DisplayPreferences>(key: K) =>
      (value: SetStateAction<DisplayPreferences[K]>) =>
        setDisplay((prev) => ({
          ...prev,
          [key]:
            typeof value === "function"
              ? (value as (old: DisplayPreferences[K]) => DisplayPreferences[K])(prev[key])
              : value,
        }));
    return {
      setTheme: field("theme") as (v: SetStateAction<Theme>) => void,
      setFontSize: field("fontSize") as (v: SetStateAction<FontSize>) => void,
      setReadingFont: field("readingFont") as (v: SetStateAction<ReadingFont>) => void,
      setCodeFont: field("codeFont") as (v: SetStateAction<CodeFont>) => void,
      setTextWeight: field("textWeight") as (v: SetStateAction<TextWeight>) => void,
      setReducedMotion: field("reducedMotion") as (v: SetStateAction<boolean>) => void,
    };
  }, []);
  const [showDeleteModal, setShowDeleteModal] = useState<boolean>(false);

  // Preference state must land on the elements the stylesheet targets (:root and body), not on
  // this component's container — the classes there matched nothing and every control was a silent
  // no-op until the first hands-on test caught it. The contract lives in a11y/prefClasses.ts and
  // is tested against index.css.
  // The System theme follows the system's setting live, so a change there re-applies the classes.
  const systemDark = useSystemPrefersDark();
  const resolvedTheme = resolveTheme(theme, systemDark);
  useEffect(() => {
    applyPreferenceClasses(display, document.documentElement, document.body, systemDark);
  }, [display, systemDark]);
  useEffect(() => {
    writeDisplayPrefs(display);
  }, [display]);
  // Another window's change arrives as a storage event; this window's own writes do not echo back.
  useEffect(() => subscribeDisplayPrefs(setDisplay), []);

  // Covers
  const [readerCovered, setReaderCovered] = useState<boolean>(false);
  const [chatCovered, setChatCovered] = useState<boolean>(false);

  // Tooltip Triggers
  const [showFullChatTooltip, setShowFullChatTooltip] = useState<boolean>(false);

  const deleteAllData = async () => {
    localStorage.clear();
    useUiStore.getState().resetCode();
    // The learner's records live in the backend: drop pending writes (a late put must not bring a
    // file back), then delete them. `clear_workspace_data` removes the directory again below.
    DebouncedPersistence.resetAllInMemory(); // a pending debounced write would recreate its file
    try {
      await clearRecords();
    } catch {
      /* no Tauri backend or a transient failure; clear_workspace_data below removes the files */
    }
    // localStorage.clear() only covers browser state; wipe the learner's workspace files on disk
    // too. Best-effort so the purge is never blocked by the browser preview (no Tauri backend)
    // or a transient error — browser state is already cleared by this point.
    try {
      await invoke("clear_workspace_data");
    } catch {
      /* no Tauri backend (browser preview) or a transient failure; browser state is still purged */
    }
    window.location.reload();
  };

  return {
    showWelcome,
    dismissWelcome,
    showSetup,
    finishSetup,
    runSetupAgain,
    theme,
    setTheme,
    resolvedTheme,
    fontSize,
    setFontSize,
    readingFont,
    setReadingFont,
    codeFont,
    setCodeFont,
    textWeight,
    setTextWeight,
    reducedMotion,
    setReducedMotion,
    showDeleteModal,
    setShowDeleteModal,
    readerCovered,
    setReaderCovered,
    chatCovered,
    setChatCovered,
    showFullChatTooltip,
    setShowFullChatTooltip,
    deleteAllData,
  };
}
