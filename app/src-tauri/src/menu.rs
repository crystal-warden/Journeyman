//! The native menu bar, built from the same table the webview reads.
//!
//! The table is `src/menu/menus.json` in the frontend. It is compiled into the binary here and imported
//! by the webview for Help > Keyboard Shortcuts and the command palette, so the accelerator a learner
//! is shown is the one the menu carries; there is no second list to fall out of step.
//!
//! An action item does nothing in Rust: clicking it (or pressing its accelerator) emits `menu` to the
//! main window with the item's id, and the webview calls the action that already exists for it
//! (src/features/app/useAppMenu.ts). Only the items the webview cannot do itself are handled here:
//! quitting and full screen. The Edit menu's Undo, Redo, Cut, Copy, Paste and Select All are the
//! platform's own items, which act on whatever has focus, so the editor and every text field keep
//! working. On macOS the menu is the app's menu bar; on Windows and Linux Tauri attaches the same menu
//! to each window.
//!
//! Most state the webview keeps in step by enabling, disabling and checking items. An item that does not
//! exist in the open pack at all (the mentor's items in an edition without a mentor) is left out instead,
//! as the toolbar and the command palette leave it out: the webview names those ids, and when the set
//! changes the menu bar is built again without them (`menu_sync`).

use std::collections::{HashMap, HashSet};
use std::sync::Mutex;

use serde::Deserialize;
use tauri::menu::{
  AboutMetadata, CheckMenuItem, Menu, MenuEvent, MenuItem, MenuItemKind, PredefinedMenuItem, Submenu,
};
use tauri::{AppHandle, Emitter, Manager, Runtime};

/// The table, as shipped. Parsed once per menu build; a malformed table fails the unit tests below.
const TABLE_JSON: &str = include_str!("../../src/menu/menus.json");

/// The event the webview listens for; its payload is the item id.
pub const MENU_EVENT: &str = "menu";

const QUIT: &str = "app.quit";
const FULLSCREEN: &str = "view.fullscreen";

#[derive(Debug, Deserialize)]
pub struct MenuTable {
  pub menus: Vec<MenuSpec>,
}

#[derive(Debug, Deserialize)]
pub struct MenuSpec {
  pub id: String,
  pub title: String,
  pub items: Vec<ItemSpec>,
}

/// One accelerator, or one per platform when the conventions differ (full screen is Control-Command-F
/// on a Mac and F11 elsewhere).
#[derive(Debug, Deserialize)]
#[serde(untagged)]
pub enum Accel {
  Same(String),
  Split { mac: String, other: String },
}

impl Accel {
  pub fn for_platform(&self, mac: bool) -> &str {
    match self {
      Accel::Same(a) => a,
      Accel::Split { mac: m, other } => if mac { m } else { other },
    }
  }
}

/// One table entry. Exactly one of `separator`, `predefined`, `submenu`, `todo` or `id` names its kind.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ItemSpec {
  pub id: Option<String>,
  pub label: Option<String>,
  pub accelerator: Option<Accel>,
  pub check: bool,
  pub native: bool,
  pub direct_only: bool,
  pub updater_only: bool,
  pub separator: bool,
  pub predefined: Option<String>,
  pub submenu: Option<String>,
  pub items: Vec<ItemSpec>,
  pub todo: Option<String>,
}

impl ItemSpec {
  /// Whether this build shows the item. A todo builds nothing; the store build leaves out what it
  /// compiles out (the debugger), and a build without the updater leaves out the item that asks it.
  pub fn included(&self, store_build: bool) -> bool {
    self.included_with(store_build, crate::flavor::UPDATER)
  }

  /// `included` for a stated updater feature, so a test can ask about either build.
  fn included_with(&self, store_build: bool, updater: bool) -> bool {
    self.todo.is_none() && !(store_build && self.direct_only) && !(self.updater_only && !updater)
  }

  /// Whether this build shows the item while the webview has `omitted` it (an item the open pack does not
  /// have, such as the mentor test in an edition without a mentor).
  pub fn shown(&self, store_build: bool, omitted: &HashSet<String>) -> bool {
    self.included(store_build) && !self.id.as_ref().is_some_and(|id| omitted.contains(id))
  }
}

pub fn table() -> MenuTable {
  serde_json::from_str(TABLE_JSON).expect("src/menu/menus.json is not a valid menu table")
}

fn append_items<R: Runtime>(
  app: &AppHandle<R>,
  parent: &Submenu<R>,
  items: &[ItemSpec],
  store_build: bool,
  omitted: &HashSet<String>,
) -> tauri::Result<()> {
  let mac = cfg!(target_os = "macos");
  for item in items.iter().filter(|i| i.shown(store_build, omitted)) {
    if item.separator {
      parent.append(&PredefinedMenuItem::separator(app)?)?;
    } else if let Some(kind) = item.predefined.as_deref() {
      let entry = match kind {
        "undo" => PredefinedMenuItem::undo(app, None)?,
        "redo" => PredefinedMenuItem::redo(app, None)?,
        "cut" => PredefinedMenuItem::cut(app, None)?,
        "copy" => PredefinedMenuItem::copy(app, None)?,
        "paste" => PredefinedMenuItem::paste(app, None)?,
        "selectAll" => PredefinedMenuItem::select_all(app, None)?,
        "about" => {
          let info = app.package_info();
          let meta = AboutMetadata {
            name: Some(info.name.clone()),
            version: Some(info.version.to_string()),
            ..Default::default()
          };
          PredefinedMenuItem::about(app, Some("About Journeyman"), Some(meta))?
        }
        other => {
          log::warn!("menu table: unknown predefined item {other}");
          continue;
        }
      };
      parent.append(&entry)?;
    } else if let Some(title) = item.submenu.as_deref() {
      let id = item.id.clone().unwrap_or_else(|| title.to_string());
      let sub = Submenu::with_id(app, id, title, true)?;
      append_items(app, &sub, &item.items, store_build, omitted)?;
      parent.append(&sub)?;
    } else if let Some(id) = item.id.as_deref() {
      let label = item.label.as_deref().unwrap_or(id);
      let accel = item.accelerator.as_ref().map(|a| a.for_platform(mac));
      if item.check {
        parent.append(&CheckMenuItem::with_id(app, id, label, true, false, accel)?)?;
      } else {
        parent.append(&MenuItem::with_id(app, id, label, true, accel)?)?;
      }
    }
  }
  Ok(())
}

/// Build the menu bar from the table, with every item. Called once, in setup.
pub fn build<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
  build_without(app, &HashSet::new())
}

/// Build the menu bar from the table, leaving out the `omitted` item ids.
fn build_without<R: Runtime>(app: &AppHandle<R>, omitted: &HashSet<String>) -> tauri::Result<Menu<R>> {
  let menu = Menu::new(app)?;
  for spec in table().menus {
    // On macOS the first submenu becomes the application menu, titled with the app's name.
    let sub = Submenu::with_id(app, &spec.id, &spec.title, true)?;
    append_items(app, &sub, &spec.items, crate::flavor::STORE_BUILD, omitted)?;
    menu.append(&sub)?;
  }
  Ok(menu)
}

/// The ids the menu bar was last built without. Setup builds it with every item.
static OMITTED: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// The omitted set as the webview sent it, in a fixed order with no repeats, so the same set never
/// rebuilds the menu twice.
fn normalised(ids: &[String]) -> Vec<String> {
  let mut out: Vec<String> = ids.to_vec();
  out.sort();
  out.dedup();
  out
}

/// A menu item was chosen. Quit and full screen happen here; every other id goes to the main window.
pub fn on_event<R: Runtime>(app: &AppHandle<R>, event: MenuEvent) {
  let id = event.id().0.as_str();
  match id {
    // `exit` runs the RunEvent::Exit path, which reaps the mentor sidecar.
    QUIT => app.exit(0),
    FULLSCREEN => {
      if let Some(window) = app.get_webview_window("main") {
        let on = window.is_fullscreen().unwrap_or(false);
        let _ = window.set_fullscreen(!on);
      }
    }
    _ => {
      if let Err(e) = app.emit_to("main", MENU_EVENT, id) {
        log::warn!("menu: could not deliver {id}: {e}");
      }
    }
  }
}

fn find<R: Runtime>(items: Vec<MenuItemKind<R>>, id: &str) -> Option<MenuItemKind<R>> {
  for item in items {
    if item.id().0 == id {
      return Some(item);
    }
    if let MenuItemKind::Submenu(sub) = &item {
      if let Some(found) = sub.items().ok().and_then(|children| find(children, id)) {
        return Some(found);
      }
    }
  }
  None
}

/// The webview keeps the menu's state in step with its own: which items apply now (no "Concept Map"
/// without a concept ledger, no Test without a test command) and which check marks show (theme, story
/// mode, the display toggles). Unknown ids are ignored, so an item the store build left out is no error.
///
/// `omitted` names the items the open pack does not have at all (the mentor's, in an edition without one).
/// When that set changes, the menu bar is built again without them and set in place of the old one, on
/// every platform; the enabled and checked state below is then applied to the new menu.
#[tauri::command]
pub fn menu_sync<R: Runtime>(
  app: AppHandle<R>,
  enabled: HashMap<String, bool>,
  checked: HashMap<String, bool>,
  omitted: Option<Vec<String>>,
) -> Result<(), String> {
  if let Some(ids) = omitted {
    let next = normalised(&ids);
    let mut current = OMITTED.lock().map_err(|e| e.to_string())?;
    if *current != next {
      let set: HashSet<String> = next.iter().cloned().collect();
      let menu = build_without(&app, &set).map_err(|e| e.to_string())?;
      app.set_menu(menu).map_err(|e| e.to_string())?;
      *current = next;
    }
  }
  let Some(menu) = app.menu() else { return Ok(()) };
  let items = menu.items().map_err(|e| e.to_string())?;
  for (id, on) in &enabled {
    match find(items.clone(), id) {
      Some(MenuItemKind::MenuItem(i)) => i.set_enabled(*on).map_err(|e| e.to_string())?,
      Some(MenuItemKind::Check(i)) => i.set_enabled(*on).map_err(|e| e.to_string())?,
      Some(MenuItemKind::Submenu(i)) => i.set_enabled(*on).map_err(|e| e.to_string())?,
      _ => {}
    }
  }
  for (id, on) in &checked {
    if let Some(MenuItemKind::Check(i)) = find(items.clone(), id) {
      i.set_checked(*on).map_err(|e| e.to_string())?;
    }
  }
  Ok(())
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::collections::HashSet;

  fn walk<'a>(items: &'a [ItemSpec], out: &mut Vec<&'a ItemSpec>) {
    for i in items {
      out.push(i);
      walk(&i.items, out);
    }
  }

  fn all_items(t: &MenuTable) -> Vec<&ItemSpec> {
    let mut out = Vec::new();
    for m in &t.menus {
      walk(&m.items, &mut out);
    }
    out
  }

  #[test]
  fn the_table_parses_and_names_each_item_once() {
    let t = table();
    assert_eq!(
      t.menus.iter().map(|m| m.title.as_str()).collect::<Vec<_>>(),
      ["Journeyman", "File", "Edit", "View", "Go", "Run", "Help"]
    );
    let mut seen = HashSet::new();
    for item in all_items(&t) {
      if let Some(id) = &item.id {
        assert!(seen.insert(id.clone()), "duplicate menu id {id}");
      }
    }
    assert!(seen.contains(QUIT) && seen.contains(FULLSCREEN));
  }

  /// Tauri drops an accelerator it cannot parse without a word (`parse().ok()`), so a typo in the
  /// table would ship a menu item with no shortcut while Help still listed one. Parse every one here
  /// with the same parser, for both platforms.
  #[test]
  fn every_accelerator_parses_on_every_platform() {
    for item in all_items(&table()) {
      if let Some(accel) = &item.accelerator {
        for mac in [true, false] {
          let text = accel.for_platform(mac);
          assert!(
            text.parse::<muda::accelerator::Accelerator>().is_ok(),
            "{:?}: accelerator {text:?} does not parse",
            item.id
          );
        }
      }
    }
  }

  #[test]
  fn no_two_items_share_an_accelerator() {
    for mac in [true, false] {
      let mut seen = HashSet::new();
      for item in all_items(&table()) {
        if let Some(accel) = &item.accelerator {
          let key = accel.for_platform(mac).to_ascii_lowercase();
          assert!(seen.insert(key.clone()), "{key} is bound twice (mac: {mac})");
        }
      }
    }
  }

  /// The ids a build shows, in table order: what `append_items` appends, without a window to build in.
  fn shown_ids(t: &MenuTable, store_build: bool, omitted: &HashSet<String>) -> Vec<String> {
    fn walk_shown(items: &[ItemSpec], store_build: bool, omitted: &HashSet<String>, out: &mut Vec<String>) {
      for i in items.iter().filter(|i| i.shown(store_build, omitted)) {
        if let Some(id) = &i.id {
          out.push(id.clone());
        }
        walk_shown(&i.items, store_build, omitted, out);
      }
    }
    let mut out = Vec::new();
    for m in &t.menus {
      walk_shown(&m.items, store_build, omitted, &mut out);
    }
    out
  }

  #[test]
  fn an_omitted_item_is_left_out_of_the_menu_and_nothing_else_is() {
    // An edition without a mentor: the webview omits the mentor test (and the mentor's Help items), and
    // the menu is built without them rather than showing them greyed.
    let t = table();
    let none = HashSet::new();
    let omitted: HashSet<String> =
      ["app.testMentor", "help.checkAiText", "help.askMentor"].iter().map(|s| s.to_string()).collect();
    for store_build in [false, true] {
      let all = shown_ids(&t, store_build, &none);
      assert!(all.contains(&"app.testMentor".to_string()));
      let without = shown_ids(&t, store_build, &omitted);
      assert!(!without.contains(&"app.testMentor".to_string()));
      assert!(!without.contains(&"help.checkAiText".to_string()));
      let expected: Vec<String> = all.iter().filter(|id| !omitted.contains(*id)).cloned().collect();
      assert_eq!(without, expected, "only the omitted ids leave (store build: {store_build})");
    }
  }

  #[test]
  fn check_for_updates_is_offered_only_by_a_build_with_the_updater() {
    let t = table();
    let items = all_items(&t);
    let check = items.iter().find(|i| i.id.as_deref() == Some("help.checkUpdates")).unwrap();
    assert!(check.updater_only);
    assert!(!check.included_with(false, false));
    assert!(check.included_with(false, true));
    assert!(!check.included_with(true, true), "the store build never updates itself");
    assert_eq!(check.included(false), crate::flavor::UPDATER);
  }

  #[test]
  fn the_same_omitted_set_in_any_order_is_one_set() {
    let a = normalised(&["help.askMentor".into(), "app.testMentor".into(), "app.testMentor".into()]);
    let b = normalised(&["app.testMentor".into(), "help.askMentor".into()]);
    assert_eq!(a, b);
    assert!(normalised(&[]).is_empty());
  }

  #[test]
  fn the_store_build_keeps_debug_and_todos_build_nothing() {
    // Debug stays in the store build: the Python debugger runs inside the learner's program. The webview disables
    // it there for a pack whose debugger is lldb (App.tsx, menuEnabled).
    let t = table();
    let items = all_items(&t);
    let debug = items.iter().find(|i| i.id.as_deref() == Some("run.debug")).unwrap();
    assert!(debug.included(false));
    assert!(debug.included(true));
    let todos: Vec<_> = items.iter().filter(|i| i.todo.is_some()).collect();
    assert!(!todos.is_empty());
    assert!(todos.iter().all(|i| !i.included(false) && !i.included(true)));
  }
}
