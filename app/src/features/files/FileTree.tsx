import React, { useEffect, useRef, useState } from "react";
import { buildFileTree, newFileNameProblem, treeKeyAction, visibleTreeItems } from "./fileTreeModel";
import { useFileTreeState } from "./useFileTreeState";
import { FileTreeHeader } from "./FileTreeHeader";
import { FileDeleteDialog } from "./FileDeleteDialog";
import { FileTreeContextMenu } from "./FileTreeContextMenu";
import { FileTreeNodeList } from "./FileTreeNodeItem";
import { NewFileInput, NewFolderInput } from "./FileTreeInputs";

export interface FileTreeProps {
  /** Workspace-relative file paths — the tree renders exactly these (see uiStore). */
  files: string[];
  activeFile: string;
  setActiveFile: (file: string) => void;
  isFolderExpanded: Record<string, boolean>;
  setIsFolderExpanded: React.Dispatch<React.SetStateAction<Record<string, boolean>>>;
  /**
   * Create a file at this workspace-relative path. Resolves to an error message when refused
   * (already exists, plumbing path) — shown inline, the tree never silently swallows a refusal.
   */
  onCreateFile: (path: string) => Promise<string | null>;
  /** Create a directory at this workspace-relative path. Resolves to error message or null. */
  onCreateFolder?: (path: string) => Promise<string | null>;
  /** Rename/move a file or folder. Resolves to an error message when refused, else null. */
  onRename: (from: string, to: string) => Promise<string | null>;
  /** Delete a file or folder (recursively). Resolves to an error message when refused, else null. */
  onDelete: (path: string) => Promise<string | null>;
  /** Refresh workspace files listing. */
  onRefresh?: () => void;
  /** Set of paths protected by the current lesson gate. */
  protectedPaths?: Set<string>;
}

function FileTreeModals({
  state,
  cancelNewFile,
}: {
  state: ReturnType<typeof useFileTreeState>;
  cancelNewFile: () => void;
}) {
  return (
    <>
      {state.newFileAt === "" && (
        <NewFileInput
          fileInputRef={state.fileInputRef}
          newFileName={state.newFileName}
          setNewFileName={state.setNewFileName}
          submitNewFile={state.submitNewFile}
          cancelNewFile={cancelNewFile}
          newFileAt={state.newFileAt}
          createFileError={state.createFileError}
        />
      )}
      {state.newFolderAt === "" && (
        <NewFolderInput
          folderInputRef={state.folderInputRef}
          newFolderName={state.newFolderName}
          setNewFolderName={state.setNewFolderName}
          submitNewFolder={state.submitNewFolder}
          cancelNewFolder={() => state.setNewFolderAt(null)}
          newFolderAt={state.newFolderAt}
          createFolderError={state.createFolderError}
        />
      )}
      {state.deletingNode && (
        <FileDeleteDialog
          deletingNode={state.deletingNode}
          deleteError={state.deleteError}
          cancelDeleteRef={state.cancelDeleteRef}
          onCancel={() => state.setDeletingNode(null)}
          onConfirmDelete={state.confirmDelete}
        />
      )}
      {state.menu && (
        <FileTreeContextMenu
          menu={state.menu}
          isProtected={state.isProtected}
          startNewFile={state.startNewFile}
          startNewFolder={state.startNewFolder}
          startRename={state.startRename}
          startDelete={state.startDelete}
        />
      )}
    </>
  );
}

/**
 * The workspace explorer, rendering the REAL directory. Right-click (or header buttons) opens
 * "New file" or "New folder"; names are typed into inline inputs scoped to the folder.
 * Rename and Delete use fully in-app UI (no window dialogs).
 *
 * The rows are an ARIA tree with one Tab stop: the arrow keys, Home and End move, Right and Left open,
 * close or move between a folder and its children, Enter opens a file, F2 renames, Delete asks to
 * delete, and Shift+F10 or the Context Menu key opens the row's menu (`treeKeyAction` in fileTreeModel).
 */
export function FileTree(props: FileTreeProps) {
  const {
    files,
    activeFile,
    setActiveFile,
    isFolderExpanded,
    setIsFolderExpanded,
    onCreateFile,
    onCreateFolder,
    onRename,
    onDelete,
    onRefresh,
    protectedPaths,
  } = props;

  const newFileButtonRef = useRef<HTMLButtonElement>(null);
  // The name is checked here first, in plain words; the create command checks again on its side.
  const createFile = async (path: string): Promise<string | null> => {
    const at = path.lastIndexOf("/") + 1;
    return newFileNameProblem(path.slice(0, at), path.slice(at), files) ?? onCreateFile(path);
  };
  const state = useFileTreeState({
    onCreateFile: createFile,
    onCreateFolder,
    onRename,
    onDelete,
    protectedPaths,
  });
  // Cancelling the name box (Escape) hands focus back to the button that opened it.
  const cancelNewFile = (v: string | null) => {
    state.setNewFileAt(v);
    if (v === null) newFileButtonRef.current?.focus();
  };

  const setExpanded = (folder: string, open: boolean) => {
    setIsFolderExpanded((prev) => ({ ...prev, [folder]: open }));
  };
  const toggleFolder = (folder: string) => {
    setExpanded(folder, isFolderExpanded[folder] === false);
  };

  const treeNodes = buildFileTree(files);
  const items = visibleTreeItems(treeNodes, isFolderExpanded);
  const treeRef = useRef<HTMLDivElement>(null);
  const [focusedPath, setFocusedPath] = useState<string | null>(null);
  // One row is in the Tab order: the one last focused, else the open file, else the first row.
  const tabStopPath =
    (focusedPath !== null && items.some((it) => it.path === focusedPath) && focusedPath) ||
    (items.some((it) => it.path === activeFile) && activeFile) ||
    items[0]?.path ||
    "";

  const rowElement = (path: string) =>
    [...(treeRef.current?.querySelectorAll<HTMLElement>('[role="treeitem"][data-path]') ?? [])].find(
      (el) => el.dataset.path === path,
    );
  const focusRow = (path: string) => {
    setFocusedPath(path);
    rowElement(path)?.focus();
  };

  // When the inline rename closes, focus goes back to the tree rather than to the page.
  const wasEditing = useRef(false);
  useEffect(() => {
    const editing = state.editingPath !== null;
    if (wasEditing.current && !editing) {
      const active = document.activeElement;
      if (!active || active === document.body) rowElement(tabStopPath)?.focus();
    }
    wasEditing.current = editing;
  });

  const openMenuFor = (path: string, isFolder: boolean, row: HTMLElement) => {
    const rect = (row.querySelector(".filetree-node") ?? row).getBoundingClientRect();
    const prefix = isFolder ? `${path}/` : path.includes("/") ? path.replace(/[^/]+$/, "") : "";
    state.openMenuAt(rect.left + 16, rect.bottom, prefix, { path, isFolder });
  };

  const onTreeKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const row = e.target as HTMLElement;
    if (row.getAttribute("role") !== "treeitem" || !row.dataset.path) return; // typing in a rename or new-file box
    const action = treeKeyAction(e.key, e.shiftKey, items, row.dataset.path);
    if (!action) return;
    e.preventDefault();
    e.stopPropagation();
    switch (action.kind) {
      case "focus":
        focusRow(action.path);
        break;
      case "expand":
        setExpanded(action.path, true);
        break;
      case "collapse":
        setExpanded(action.path, false);
        break;
      case "open":
        setActiveFile(action.path);
        break;
      case "rename":
      case "delete":
        // A lesson's protected test cannot be renamed or deleted; the context menu says why.
        if (state.isProtected(action.path, action.isFolder)) break;
        if (action.kind === "rename") state.startRename(action.path);
        else state.startDelete(action.path, action.isFolder);
        break;
      case "menu":
        openMenuFor(action.path, action.isFolder, row);
        break;
    }
  };

  return (
    <div className="filetree-container" onContextMenu={(e) => state.openMenu(e, "")}>
      <FileTreeHeader
        newFileButtonRef={newFileButtonRef}
        onStartNewFile={() => state.startNewFile("")}
        onStartNewFolder={() => state.startNewFolder("")}
        onRefresh={onRefresh}
      />

      <div ref={treeRef} role="tree" aria-label="Project files" onKeyDown={onTreeKeyDown}>
        <FileTreeNodeList
          nodes={treeNodes}
          depth={0}
          activeFile={activeFile}
          setActiveFile={setActiveFile}
          isFolderExpanded={isFolderExpanded}
          toggleFolder={toggleFolder}
          tabStopPath={tabStopPath}
          onItemFocus={setFocusedPath}
          openMenuFor={openMenuFor}
          editingPath={state.editingPath}
          editingName={state.editingName}
          setEditingName={state.setEditingName}
          renameError={state.renameError}
          renameInputRef={state.renameInputRef}
          submitRename={state.submitRename}
          setEditingPath={state.setEditingPath}
          openMenu={state.openMenu}
          newFileAt={state.newFileAt}
          newFileName={state.newFileName}
          setNewFileName={state.setNewFileName}
          submitNewFile={state.submitNewFile}
          setNewFileAt={cancelNewFile}
          createFileError={state.createFileError}
          fileInputRef={state.fileInputRef}
          newFolderAt={state.newFolderAt}
          newFolderName={state.newFolderName}
          setNewFolderName={state.setNewFolderName}
          submitNewFolder={state.submitNewFolder}
          setNewFolderAt={state.setNewFolderAt}
          createFolderError={state.createFolderError}
          folderInputRef={state.folderInputRef}
        />
      </div>

      <FileTreeModals state={state} cancelNewFile={() => cancelNewFile(null)} />
    </div>
  );
}
