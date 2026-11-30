export type WorkspaceMode = "editor" | "flowlab";

/** The tab and panel ids of the Editor and Flow Lab switch, shown only for a pack that uses Flow Lab. */
export const WORKSPACE_TABS: Record<WorkspaceMode, string> = {
  editor: "workspace-tab-editor",
  flowlab: "workspace-tab-flowlab",
};
export const WORKSPACE_PANELS: Record<WorkspaceMode, string> = {
  editor: "workspace-editor-panel",
  flowlab: "workspace-flowlab-panel",
};
