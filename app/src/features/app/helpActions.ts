import { toolbarActions, type MenuAction } from "../../menu/menuTable";

/** The mentor's items: in an edition without a mentor they are left out of the native menu bar too, not greyed. */
export const MENTOR_ITEMS: readonly string[] = ["help.askMentor", "help.checkAiText", "app.testMentor"];

/** Toolbar items that are left out, not greyed, when they do not apply: the mentor's, in a pack with no mentor. */
const HIDDEN_WHEN_OFF = new Set(MENTOR_ITEMS);

/** A toolbar group's items, with those that do not apply left out. */
function visibleActions(
  group: "help" | "options",
  enabled: Record<string, boolean>,
  storeBuild: boolean,
  updater: boolean,
): MenuAction[] {
  return toolbarActions(group, { storeBuild, updater }).filter(
    (a) => enabled[a.id] !== false || !HIDDEN_WHEN_OFF.has(a.id),
  );
}

/** The Help menu's items: those that do not apply are left out (the mentor's items in a pack with no mentor). */
export function helpActions(enabled: Record<string, boolean>, storeBuild: boolean, updater = false): MenuAction[] {
  return visibleActions("help", enabled, storeBuild, updater);
}

/** The Options section's items: Open Library first, since it left the top bar for here, then
 *  the rest in menu order; the mentor test is left out in a pack with no mentor. */
export function optionsActions(enabled: Record<string, boolean>, storeBuild: boolean, updater = false): MenuAction[] {
  const all = visibleActions("options", enabled, storeBuild, updater);
  return [...all.filter((a) => a.id === "file.library"), ...all.filter((a) => a.id !== "file.library")];
}
