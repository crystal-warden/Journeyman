import { describe, expect, it } from "vitest";
import { MENTOR_ITEMS, helpActions, optionsActions } from "./helpActions";
import { menuSyncPayload } from "./useAppMenu";
import { menuActions } from "../../menu/menuTable";
import appSrc from "../../App.tsx?raw";
import menuRs from "../../../src-tauri/src/menu.rs?raw";

/** The mentor's items in an edition without a mentor: left out of the native menu bar, as of the toolbar. */
describe("the native menu in an edition without a mentor", () => {
  it("names the mentor's items, each one a real menu item", () => {
    const ids = menuActions().map((a) => a.id);
    for (const id of MENTOR_ITEMS) expect(ids, id).toContain(id);
    expect(MENTOR_ITEMS).toContain("app.testMentor");
  });

  it("are the items the toolbar leaves out when they are off", () => {
    const off = Object.fromEntries(MENTOR_ITEMS.map((id) => [id, false]));
    const shown = [...helpActions(off, false), ...optionsActions(off, false)].map((a) => a.id);
    for (const id of MENTOR_ITEMS) expect(shown).not.toContain(id);
  });

  it("sends the omitted ids to the menu with its state, in a fixed order, so a re-render sends nothing new", () => {
    const a = menuSyncPayload({ "run.run": true }, {}, ["help.checkAiText", "app.testMentor"]);
    const b = menuSyncPayload({ "run.run": true }, {}, ["app.testMentor", "help.checkAiText"]);
    expect(a).toBe(b);
    expect(JSON.parse(a)).toEqual({
      enabled: { "run.run": true },
      checked: {},
      omitted: ["app.testMentor", "help.checkAiText"],
    });
    expect(JSON.parse(menuSyncPayload({}, {}, [])).omitted).toEqual([]);
  });

  it("is what App asks for when the pack has no mentor, and nothing otherwise", () => {
    expect(appSrc).toContain("omitted: packHasNoMentor ? MENTOR_ITEMS : []");
  });

  it("is built again without them on the Rust side, not only greyed", () => {
    expect(menuRs).toMatch(/omitted: Option<Vec<String>>/);
    expect(menuRs).toMatch(/app\.set_menu\(menu\)/);
  });
});
