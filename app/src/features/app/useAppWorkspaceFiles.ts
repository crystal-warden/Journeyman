import { useState, useRef, useCallback, useEffect } from "react";
import { useUiStore } from "../../store/uiStore";
import { invoke } from "@tauri-apps/api/core";
import type { ToolchainManifest } from "../../flows/toolchain";
import { notifyWorkspaceSaved } from "./workspaceSaves";
import {
  clearAllSaveFailures,
  clearSaveFailure,
  clearSaveFailuresUnder,
  reportSaveFailure,
  setSaveRetry,
} from "./workspaceSaveFailures";
import { tabsAfterLessonChange } from "./lessonTabs";

const isTauri =
  typeof window !== "undefined" &&
  (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ !== undefined;

/**
 * The tabs and active file after the workspace is listed again. Tabs whose files are gone have already been dropped
 * from `open`. The active file stays when it is still on disk; when it is gone (a lesson's scratch file deleted, as
 * the course asks), the last tab still open takes its place, and only with no tab left does the pack's entry file
 * (else the first file) open. The other tabs are never closed for it: seven open tabs once
 * collapse to `triage.py` alone each time the file on screen was deleted.
 */
export function reconcileTabs(
  open: string[],
  active: string,
  files: string[],
  entry: string | undefined,
): { open: string[]; active: string } {
  if (active && files.includes(active)) return { open, active };
  const pick = open[open.length - 1] ?? (entry && files.includes(entry) ? entry : (files[0] ?? ""));
  return { open: pick && !open.includes(pick) ? [...open, pick] : open, active: pick };
}

export function useAppWorkspaceFiles({
  toolchain,
  packId,
  emitObserved,
  lessonId,
  lessonFiles,
}: {
  toolchain: ToolchainManifest | null;
  packId: string | null;
  emitObserved: (events: readonly string[]) => Promise<void>;
  /** The lesson whose files the workspace holds. When it changes, tabs left over from earlier lessons close. */
  lessonId?: string | null;
  /** The files that lesson brings; their tabs stay. */
  lessonFiles?: ReadonlySet<string>;
}) {
  // Last content written to disk per file — the baseline the "unsaved" dot compares against.
  const savedRef = useRef<Record<string, string>>({});
  const [activeFile, setActiveFile] = useState<string>("");
  // Open-file tabs: the ordered set of files the learner has opened. main.rs is always the first tab.
  const [openFiles, setOpenFiles] = useState<string[]>([]);
  // The latest tabs and active file, for the refresh that runs after a command finishes (its awaits outlive a render).
  const openRef = useRef(openFiles);
  const activeRef = useRef(activeFile);
  useEffect(() => {
    openRef.current = openFiles;
    activeRef.current = activeFile;
  }, [openFiles, activeFile]);
  const [isFolderExpanded, setIsFolderExpanded] = useState<Record<string, boolean>>({
    src: true,
    tests: true,
  });

  const isNotFile = useCallback(
    (path: string) => !path || path.endsWith("/") || path.includes("more files not shown"),
    [],
  );

  // Open a file: make it the active editor AND give it a tab if it doesn't have one. This is the
  // explicit "open" action (a tree click, a new file, a fallback after delete) — every place a file
  // becomes visible goes through here, so the tab list can never drift from what is actually shown.
  // A file's text is read when it is first opened, not with every refresh: by Act V a workspace holds hundreds of
  // fixture files, and reading each after every command delayed the lesson's own events by up to half a minute.
  const ensureLoaded = useCallback(
    async (path: string) => {
      if (!isTauri || isNotFile(path) || useUiStore.getState().codeBuffers[path] !== undefined) return;
      try {
        const content = await invoke<string>("read_workspace_file", { relativePath: path });
        if (useUiStore.getState().codeBuffers[path] === undefined) {
          useUiStore.getState().updateCode(path, content);
          savedRef.current[path] = content;
        }
      } catch {
        /* a file that vanished is simply not loaded */
      }
    },
    [isNotFile],
  );

  // The lesson each tab was opened under, and the files the learner has changed (those tabs never close on their own).
  const lessonRef = useRef<string | null>(lessonId ?? null);
  const openedFor = useRef<Record<string, string | null>>({});
  const editedRef = useRef<Set<string>>(new Set());

  const openFile = useCallback(
    (path: string) => {
      if (isNotFile(path)) return;
      if (!(path in openedFor.current)) openedFor.current[path] = lessonRef.current;
      setOpenFiles((prev) => (prev.includes(path) ? prev : [...prev, path]));
      setActiveFile(path);
      void ensureLoaded(path);
    },
    [isNotFile, ensureLoaded],
  );

  // Close a tab. Never closes the last one (there is always an editor). Closing the active tab
  // moves focus to its nearest surviving neighbour so the editor never lands on nothing.
  const closeFile = (path: string) => {
    setOpenFiles((prev) => {
      const idx = prev.indexOf(path);
      if (idx === -1) return prev;
      const next = prev.filter((p) => p !== path);
      if (path === activeFile) {
        setActiveFile(next.length ? next[Math.min(idx, next.length - 1)] : "");
      }
      return next;
    });
  };

  // Initialize the workspace and mirror the REAL directory into the editor: every listed file
  // is loaded into a buffer and the tree shows exactly what is on disk — the same truth cargo
  // compiles. The browser preview keeps the built-in defaults.
  const refreshWorkspaceFiles = async () => {
    if (!isTauri) return;
    const files = await invoke<string[]>("list_workspace_files");
    for (const path of files) {
      if (isNotFile(path)) continue;
      // A buffer with edits not yet on disk is the learner's newest work; this refresh runs after every
      // terminal command, so reloading it from disk would quietly throw those edits away.
      const buffer = useUiStore.getState().codeBuffers[path];
      // Only a file already loaded is re-read (one opened since, or its edits are on disk); the rest load when opened.
      if (buffer === undefined) continue;
      if (buffer !== savedRef.current[path]) continue;
      try {
        const content = await invoke<string>("read_workspace_file", { relativePath: path });
        // Typing during the read made the buffer newer than what was read: the read is dropped, not the typing.
        if (useUiStore.getState().codeBuffers[path] !== buffer) continue;
        useUiStore.getState().updateCode(path, content);
        savedRef.current[path] = content;
        // A file that vanished between list and read simply isn't loaded.
      } catch {
        /* vanish ignore */
      }
    }
    useUiStore.getState().setWorkspaceFiles(files);
    // A tab whose file is gone (moved or deleted in the terminal) closes, unless it holds edits not yet on disk:
    // a learner was once left with rules.py open after `mv rules.py qdesk/`.
    const onDisk = new Set(files);
    const kept = openRef.current.filter(
      (f) => onDisk.has(f) || useUiStore.getState().codeBuffers[f] !== savedRef.current[f],
    );
    const next = reconcileTabs(
      kept,
      activeRef.current,
      files.filter((f) => !isNotFile(f)),
      toolchain?.entry_file,
    );
    setOpenFiles(next.open);
    setActiveFile(next.active);
    if (next.active) void ensureLoaded(next.active);
  };

  // Which pack's workspace the backend has actually made active. Lesson files are written only once
  // this matches the loaded pack, so they can never land in the previous pack's (or the shell's) dir.
  const [workspaceReadyFor, setWorkspaceReadyFor] = useState<string | null>(null);
  // A one-time note from init (a layout migration moved the learner's files to archive/), shown once.
  const [workspaceNotice, setWorkspaceNotice] = useState<string | null>(null);

  // Select and scaffold the ACTIVE pack's workspace, then mirror the real directory into the editor.
  // Each pack has its own directory (src-tauri init_workspace), so passing the pack id routes every
  // later file / terminal / sandbox command there and a pack switch never touches another pack's work.
  // `toolchain` is null before a pack loads and for a pack with no compile surface; both scaffold
  // nothing. Re-runs when the pack or its toolchain resolves.
  useEffect(() => {
    if (!isTauri) return;
    invoke<string>("init_workspace", { toolchain, packId })
      .then(async () => {
        setWorkspaceReadyFor(packId);
        setWorkspaceNotice(await invoke<string | null>("take_workspace_notice"));
        return refreshWorkspaceFiles();
      })
      .catch((err) => {
        console.log("Workspace init:", err);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [packId, toolchain?.id]);

  // Create a file in the real workspace (file tree's "New file"). Returns a refusal message for
  // the tree to display, or null on success.
  const createWorkspaceFile = async (path: string): Promise<string | null> => {
    if (isTauri) {
      try {
        await invoke("create_workspace_file", { relativePath: path });
        await refreshWorkspaceFiles();
      } catch (err) {
        return String(err);
      }
    } else {
      const state = useUiStore.getState();
      if (state.workspaceFiles.includes(path)) return `${path} already exists`;
      state.updateCode(path, "");
      state.setWorkspaceFiles([...state.workspaceFiles, path]);
    }
    openFile(path);
    return null;
  };

  // Create a directory in the real workspace (file tree's "New folder"). Returns a refusal message or null.
  const createWorkspaceDir = async (path: string): Promise<string | null> => {
    if (isTauri) {
      try {
        await invoke("create_workspace_dir", { relativePath: path });
        await refreshWorkspaceFiles();
      } catch (err) {
        return String(err);
      }
    } else {
      const state = useUiStore.getState();
      const dirPath = path.endsWith("/") ? path : `${path}/`;
      if (state.workspaceFiles.some((f) => f === dirPath || f.startsWith(dirPath))) {
        return `${path} already exists`;
      }
      state.setWorkspaceFiles([...state.workspaceFiles, dirPath].sort());
    }
    return null;
  };

  // Rename/move a workspace file or folder. Returns a refusal message for the tree, or null.
  const renameWorkspaceFile = async (from: string, to: string): Promise<string | null> => {
    if (isTauri) {
      try {
        await invoke("rename_workspace_file", { from, to });
        await refreshWorkspaceFiles();
      } catch (err) {
        return String(err);
      }
    } else {
      const state = useUiStore.getState();
      if (!state.workspaceFiles.includes(from)) return `${from} does not exist`;
      if (state.workspaceFiles.includes(to)) return `${to} already exists`;
      state.updateCode(to, state.codeBuffers[from] ?? "");
      state.setWorkspaceFiles([...state.workspaceFiles.filter((f) => f !== from), to].sort());
    }
    clearSaveFailure(from);
    // A renamed file keeps its tab, now under the new path.
    setOpenFiles((prev) => prev.map((p) => (p === from ? to : p)));
    if (activeFile === from) setActiveFile(to);
    return null;
  };

  // Delete a workspace file or folder (recursively). Returns a refusal message, or null.
  const deleteWorkspaceFile = async (path: string): Promise<string | null> => {
    if (isTauri) {
      try {
        await invoke("delete_workspace_file", { relativePath: path });
        await refreshWorkspaceFiles();
      } catch (err) {
        return String(err);
      }
    } else {
      const state = useUiStore.getState();
      state.setWorkspaceFiles(state.workspaceFiles.filter((f) => f !== path && !f.startsWith(`${path}/`)));
    }
    clearSaveFailuresUnder(path);
    // Drop any tab for the deleted file (or files under a deleted folder).
    setOpenFiles((prev) => prev.filter((p) => p !== path && !p.startsWith(`${path}/`)));
    // If the open file was deleted (or lived under a deleted folder), fall back to another file.
    if (activeFile === path || activeFile.startsWith(`${path}/`)) {
      const validFiles = useUiStore.getState().workspaceFiles.filter((f) => !isNotFile(f));
      const remaining = validFiles[0];
      if (remaining) openFile(remaining);
    }
    return null;
  };

  // Save state for the active file, so Cmd-S has something to acknowledge and an "unsaved" dot has a
  // fact to show. "dirty" = the buffer diverges from what's on disk; "saved" is a brief confirmation.
  const [saveState, setSaveState] = useState<"clean" | "dirty" | "saved">("clean");

  // Write the active file NOW (Cmd-S, or the debounce firing). The disk is what cargo compiles, so
  // an unsaved buffer would make the terminal lie — that is why this exists even with auto-save.
  const saveActiveFile = async () => {
    const code = useUiStore.getState().codeBuffers[activeFile];
    if (code === undefined) return;
    // A buffer that matches what was last read or written has nothing to save; writing it anyway brought back a
    // file the learner had just deleted in the terminal, when its stale tab saved on a switch (2026-10-14).
    if (isTauri && code !== savedRef.current[activeFile]) {
      try {
        await invoke("write_workspace_file", { relativePath: activeFile, content: code });
      } catch (err) {
        console.error("Workspace save error:", err);
        reportSaveFailure(activeFile, err);
        return;
      }
      clearSaveFailure(activeFile);
      notifyWorkspaceSaved(activeFile);
    }
    savedRef.current[activeFile] = code;
    setSaveState("saved");
    window.setTimeout(() => setSaveState((s) => (s === "saved" ? "clean" : s)), 1500);
  };

  // Write one file whose buffer diverges from disk, if it is still a workspace file: a file renamed or deleted since
  // is never written back under its old name.
  const saveIfDirty = useCallback(async (path: string) => {
    const state = useUiStore.getState();
    const code = state.codeBuffers[path];
    if (
      !isTauri ||
      !path ||
      code === undefined ||
      code === savedRef.current[path] ||
      !state.workspaceFiles.includes(path)
    )
      return;
    try {
      await invoke("write_workspace_file", { relativePath: path, content: code });
      savedRef.current[path] = code;
      clearSaveFailure(path);
      notifyWorkspaceSaved(path);
    } catch (err) {
      console.error("Workspace save error:", err);
      reportSaveFailure(path, err);
    }
  }, []);

  // Every open buffer with unsaved edits, written before a command reads the disk: an edit in a file the learner
  // left before its auto-save fired would otherwise be tested or run as the old text.
  const saveDirtyFiles = useCallback(async () => {
    for (const path of Object.keys(useUiStore.getState().codeBuffers)) await saveIfDirty(path);
  }, [saveIfDirty]);

  // The notice's Try again, and a failure that outlives its file: written again now, and cleared once nothing is left to write.
  useEffect(() => {
    setSaveRetry(() => void saveDirtyFiles());
    return () => setSaveRetry(null);
  }, [saveDirtyFiles]);

  // Leave this workspace (a pack switch): edits still inside the auto-save delay are written first, then the buffers,
  // baseline, tree and tabs are cleared. Clearing first lost those edits, and the leaving-file save below then found
  // no buffer to write.
  const leaveWorkspace = useCallback(async () => {
    await saveDirtyFiles();
    savedRef.current = {};
    clearAllSaveFailures();
    useUiStore.getState().resetCode();
    useUiStore.getState().setWorkspaceFiles([]);
    setOpenFiles([]);
    setActiveFile("");
    openedFor.current = {};
    editedRef.current = new Set();
  }, [saveDirtyFiles]);

  // Leaving a file cancels its pending auto-save (the effect below), so whatever it still holds is written now.
  useEffect(() => {
    const leaving = activeFile;
    return () => void saveIfDirty(leaving);
  }, [activeFile, saveIfDirty]);

  const activeBuffer = useUiStore((s) => s.codeBuffers[activeFile]);
  // Whatever makes a file active (a tab, a lesson, the bridge), its text is there.
  useEffect(() => {
    if (activeFile && activeBuffer === undefined) void ensureLoaded(activeFile);
  }, [activeFile, activeBuffer, ensureLoaded]);
  // A file the learner changed keeps its tab when the lesson moves on.
  useEffect(() => {
    if (
      activeBuffer !== undefined &&
      savedRef.current[activeFile] !== undefined &&
      activeBuffer !== savedRef.current[activeFile]
    ) {
      editedRef.current.add(activeFile);
    }
  }, [activeFile, activeBuffer]);

  // The lesson changes: tabs opened for an earlier lesson, holding nothing the learner wrote and not used by the new
  // lesson, close. The file on screen moves to the nearest tab that stays when its own tab closes.
  const lessonFilesRef = useRef(lessonFiles);
  useEffect(() => {
    lessonFilesRef.current = lessonFiles;
  });
  useEffect(() => {
    const previous = lessonRef.current;
    lessonRef.current = lessonId ?? null;
    if (!lessonId || !previous || previous === lessonId) return;
    const buffers = useUiStore.getState().codeBuffers;
    const dirty = new Set(
      Object.keys(buffers).filter((p) => savedRef.current[p] !== undefined && buffers[p] !== savedRef.current[p]),
    );
    const keep = tabsAfterLessonChange({
      open: openRef.current,
      openedFor: openedFor.current,
      newLesson: lessonId,
      newLessonFiles: lessonFilesRef.current ?? new Set(),
      edited: editedRef.current,
      dirty,
      entry: toolchain?.entry_file,
    });
    if (keep.length === openRef.current.length || keep.length === 0) return;
    const current = activeRef.current;
    const idx = openRef.current.indexOf(current);
    setOpenFiles(keep);
    if (!keep.includes(current)) {
      const after = openRef.current.slice(idx + 1).find((p) => keep.includes(p));
      const before = openRef.current
        .slice(0, Math.max(idx, 0))
        .reverse()
        .find((p) => keep.includes(p));
      setActiveFile(after ?? before ?? keep[0]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lessonId]);

  // The buffer diverging from disk marks it dirty; a debounced auto-save then persists it.
  useEffect(() => {
    if (activeBuffer !== undefined && activeBuffer !== savedRef.current[activeFile]) {
      setSaveState("dirty");
      const timeout = setTimeout(() => void saveActiveFile(), 500);
      return () => clearTimeout(timeout);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeBuffer, activeFile]);

  // The truthful "opened the entry file" signal: the IDE actually focused the toolchain's entry
  // file (rust: src/main.rs → main_rs_opened). The compile button keeps its emission as a floor
  // (compiling the entry file implies having it open), but a learner who navigates to the file via
  // the tree advances the step by doing the thing the step asks. The initial mount is skipped — the
  // app STARTING on the entry file is not the learner opening it. A toolchain-free pack (PrismPath)
  // has no entry file, so nothing is emitted.
  const emitRef = useRef(emitObserved);
  useEffect(() => {
    emitRef.current = emitObserved;
  });
  const entryFile = toolchain?.entry_file;
  const entryEvent = toolchain?.entry_event;

  const handleSelectFile = useCallback(
    (path: string) => {
      openFile(path);
      if (entryEvent && entryFile && path === entryFile) {
        void emitRef.current([entryEvent]);
      }
    },
    [openFile, entryEvent, entryFile],
  );

  const handleEditorFocus = useCallback(() => {
    if (entryEvent && entryFile && activeFile === entryFile) {
      void emitRef.current([entryEvent]);
    }
  }, [entryEvent, entryFile, activeFile]);

  const sawFirstFileRender = useRef(false);
  useEffect(() => {
    if (!sawFirstFileRender.current) {
      sawFirstFileRender.current = true;
      return;
    }
    if (entryEvent && entryFile && activeFile === entryFile) {
      void emitRef.current([entryEvent]);
    }
  }, [activeFile, entryFile, entryEvent]);

  return {
    savedRef,
    activeFile,
    setActiveFile,
    openFiles,
    setOpenFiles,
    isFolderExpanded,
    setIsFolderExpanded,
    openFile,
    closeFile,
    refreshWorkspaceFiles,
    createWorkspaceFile,
    createWorkspaceDir,
    renameWorkspaceFile,
    deleteWorkspaceFile,
    saveState,
    saveActiveFile,
    saveDirtyFiles,
    leaveWorkspace,
    handleSelectFile,
    handleEditorFocus,
    workspaceReadyFor,
    workspaceNotice,
    setWorkspaceNotice,
  };
}
