import { useEffect, useRef } from "react";

export interface ContextMenuTarget {
  path: string;
  isFolder: boolean;
}

interface FileTreeContextMenuProps {
  menu: {
    x: number;
    y: number;
    prefix: string;
    target: ContextMenuTarget | null;
  };
  isProtected: (path: string, isFolder: boolean) => boolean;
  startNewFile: (prefix: string) => void;
  startNewFolder: (prefix: string) => void;
  startRename: (path: string) => void;
  startDelete: (path: string, isFolder: boolean) => void;
}

function ContextMenuTargetActions({
  target,
  isProtected,
  startRename,
  startDelete,
}: {
  target: ContextMenuTarget;
  isProtected: (path: string, isFolder: boolean) => boolean;
  startRename: (path: string) => void;
  startDelete: (path: string, isFolder: boolean) => void;
}) {
  const protectedItem = isProtected(target.path, target.isFolder);
  const reason = "This acceptance test belongs to the lesson and is restored before every test run.";

  return (
    <>
      <button
        role="menuitem"
        className="btn"
        disabled={protectedItem}
        title={protectedItem ? reason : undefined}
        style={{
          fontSize: "0.8rem",
          padding: "2px 10px",
          textAlign: "left",
          opacity: protectedItem ? 0.5 : 1,
        }}
        onClick={() => {
          if (protectedItem) return;
          startRename(target.path);
        }}
      >
        Rename…
      </button>
      <button
        role="menuitem"
        className="btn"
        disabled={protectedItem}
        title={protectedItem ? reason : undefined}
        style={{
          fontSize: "0.8rem",
          padding: "2px 10px",
          textAlign: "left",
          color: protectedItem ? "var(--text-muted)" : "var(--warning-color, #ef4444)",
          opacity: protectedItem ? 0.5 : 1,
        }}
        onClick={() => {
          if (protectedItem) return;
          startDelete(target.path, target.isFolder);
        }}
      >
        Delete
      </button>
      {protectedItem && (
        <div
          style={{
            fontSize: "0.7rem",
            color: "var(--text-muted)",
            padding: "4px 10px 2px",
            maxWidth: "180px",
            lineHeight: 1.2,
          }}
        >
          {reason}
        </div>
      )}
    </>
  );
}

export function FileTreeContextMenu({
  menu,
  isProtected,
  startNewFile,
  startNewFolder,
  startRename,
  startDelete,
}: FileTreeContextMenuProps) {
  // A menu takes focus when it opens (its first item), moves with the arrow keys, and gives focus back on close.
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus();
    return () => before?.focus?.();
  }, []);
  const onKeyDown = (e: React.KeyboardEvent) => {
    const items = [...(ref.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)') ?? [])];
    const i = items.indexOf(document.activeElement as HTMLElement);
    const to =
      e.key === "ArrowDown"
        ? (i + 1) % items.length
        : e.key === "ArrowUp"
          ? (i - 1 + items.length) % items.length
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? items.length - 1
              : -1;
    if (to >= 0 && items.length) {
      e.preventDefault();
      items[to].focus();
    }
  };
  return (
    <div
      ref={ref}
      role="menu"
      aria-label="File actions"
      onKeyDown={onKeyDown}
      style={{
        position: "fixed",
        left: menu.x,
        top: menu.y,
        background: "var(--bg-panel)",
        border: "1px solid var(--border-color)",
        borderRadius: "6px",
        padding: "4px",
        zIndex: 50,
        display: "flex",
        flexDirection: "column",
        gap: "2px",
        minWidth: "140px",
      }}
    >
      <button
        role="menuitem"
        className="btn"
        style={{ fontSize: "0.8rem", padding: "2px 10px", textAlign: "left" }}
        onClick={() => startNewFile(menu.prefix)}
      >
        New file{menu.prefix ? ` in ${menu.prefix}` : ""}…
      </button>
      <button
        role="menuitem"
        className="btn"
        style={{ fontSize: "0.8rem", padding: "2px 10px", textAlign: "left" }}
        onClick={() => startNewFolder(menu.prefix)}
      >
        New folder{menu.prefix ? ` in ${menu.prefix}` : ""}…
      </button>
      {menu.target && (
        <ContextMenuTargetActions
          target={menu.target}
          isProtected={isProtected}
          startRename={startRename}
          startDelete={startDelete}
        />
      )}
    </div>
  );
}
