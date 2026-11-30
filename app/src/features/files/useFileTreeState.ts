import React, { useState, useRef, useEffect } from "react";
import type { ContextMenuTarget } from "./FileTreeContextMenu";

interface UseFileTreeStateProps {
  onCreateFile: (path: string) => Promise<string | null>;
  onCreateFolder?: (path: string) => Promise<string | null>;
  onRename: (from: string, to: string) => Promise<string | null>;
  onDelete: (path: string) => Promise<string | null>;
  protectedPaths?: Set<string>;
}

function useFileTreeInputState(
  onCreateFile: (path: string) => Promise<string | null>,
  onCreateFolder?: (path: string) => Promise<string | null>,
) {
  // The inline "New file" input state
  const [newFileAt, setNewFileAt] = useState<string | null>(null);
  const [newFileName, setNewFileName] = useState("");
  const [createFileError, setCreateFileError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // The inline "New folder" input state
  const [newFolderAt, setNewFolderAt] = useState<string | null>(null);
  const [newFolderName, setNewFolderName] = useState("");
  const [createFolderError, setCreateFolderError] = useState<string | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (newFileAt !== null) fileInputRef.current?.focus();
  }, [newFileAt]);

  useEffect(() => {
    if (newFolderAt !== null) folderInputRef.current?.focus();
  }, [newFolderAt]);

  const submitNewFile = async () => {
    const name = newFileName.trim();
    if (!name || newFileAt === null) return;
    const error = await onCreateFile(newFileAt + name);
    if (error) setCreateFileError(error);
    else {
      setNewFileAt(null);
      setNewFileName("");
      setCreateFileError(null);
    }
  };

  const submitNewFolder = async () => {
    const name = newFolderName.trim();
    if (!name || newFolderAt === null) return;
    if (onCreateFolder) {
      const error = await onCreateFolder(newFolderAt + name);
      if (error) {
        setCreateFolderError(error);
        return;
      }
    }
    setNewFolderAt(null);
    setNewFolderName("");
    setCreateFolderError(null);
  };

  return {
    newFileAt,
    setNewFileAt,
    newFileName,
    setNewFileName,
    createFileError,
    setCreateFileError,
    fileInputRef,
    submitNewFile,
    newFolderAt,
    setNewFolderAt,
    newFolderName,
    setNewFolderName,
    createFolderError,
    setCreateFolderError,
    folderInputRef,
    submitNewFolder,
  };
}

function useFileTreeEditState(
  onRename: (from: string, to: string) => Promise<string | null>,
  onDelete: (path: string) => Promise<string | null>,
) {
  // Inline rename state
  const [editingPath, setEditingPath] = useState<string | null>(null);
  const [editingName, setEditingName] = useState("");
  const [renameError, setRenameError] = useState<string | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);

  // In-app Delete confirmation state
  const [deletingNode, setDeletingNode] = useState<{ path: string; isFolder: boolean } | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const cancelDeleteRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (editingPath !== null) renameInputRef.current?.focus();
  }, [editingPath]);

  useEffect(() => {
    if (deletingNode !== null) cancelDeleteRef.current?.focus();
  }, [deletingNode]);

  const submitRename = async (path: string) => {
    const trimmed = editingName.trim();
    const current = path.split("/").pop() ?? path;
    if (!trimmed || trimmed === current) {
      setEditingPath(null);
      return;
    }
    const parent = path.includes("/") ? path.replace(/[^/]+$/, "") : "";
    const error = await onRename(path, parent + trimmed);
    if (error) setRenameError(error);
    else {
      setEditingPath(null);
      setEditingName("");
      setRenameError(null);
    }
  };

  const confirmDelete = async () => {
    if (!deletingNode) return;
    const error = await onDelete(deletingNode.path);
    if (error) setDeleteError(error);
    else {
      setDeletingNode(null);
      setDeleteError(null);
    }
  };

  return {
    editingPath,
    setEditingPath,
    editingName,
    setEditingName,
    renameError,
    setRenameError,
    renameInputRef,
    submitRename,
    deletingNode,
    setDeletingNode,
    deleteError,
    setDeleteError,
    cancelDeleteRef,
    confirmDelete,
  };
}

function useFileTreeGlobalEvents({
  menu,
  setMenu,
  edit,
  inputs,
}: {
  menu: { x: number; y: number; prefix: string; target: ContextMenuTarget | null } | null;
  setMenu: (m: null) => void;
  edit: ReturnType<typeof useFileTreeEditState>;
  inputs: ReturnType<typeof useFileTreeInputState>;
}) {
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, [menu, setMenu]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (edit.deletingNode) edit.setDeletingNode(null);
        if (menu) setMenu(null);
        if (edit.editingPath) edit.setEditingPath(null);
        if (inputs.newFileAt !== null) inputs.setNewFileAt(null);
        if (inputs.newFolderAt !== null) inputs.setNewFolderAt(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [edit, inputs, menu, setMenu]);
}

export function useFileTreeState({
  onCreateFile,
  onCreateFolder,
  onRename,
  onDelete,
  protectedPaths,
}: UseFileTreeStateProps) {
  const [menu, setMenu] = useState<{ x: number; y: number; prefix: string; target: ContextMenuTarget | null } | null>(
    null,
  );
  const inputs = useFileTreeInputState(onCreateFile, onCreateFolder);
  const edit = useFileTreeEditState(onRename, onDelete);
  useFileTreeGlobalEvents({ menu, setMenu, edit, inputs });

  const isProtected = (path: string, isFolder: boolean): boolean => {
    if (!protectedPaths || protectedPaths.size === 0) return false;
    if (!isFolder) return protectedPaths.has(path);
    return Array.from(protectedPaths).some((p) => p === path || p.startsWith(`${path}/`));
  };

  const openMenu = (e: React.MouseEvent, prefix: string, target: ContextMenuTarget | null = null) => {
    e.preventDefault();
    e.stopPropagation();
    setMenu({ x: e.clientX, y: e.clientY, prefix, target });
  };

  /** Opens the menu at a point the caller chose, for the keyboard (Shift+F10, the Context Menu key). */
  const openMenuAt = (x: number, y: number, prefix: string, target: ContextMenuTarget | null) => {
    setMenu({ x, y, prefix, target });
  };

  const startNewFile = (prefix: string) => {
    // Asking again while the box is open at that place keeps it, with what was typed, and puts the cursor back in it.
    if (inputs.newFileAt === prefix) {
      setMenu(null);
      inputs.fileInputRef.current?.focus();
      return;
    }
    setMenu(null);
    inputs.setNewFolderAt(null);
    edit.setEditingPath(null);
    inputs.setNewFileAt(prefix);
    inputs.setNewFileName("");
    inputs.setCreateFileError(null);
  };

  const startNewFolder = (prefix: string) => {
    setMenu(null);
    inputs.setNewFileAt(null);
    edit.setEditingPath(null);
    inputs.setNewFolderAt(prefix);
    inputs.setNewFolderName("");
    inputs.setCreateFolderError(null);
  };

  const startRename = (path: string) => {
    setMenu(null);
    inputs.setNewFileAt(null);
    inputs.setNewFolderAt(null);
    edit.setEditingPath(path);
    edit.setEditingName(path.split("/").pop() ?? path);
    edit.setRenameError(null);
  };

  const startDelete = (path: string, isFolder: boolean) => {
    setMenu(null);
    edit.setDeletingNode({ path, isFolder });
    edit.setDeleteError(null);
  };

  return {
    menu,
    setMenu,
    openMenu,
    openMenuAt,
    ...inputs,
    ...edit,
    startNewFile,
    startNewFolder,
    startRename,
    startDelete,
    isProtected,
  };
}
