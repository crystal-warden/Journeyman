/**
 * Build the file-tree structure from a flat list of workspace-relative paths — pure, so the
 * grouping/ordering rules are testable without rendering. Folders sort before files, both
 * alphabetical; nesting is arbitrary depth (`src/garden/vegetables.rs` is a ch07 reality).
 */

export interface TreeNode {
  name: string;
  /** Full workspace-relative path ("src/garden" for folders, "src/main.rs" for files). */
  path: string;
  /** Present exactly when this node is a folder. */
  children?: TreeNode[];
}

interface Dir {
  dirs: Map<string, Dir>;
  files: Set<string>;
}

function populateDirStructure(paths: readonly string[]): Dir {
  const root: Dir = { dirs: new Map(), files: new Set() };

  for (const path of paths) {
    if (!path) continue;

    const isFolder = path.endsWith("/");
    const segments = isFolder ? path.slice(0, -1).split("/").filter(Boolean) : path.split("/").filter(Boolean);

    if (segments.length === 0 && !isFolder) continue;

    let dir = root;
    const folderSegments = isFolder ? segments : segments.slice(0, -1);

    for (const segment of folderSegments) {
      if (!dir.dirs.has(segment)) {
        dir.dirs.set(segment, { dirs: new Map(), files: new Set() });
      }
      dir = dir.dirs.get(segment)!;
    }

    if (!isFolder && segments.length > 0) {
      dir.files.add(segments[segments.length - 1]);
    }
  }
  return root;
}

function convertDirToNodes(dir: Dir, prefix: string): TreeNode[] {
  const isCapMarker = (name: string) => name === "… more files not shown" || name === "... more files not shown";

  const folders = [...dir.dirs.keys()].sort().map((name) => ({
    name,
    path: prefix + name,
    children: convertDirToNodes(dir.dirs.get(name)!, `${prefix}${name}/`),
  }));

  const regularFiles = [...dir.files].filter((n) => !isCapMarker(n)).sort();
  const capMarkers = [...dir.files].filter((n) => isCapMarker(n));

  const files = regularFiles.map((name) => ({
    name,
    path: prefix + name,
  }));

  for (const marker of capMarkers) {
    files.push({
      name: marker,
      path: prefix ? `${prefix}${marker}` : marker,
    });
  }

  return [...folders, ...files];
}

export function buildFileTree(paths: readonly string[]): TreeNode[] {
  const root = populateDirStructure(paths);
  return convertDirToNodes(root, "");
}

export function isCapMarkerName(name: string): boolean {
  return name === "… more files not shown" || name === "... more files not shown";
}

/** One row of the tree as the keyboard sees it: shown, in display order, with its parent folder. */
export interface VisibleTreeItem {
  path: string;
  isFolder: boolean;
  /** The parent folder's path, or null at the top level. */
  parent: string | null;
  expanded: boolean;
}

/**
 * The rows a person can reach, top to bottom: every node whose ancestors are all expanded, without the
 * "more files not shown" marker. A folder is expanded unless `isFolderExpanded` says false.
 */
export function visibleTreeItems(
  nodes: readonly TreeNode[],
  isFolderExpanded: Record<string, boolean>,
  parent: string | null = null,
): VisibleTreeItem[] {
  const out: VisibleTreeItem[] = [];
  for (const node of nodes) {
    if (isCapMarkerName(node.name)) continue;
    const isFolder = !!node.children;
    const expanded = isFolder && isFolderExpanded[node.path] !== false;
    out.push({ path: node.path, isFolder, parent, expanded });
    if (expanded && node.children) out.push(...visibleTreeItems(node.children, isFolderExpanded, node.path));
  }
  return out;
}

/** What a key does in the tree, following the WAI-ARIA tree view pattern. */
export type TreeKeyAction =
  | { kind: "focus"; path: string }
  | { kind: "expand"; path: string }
  | { kind: "collapse"; path: string }
  | { kind: "open"; path: string }
  | { kind: "rename"; path: string; isFolder: boolean }
  | { kind: "delete"; path: string; isFolder: boolean }
  | { kind: "menu"; path: string; isFolder: boolean }
  | null;

/**
 * The action for one key press on the focused row `current`: Up and Down move, Right expands a closed
 * folder or moves into an open one, Left collapses an open folder or moves to the parent, Home and End
 * jump, Enter and Space open a file or toggle a folder, F2 renames, Delete asks to delete, and Shift+F10
 * or the Context Menu key opens the row's menu.
 */
export function treeKeyAction(
  key: string,
  shiftKey: boolean,
  items: readonly VisibleTreeItem[],
  current: string,
): TreeKeyAction {
  if (items.length === 0) return null;
  const i = Math.max(
    0,
    items.findIndex((it) => it.path === current),
  );
  const item = items[i];
  switch (key) {
    case "ArrowDown":
      return i < items.length - 1 ? { kind: "focus", path: items[i + 1].path } : null;
    case "ArrowUp":
      return i > 0 ? { kind: "focus", path: items[i - 1].path } : null;
    case "Home":
      return { kind: "focus", path: items[0].path };
    case "End":
      return { kind: "focus", path: items[items.length - 1].path };
    case "ArrowRight":
      if (!item.isFolder) return null;
      if (!item.expanded) return { kind: "expand", path: item.path };
      return items[i + 1]?.parent === item.path ? { kind: "focus", path: items[i + 1].path } : null;
    case "ArrowLeft":
      if (item.isFolder && item.expanded) return { kind: "collapse", path: item.path };
      return item.parent !== null ? { kind: "focus", path: item.parent } : null;
    case "Enter":
    case " ":
      return item.isFolder
        ? { kind: item.expanded ? "collapse" : "expand", path: item.path }
        : { kind: "open", path: item.path };
    case "F2":
      return { kind: "rename", path: item.path, isFolder: item.isFolder };
    case "Delete":
      return { kind: "delete", path: item.path, isFolder: item.isFolder };
    case "F10":
      return shiftKey ? { kind: "menu", path: item.path, isFolder: item.isFolder } : null;
    case "ContextMenu":
      return { kind: "menu", path: item.path, isFolder: item.isFolder };
    default:
      return null;
  }
}

/**
 * A plain refusal for a name typed into the New file box, or null when it passes. The same rules the app enforces in
 * Rust (validate_workspace_rel_path: relative, letters digits . _ -, no hidden or plumbing folder), checked here first
 * so the learner reads a sentence rather than the command's raw message. Rust still checks again on every create.
 */
export function newFileNameProblem(prefix: string, name: string, existing: readonly string[]): string | null {
  const path = prefix + name;
  if (!name) return "Type a file name such as scratch.py.";
  if (path.length > 200) return "That name is too long. Use 200 characters or fewer.";
  if (name.startsWith("/") || name.includes("\\"))
    return "Use a name inside the workspace, with forward slashes, such as notes/scratch.py.";
  for (const segment of path.split("/")) {
    if (segment === "" || segment === "." || segment === "..")
      return "Each part of the name needs letters, digits, dots, underscores or hyphens.";
    if (!/^[A-Za-z0-9._-]+$/.test(segment))
      return `"${segment}" has a character a file name here cannot use. Use letters, digits, dots, underscores or hyphens.`;
  }
  if (path.startsWith(".")) return "Names that begin with a dot belong to the app, so pick another.";
  if (existing.includes(path)) return `${path} already exists. Pick another name, or open it from the list.`;
  return null;
}
