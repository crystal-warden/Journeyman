import React from "react";
import { isCapMarkerName, type TreeNode } from "./fileTreeModel";
import { NewFileInput, NewFolderInput } from "./FileTreeInputs";
import type { ContextMenuTarget } from "./FileTreeContextMenu";

export interface FileTreeNodeListProps {
  nodes: TreeNode[];
  depth: number;
  activeFile: string;
  setActiveFile: (file: string) => void;
  isFolderExpanded: Record<string, boolean>;
  toggleFolder: (path: string) => void;
  /** The one row that is in the Tab order (the roving tab stop). */
  tabStopPath: string;
  /** Called when a row takes focus, by click or by key, so it becomes the tab stop. */
  onItemFocus: (path: string) => void;
  /** Opens the row's context menu beside the row, for a menu the keyboard asked for. */
  openMenuFor: (path: string, isFolder: boolean, row: HTMLElement) => void;
  editingPath: string | null;
  editingName: string;
  setEditingName: (val: string) => void;
  renameError: string | null;
  renameInputRef: React.RefObject<HTMLInputElement | null>;
  submitRename: (path: string) => Promise<void>;
  setEditingPath: (path: string | null) => void;
  openMenu: (e: React.MouseEvent, prefix: string, target: ContextMenuTarget | null) => void;
  newFileAt: string | null;
  newFileName: string;
  setNewFileName: (val: string) => void;
  submitNewFile: () => Promise<void>;
  setNewFileAt: (path: string | null) => void;
  createFileError: string | null;
  fileInputRef: React.RefObject<HTMLInputElement | null>;
  newFolderAt: string | null;
  newFolderName: string;
  setNewFolderName: (val: string) => void;
  submitNewFolder: () => Promise<void>;
  setNewFolderAt: (path: string | null) => void;
  createFolderError: string | null;
  folderInputRef: React.RefObject<HTMLInputElement | null>;
}

function InlineRenameInput({
  renameInputRef,
  editingName,
  setEditingName,
  submitRename,
  setEditingPath,
  nodePath,
  nodeName,
  isFolder,
  depth,
  renameError,
}: {
  renameInputRef: React.RefObject<HTMLInputElement | null>;
  editingName: string;
  setEditingName: (val: string) => void;
  submitRename: (path: string) => Promise<void>;
  setEditingPath: (path: string | null) => void;
  nodePath: string;
  nodeName: string;
  isFolder: boolean;
  depth: number;
  renameError: string | null;
}) {
  return (
    <div style={{ padding: "2px 0", marginLeft: depth > 0 ? "4px" : "0" }}>
      <input
        ref={renameInputRef}
        type="text"
        value={editingName}
        onChange={(e) => setEditingName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") void submitRename(nodePath);
          if (e.key === "Escape") setEditingPath(null);
        }}
        aria-label={`Rename ${isFolder ? "folder" : "file"} ${nodeName}`}
        style={{ width: "90%", fontSize: "0.8rem", padding: "2px 6px" }}
      />
      {renameError && (
        <div role="status" style={{ fontSize: "0.72rem", color: "var(--warning-color)" }}>
          {renameError}
        </div>
      )}
    </div>
  );
}

/**
 * The treeitem element and the handlers every row shares. The treeitem wraps its own row and, for an
 * open folder, the group of its children, as the ARIA tree pattern asks; the visible row inside it keeps
 * the old look, and the focus ring is drawn on that row (`.filetree-item:focus-visible > .filetree-node`).
 * A context menu event with no pointer position (Shift+F10, the Context Menu key) opens beside the row.
 */
function treeItemProps(node: TreeNode, isFolder: boolean, props: FileTreeNodeListProps, prefix: string) {
  const { depth, tabStopPath, onItemFocus, openMenu, openMenuFor } = props;
  return {
    role: "treeitem",
    className: "filetree-item",
    "data-path": node.path,
    "aria-level": depth + 1,
    "aria-label": node.name,
    tabIndex: node.path === tabStopPath ? 0 : -1,
    onFocus: (e: React.FocusEvent<HTMLElement>) => {
      if (e.target === e.currentTarget) onItemFocus(node.path);
    },
    onContextMenu: (e: React.MouseEvent<HTMLElement>) => {
      if (e.clientX === 0 && e.clientY === 0) {
        e.preventDefault();
        e.stopPropagation();
        openMenuFor(node.path, isFolder, e.currentTarget);
        return;
      }
      openMenu(e, prefix, { path: node.path, isFolder });
    },
  } as const;
}

function FolderTreeNode({ node, props }: { node: TreeNode; props: FileTreeNodeListProps }) {
  const {
    depth,
    isFolderExpanded,
    toggleFolder,
    editingPath,
    editingName,
    setEditingName,
    renameError,
    renameInputRef,
    submitRename,
    setEditingPath,
    newFileAt,
    newFileName,
    setNewFileName,
    submitNewFile,
    setNewFileAt,
    createFileError,
    fileInputRef,
    newFolderAt,
    newFolderName,
    setNewFolderName,
    submitNewFolder,
    setNewFolderAt,
    createFolderError,
    folderInputRef,
  } = props;

  const isExpanded = isFolderExpanded[node.path] !== false;

  return (
    <div {...treeItemProps(node, true, props, `${node.path}/`)} aria-expanded={isExpanded}>
      {editingPath === node.path ? (
        <InlineRenameInput
          renameInputRef={renameInputRef}
          editingName={editingName}
          setEditingName={setEditingName}
          submitRename={submitRename}
          setEditingPath={setEditingPath}
          nodePath={node.path}
          nodeName={node.name}
          isFolder={true}
          depth={depth}
          renameError={renameError}
        />
      ) : (
        <div className="filetree-node filetree-node-folder" onClick={() => toggleFolder(node.path)} title={node.path}>
          <span aria-hidden="true">{isExpanded ? "📂" : "📁"} </span>
          {node.name}
        </div>
      )}

      {isExpanded && node.children && (
        <div role="group" style={{ marginLeft: "12px" }}>
          <FileTreeNodeList {...props} nodes={node.children} depth={depth + 1} />
          {newFileAt === `${node.path}/` && (
            <NewFileInput
              fileInputRef={fileInputRef}
              newFileName={newFileName}
              setNewFileName={setNewFileName}
              submitNewFile={submitNewFile}
              cancelNewFile={() => setNewFileAt(null)}
              newFileAt={newFileAt}
              createFileError={createFileError}
            />
          )}
          {newFolderAt === `${node.path}/` && (
            <NewFolderInput
              folderInputRef={folderInputRef}
              newFolderName={newFolderName}
              setNewFolderName={setNewFolderName}
              submitNewFolder={submitNewFolder}
              cancelNewFolder={() => setNewFolderAt(null)}
              newFolderAt={newFolderAt}
              createFolderError={createFolderError}
            />
          )}
        </div>
      )}
    </div>
  );
}

function FileTreeNode({ node, props }: { node: TreeNode; props: FileTreeNodeListProps }) {
  const {
    depth,
    activeFile,
    setActiveFile,
    editingPath,
    editingName,
    setEditingName,
    renameError,
    renameInputRef,
    submitRename,
    setEditingPath,
  } = props;
  const prefix = node.path.includes("/") ? node.path.replace(/[^/]+$/, "") : "";
  const selected = activeFile === node.path;

  return (
    <div {...treeItemProps(node, false, props, prefix)} aria-selected={selected}>
      {editingPath === node.path ? (
        <InlineRenameInput
          renameInputRef={renameInputRef}
          editingName={editingName}
          setEditingName={setEditingName}
          submitRename={submitRename}
          setEditingPath={setEditingPath}
          nodePath={node.path}
          nodeName={node.name}
          isFolder={false}
          depth={depth}
          renameError={renameError}
        />
      ) : (
        <div
          className={`filetree-node ${selected ? "active" : ""}`}
          data-qa={`file-tree-item-${node.path}`}
          onClick={() => setActiveFile(node.path)}
          title={node.path}
        >
          <span aria-hidden="true">📄 </span>
          {node.name}
        </div>
      )}
    </div>
  );
}

/** The rows of one level of the tree; the caller supplies the `tree` or `group` element around them. */
export function FileTreeNodeList(props: FileTreeNodeListProps) {
  const { nodes, depth } = props;

  return (
    <>
      {nodes.map((node) => {
        if (isCapMarkerName(node.name)) {
          return (
            <div
              key={node.path}
              role="treeitem"
              aria-level={depth + 1}
              aria-disabled="true"
              aria-selected={false}
              style={{
                fontSize: "0.8rem",
                fontStyle: "italic",
                color: "var(--text-muted)",
                padding: "2px 6px",
              }}
            >
              {node.name}
            </div>
          );
        }

        if (node.children) {
          return <FolderTreeNode key={node.path} node={node} props={props} />;
        }

        return <FileTreeNode key={node.path} node={node} props={props} />;
      })}
    </>
  );
}
