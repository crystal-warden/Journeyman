/** The one panel every open-file tab controls: the editor, which shows whichever file's tab is selected. */
export const EDITOR_TABPANEL_ID = "editor-tabpanel";
/** A tab's id by its place in the row. Paths can hold spaces, which an id reference cannot. */
export const editorTabId = (index: number) => `editor-tab-${index}`;
