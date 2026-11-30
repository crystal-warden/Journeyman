import type { ReaderTab } from "../types";

/**
 * Where focus lands when a View shortcut opens a panel (Cmd/Ctrl+1 and 2, and their menu items). Switching the tab
 * alone left focus where it was, so a keyboard or screen-reader learner heard nothing and had to find the panel by Tab.
 * Each panel names the places to try in order: the tab that now shows it, or its first heading when it has no tab.
 */
export const PANEL_FOCUS: Readonly<Record<string, readonly string[]>> = {
  "view.reader": ["#tab-ereader", "#ereader-content-panel h2"],
  // The Browser tab has no View shortcut; the command palette opens it the same way.
  "view.browser": ["#tab-browser"],
  // The lesson's title button heads the lesson; without a lesson on this page, the Lesson tab or the column's first
  // heading (the Stuck? panel's).
  "view.guided": ['[data-qa="lesson-toggle"]', "#tab-lesson", ".help-column h2, .help-column h3"],
};

/** Focus the first of `selectors` that is in the window and not hidden. Returns whether one took focus. */
export function focusFirst(selectors: readonly string[], doc: Document = document): boolean {
  for (const sel of selectors) {
    const el = doc.querySelector<HTMLElement>(sel);
    if (!el || el.closest("[hidden]")) continue;
    // A heading is not focusable of itself; it takes focus from a script only.
    if (/^H[1-6]$/.test(el.tagName) && !el.hasAttribute("tabindex")) el.setAttribute("tabindex", "-1");
    el.focus();
    if (doc.activeElement === el) return true;
  }
  return false;
}

/**
 * Focus the panel a View action opened, once the render that shows it is in the window. A timeout, not a frame:
 * requestAnimationFrame does not fire in a hidden window. Tries for a few ticks in case the panel mounts late.
 */
export function focusPanelAfterRender(action: string, tries = 5): void {
  const selectors = PANEL_FOCUS[action];
  if (!selectors) return;
  const attempt = (left: number) => {
    if (!focusFirst(selectors) && left > 0) setTimeout(() => attempt(left - 1), 16);
  };
  setTimeout(() => attempt(tries), 0);
}

/** The reader tabs a View action or a palette entry opens, and the focus each moves to. */
const READER_TAB_FOCUS: Partial<Record<ReaderTab, string>> = { reader: "view.reader", browser: "view.browser" };

/**
 * Show a reader tab and move focus to it: the one route for the View shortcuts, their menu items and the command
 * palette's panel entries. The palette hands focus back to where it was as it closes, and this focus move runs after
 * that, so the learner lands on the tab they asked for rather than back in the editor.
 */
export function openReaderTab(tab: ReaderTab, show: (tab: ReaderTab) => void): void {
  show(tab);
  const action = READER_TAB_FOCUS[tab];
  if (action) focusPanelAfterRender(action);
}

/** True when nothing useful holds focus: the page body, or an element the close of a dialog removed. */
function focusIsLost(doc: Document): boolean {
  const el = doc.activeElement;
  return !el || el === doc.body || el === doc.documentElement || !doc.body.contains(el);
}

/**
 * Where focus lands when the first-run setup closes. "Start the first lesson" goes to the lesson's heading (the same
 * place as the View > Lesson shortcut). Finish and Escape leave focus on the control that had it before the setup
 * opened, which the dialog's hook restores as it unmounts, and when that control is gone (the first launch, where
 * nothing had focus) on the main region, which a screen reader announces as "main". Never on the page body, where a
 * keyboard learner starts again from the top of the window and a screen reader says nothing.
 * Runs after the render that removes the dialog; a timeout, not a frame, for the reason focusPanelAfterRender gives.
 */
export function focusAfterSetupClose(startLesson: boolean, doc: Document = document, tries = 6): void {
  const settle = (left: number) => {
    if (startLesson) {
      if (focusFirst(PANEL_FOCUS["view.guided"], doc)) return;
      if (left > 0) {
        setTimeout(() => settle(left - 1), 16);
        return;
      }
    }
    if (!focusIsLost(doc)) return;
    const main = doc.querySelector<HTMLElement>("main");
    if (main) {
      if (!main.hasAttribute("tabindex")) main.setAttribute("tabindex", "-1");
      main.focus();
    }
  };
  setTimeout(() => settle(tries), 0);
}
