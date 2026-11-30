import type { CSSProperties, ReactNode } from "react";
import { onTabListKey } from "../../a11y/tabs";
import { EmptyTabPanel } from "../../a11y/EmptyTabPanel";
import { WORKSPACE_PANELS, WORKSPACE_TABS, type WorkspaceMode } from "./workspaceMode";

const MODES: { mode: WorkspaceMode; label: string }[] = [
  { mode: "editor", label: "Editor" },
  { mode: "flowlab", label: "Flow Lab" },
];

/**
 * The switch between the code editor and Flow Lab at the top of the middle column: a tab list with one Tab stop,
 * whose arrow keys, Home and End move between the two, each tab naming the panel it shows.
 */
export function WorkspaceModeTabs({ mode, setMode }: { mode: WorkspaceMode; setMode: (m: WorkspaceMode) => void }) {
  const current = Math.max(
    0,
    MODES.findIndex((m) => m.mode === mode),
  );
  const ids = MODES.map((m) => WORKSPACE_TABS[m.mode]);
  return (
    <div className="workspace-mode-toggle" role="tablist" aria-label="Workspace surface">
      {MODES.map((m, i) => (
        <button
          key={m.mode}
          type="button"
          role="tab"
          id={WORKSPACE_TABS[m.mode]}
          aria-selected={mode === m.mode}
          aria-controls={WORKSPACE_PANELS[m.mode]}
          tabIndex={i === current ? 0 : -1}
          className={`workspace-mode-tab${mode === m.mode ? " active" : ""}`}
          onClick={() => setMode(m.mode)}
          onKeyDown={(e) => onTabListKey(e, ids, current, (k) => setMode(MODES[k].mode))}
        >
          {m.label}
        </button>
      ))}
    </div>
  );
}

/**
 * The top of the middle column: the editor, or for a pack that uses Flow Lab, the switch and the surface it chose.
 * Only the chosen surface mounts; the other keeps an empty panel so its tab names something in the window. A pack
 * without Flow Lab has no tabs, and the editor is a plain container as before.
 */
export function WorkspaceSurface({
  usesFlowLab,
  mode,
  setMode,
  editor,
  flowLab,
  style,
}: {
  usesFlowLab: boolean;
  mode: WorkspaceMode;
  setMode: (m: WorkspaceMode) => void;
  editor: ReactNode;
  flowLab: ReactNode;
  style: CSSProperties;
}) {
  const panel = (m: WorkspaceMode) =>
    usesFlowLab ? { id: WORKSPACE_PANELS[m], role: "tabpanel", "aria-labelledby": WORKSPACE_TABS[m] } : {};
  return (
    <>
      {usesFlowLab && <WorkspaceModeTabs mode={mode} setMode={setMode} />}
      {usesFlowLab && mode === "flowlab" ? (
        <>
          <EmptyTabPanel id={WORKSPACE_PANELS.editor} labelledBy={WORKSPACE_TABS.editor} />
          <div className="flow-lab-workspace" style={style} {...panel("flowlab")}>
            {flowLab}
          </div>
        </>
      ) : (
        <>
          {usesFlowLab && <EmptyTabPanel id={WORKSPACE_PANELS.flowlab} labelledBy={WORKSPACE_TABS.flowlab} />}
          <div style={{ display: "flex", flex: 1, overflow: "hidden", ...style }} {...panel("editor")}>
            {editor}
          </div>
        </>
      )}
    </>
  );
}
