import { invoke } from "@tauri-apps/api/core";
import { usePythonDebugExtras } from "./features/debugger/pythonDebugger";
import { usePostmortem } from "./features/debugger/postmortem";
import { clip, wellFormed } from "./utils/clip";
import { isLocalUrl, useLocalPage } from "./features/browser/localPage";
import { listen } from "@tauri-apps/api/event";
import { useUiStore } from "./store/uiStore";

export interface QaAction {
  action:
    | "click"
    | "type"
    | "key"
    | "terminal"
    | "open_file"
    | "set_breakpoint"
    | "open_library"
    | "open_pack"
    | "browse"
    /** The same fingerprints from every platform's app (qaProbe.ts); answers at once, with `probe`. */
    | "probe";
  id?: string;
  text?: string;
  key?: string;
  /** Hold Ctrl with `key`: `{key: "c", ctrl: true}` interrupts a running program, as a learner would. */
  ctrl?: boolean;
  command?: string;
  path?: string;
  /** For `browse`: a page on this computer to open in the Browser tab. */
  url?: string;
  line?: number;
  /** 1-based terminal tab index (defaults to active tab). */
  tab?: number;
}

export interface QaBridgeSnapshot {
  active_pack: string | null;
  pack_version: string | null;
  library_open: boolean;
  /** The lesson on show: the one the learner's gates have reached, not the page being read. */
  lesson_id: string | null;
  /** The page on screen in the reader, which may be ahead of or behind the lesson. */
  page_id: string | null;
  step_id: string | null;
  step_text: string | null;
  /** What the learner can read on screen (lesson, dialogs, panels), truncated. */
  visible_text: string;
  terminal: {
    cwd: string;
    lines: string[];
    tabs: Array<{
      index: number;
      running: boolean;
      lastLines: string[];
    }>;
  };
  open_tabs: string[];
  active_file: string | null;
  file_content: string | null;
  /** The page the Browser tab shows, or null before one is opened (its content is another origin's, not readable). */
  browser_url: string | null;
  /** The open file's full length, and whether file_content is only its start: a driver that writes back a cut file
   *  loses its end (a 21k event log was cut and its hash chain broke). */
  file_length: number | null;
  file_content_truncated: boolean;
  diagnostics: unknown[];
  debugger: {
    active: boolean;
    stopped_file: string | null;
    stopped_line: number | null;
    stack: unknown[];
    variables: unknown;
    clt_message?: string | null;
    /** The Python debugger's watched expressions as last evaluated, and the post-mortem offer and its report. */
    watches?: unknown[];
    postmortem?: { offered: string | null; report: unknown | null };
  };
  checkpoint_state: unknown | null;
  controls: Array<{
    id: string;
    label: string;
    enabled: boolean;
  }>;
}

export interface QaBridgeContext {
  activePackId: string | null;
  packVersion: string | null;
  libraryOpen: boolean;
  lessonId: string | null;
  pageId: string | null;
  stepId: string | null;
  stepText: string | null;
  terminalLines: string[];
  terminalCwd: string;
  openTabs: string[];
  activeFile: string;
  activeFileContent: string;
  diagnostics: unknown[];
  checkpoint: unknown | null;
  isTerminalRunning: boolean;
  executeTerminalCommand: (cmd: string, tabIndex?: number) => void;
  openLibrary: () => void;
  selectPack: (packId: string) => void;
  openFile: (path: string) => void;
  setBreakpoint: (path: string, line: number) => void;
  /** Multi-tab terminal tabs. */
  terminalTabs?: Array<{
    id: string;
    title: string;
    lines: string[];
    cwd?: string;
    programRunning: boolean;
    /** A command typed in this tab has not finished (a batch run is busy, not running). */
    busy?: boolean;
  }>;
  activeTabIndex?: number;
  isTabRunning?: (tabIndex?: number) => boolean;
}

export function emitQaEvent(eventType: string, detail: unknown) {
  try {
    invoke("qa_bridge_emit_event", {
      eventType,
      detail: detail ?? {},
    }).catch(() => undefined);
  } catch {
    /* ignore if bridge not active */
  }
}

function getManualControls(seenIds: Set<string>): Array<{ id: string; label: string; enabled: boolean }> {
  if (typeof document === "undefined") return [];
  const controlElements = document.querySelectorAll("[data-qa]");
  const controls: Array<{ id: string; label: string; enabled: boolean }> = [];

  controlElements.forEach((el) => {
    const id = el.getAttribute("data-qa");
    if (!id || seenIds.has(id)) return;
    seenIds.add(id);

    const label = el.getAttribute("aria-label") || el.textContent || id;
    const disabled =
      (el as HTMLButtonElement | HTMLInputElement).disabled || el.getAttribute("aria-disabled") === "true";

    controls.push({
      id,
      label: clip(label.trim(), 100),
      enabled: !disabled,
    });
  });
  return controls;
}

function getAutoControls(seenIds: Set<string>): Array<{ id: string; label: string; enabled: boolean }> {
  if (typeof document === "undefined") return [];
  // Every other visible control a learner could use (lesson list, step buttons, quiz choices, dialogs),
  // so a driver sees all legal moves without each one being tagged by hand. Each gets an id derived from
  // its label, stamped on the element so a later click finds it.
  const autoSelector =
    'button, a[href], input, select, textarea, summary, [role="button"], [role="tab"], [role="radio"], [role="option"], [role="checkbox"]';
  const controls: Array<{ id: string; label: string; enabled: boolean }> = [];

  document.querySelectorAll<HTMLElement>(autoSelector).forEach((el) => {
    // Skip only a control that is tagged itself (it is listed by its tag); one inside a tagged container, such as
    // the quiz's answers inside practice-section, is a control of its own (2026-10-14).
    if (el.hasAttribute("data-qa") || el.getClientRects().length === 0) return;
    const text = (el.getAttribute("aria-label") || el.textContent || el.getAttribute("placeholder") || el.tagName)
      .trim()
      .replace(/\s+/g, " ");
    const slug =
      text
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "")
        .slice(0, 40) || "control";
    let id = `auto-${slug}`;
    for (let n = 2; seenIds.has(id); n++) id = `auto-${slug}-${n}`;
    seenIds.add(id);
    el.setAttribute("data-qa-auto", id);
    const disabled =
      (el as HTMLButtonElement | HTMLInputElement).disabled || el.getAttribute("aria-disabled") === "true";
    controls.push({ id, label: clip(text, 100), enabled: !disabled });
  });
  return controls;
}

// Large enough for every file the courses have a learner edit; past it the snapshot says it was cut.
const FILE_CONTENT_LIMIT = 200_000;

export function buildSnapshot(ctx: QaBridgeContext): QaBridgeSnapshot {
  const store = useUiStore.getState();
  const seenIds = new Set<string>();

  const controls = [...getManualControls(seenIds), ...getAutoControls(seenIds)];

  const truncatedContent = ctx.activeFileContent ? clip(ctx.activeFileContent, FILE_CONTENT_LIMIT) : null;

  const terminalTabs =
    ctx.terminalTabs && ctx.terminalTabs.length > 0
      ? ctx.terminalTabs.map((t, idx) => ({
          index: idx + 1,
          running: t.programRunning || Boolean(t.busy),
          lastLines: t.lines.slice(-50),
        }))
      : [
          {
            index: 1,
            running: ctx.isTerminalRunning,
            lastLines: (ctx.terminalLines || []).slice(-50),
          },
        ];

  return {
    active_pack: ctx.activePackId,
    pack_version: ctx.packVersion,
    library_open: ctx.libraryOpen,
    lesson_id: ctx.lessonId,
    page_id: ctx.pageId,
    step_id: ctx.stepId,
    step_text: ctx.stepText,
    visible_text: clip(
      typeof document !== "undefined" && document.body?.innerText ? document.body.innerText : "",
      15000,
    ),
    terminal: {
      cwd: ctx.terminalCwd,
      lines: (ctx.terminalLines || []).slice(-200),
      tabs: terminalTabs,
    },
    open_tabs: ctx.openTabs,
    active_file: ctx.activeFile,
    file_content: truncatedContent,
    browser_url: useLocalPage.getState().url || null,
    file_length: ctx.activeFileContent ? ctx.activeFileContent.length : null,
    file_content_truncated: !!ctx.activeFileContent && ctx.activeFileContent.length > FILE_CONTENT_LIMIT,
    diagnostics: ctx.diagnostics,
    debugger: {
      active: store.debugSessionActive,
      stopped_file: store.debugStopped?.file ?? null,
      stopped_line: store.debugStopped?.line ?? null,
      stack: store.stackFrames,
      variables: store.variables,
      clt_message: store.cltMessage,
      watches: usePythonDebugExtras.getState().watchValues,
      postmortem: { offered: usePostmortem.getState().rerun?.command ?? null, report: usePostmortem.getState().report },
    },
    checkpoint_state: ctx.checkpoint,
    controls,
  };
}

export async function performAction(
  ctx: QaBridgeContext,
  payload: QaAction,
): Promise<{ idle: boolean; success: boolean; message?: string; probe?: Record<string, unknown> }> {
  try {
    switch (payload.action) {
      case "click": {
        if (!payload.id) return { idle: true, success: false, message: "Missing control id" };
        const el = document.querySelector<HTMLElement>(
          `[data-qa="${payload.id}"], [data-qa-auto="${payload.id}"], [id="${payload.id}"]`,
        );
        if (!el) return { idle: true, success: false, message: `Control '${payload.id}' not found` };
        el.click();
        break;
      }
      case "type": {
        let input: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | null = null;
        if (payload.id === "terminal-input") {
          const targetTab = payload.tab ?? ctx.activeTabIndex ?? 1;
          input =
            document.querySelector<HTMLInputElement>(`[data-qa="terminal-input"][data-tab="${targetTab}"]`) ||
            document.querySelector<HTMLInputElement>(`[data-qa="terminal-input"]`);
        } else if (payload.id) {
          input = document.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
            `[data-qa="${payload.id}"], [data-qa-auto="${payload.id}"], [id="${payload.id}"]`,
          );
        }
        if (input) {
          // React tracks an input's value itself; set it through the native setter so onChange fires.
          const proto =
            input instanceof HTMLTextAreaElement
              ? HTMLTextAreaElement.prototype
              : input instanceof HTMLSelectElement
                ? HTMLSelectElement.prototype
                : HTMLInputElement.prototype;
          Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(input, payload.text ?? "");
          input.dispatchEvent(new Event("input", { bubbles: true }));
          input.dispatchEvent(new Event("change", { bubbles: true }));
        } else if (!payload.id && ctx.activeFile) {
          // No control named: set the active file's content. A named control that is missing is an error below, never
          // a write to the open file (a mistyped id once replaced a QA workspace's triage.py with the typed text).
          const content = payload.text ?? "";
          useUiStore.getState().updateCode(ctx.activeFile, content);
          try {
            await invoke("write_workspace_file", {
              relativePath: ctx.activeFile,
              content,
            });
          } catch {
            /* ignore if browser fallback */
          }
        } else {
          return { idle: true, success: false, message: `Input '${payload.id}' not found and no active file` };
        }
        break;
      }
      case "key": {
        let target: HTMLElement | null = null;
        if (payload.id === "terminal-input") {
          const targetTab = payload.tab ?? ctx.activeTabIndex ?? 1;
          target =
            document.querySelector<HTMLElement>(`[data-qa="terminal-input"][data-tab="${targetTab}"]`) ||
            document.querySelector<HTMLElement>(`[data-qa="terminal-input"]`);
        } else if (payload.id) {
          target = document.querySelector<HTMLElement>(
            `[data-qa="${payload.id}"], [data-qa-auto="${payload.id}"], [id="${payload.id}"]`,
          );
        } else {
          target = document.activeElement as HTMLElement | null;
        }
        target = target || (typeof document !== "undefined" ? document.body : null);
        if (!target) return { idle: true, success: false, message: `Target '${payload.id}' not found` };
        const keyName = payload.key || "Enter";
        // Ctrl: without it a driver could never interrupt a program that waits for input (the
        // guessing game had no way out but to win).
        const ctrlKey = Boolean(payload.ctrl);
        target.dispatchEvent(new KeyboardEvent("keydown", { key: keyName, ctrlKey, bubbles: true }));
        target.dispatchEvent(new KeyboardEvent("keyup", { key: keyName, ctrlKey, bubbles: true }));
        break;
      }
      case "terminal": {
        if (payload.command !== undefined) {
          ctx.executeTerminalCommand(payload.command, payload.tab);
          emitQaEvent("toolchain_command_started", { command: payload.command, tab: payload.tab });
        }
        break;
      }
      case "browse": {
        // The Browser tab, as a learner's click on a lesson's address opens it; only a page on this computer opens.
        if (!payload.url || !isLocalUrl(payload.url)) {
          return {
            idle: true,
            success: false,
            message: "browse takes a url on this computer, http://127.0.0.1:<port>/...",
          };
        }
        useLocalPage.getState().open(payload.url);
        break;
      }
      case "open_file": {
        if (payload.path) {
          // `~/x` is from the workspace root. Otherwise a path that already exists from the root wins
          // (drivers often name files from the root while the terminal sits in a subfolder); failing
          // that, the path is relative to the terminal's current directory, as a learner would mean it.
          let relPath = payload.path;
          if (relPath.startsWith("~/")) {
            relPath = relPath.slice(2);
          } else if (ctx.terminalCwd && !relPath.startsWith("/")) {
            const fromRoot = await invoke("read_workspace_file", { relativePath: relPath }).then(
              () => true,
              () => false,
            );
            if (!fromRoot) relPath = `${ctx.terminalCwd}/${relPath}`;
          }
          try {
            await invoke("create_workspace_file", { relativePath: relPath });
          } catch {
            /* ignore if file exists */
          }
          ctx.openFile(relPath);
          // Return only once the file is the one on screen and its text is loaded: a write sent sooner went to the
          // file that was open before (seen on a slow virtual machine, 2026-10-31, 1.2 s). A learner cannot meet this: what
          // the editor shows and what it writes to come from the same render.
          const opened = Date.now();
          while (Date.now() - opened < 10000) {
            const now = activeContextGetter ? activeContextGetter() : ctx;
            if (now.activeFile === relPath && useUiStore.getState().codeBuffers[relPath] !== undefined) break;
            await new Promise((r) => setTimeout(r, 25));
          }
        }
        break;
      }
      case "set_breakpoint": {
        if (payload.path && payload.line) {
          let relPath = payload.path;
          if (ctx.terminalCwd && !relPath.startsWith("/")) {
            relPath = `${ctx.terminalCwd}/${relPath}`;
          }
          if (relPath.startsWith("~/")) {
            relPath = relPath.slice(2);
          }
          ctx.setBreakpoint(relPath, payload.line);
        }
        break;
      }
      case "open_library": {
        ctx.openLibrary();
        emitQaEvent("dialog_opened", { name: "library" });
        break;
      }
      case "open_pack": {
        if (payload.id) {
          let pId = payload.id;
          if (pId === "rust" || pId === "rust_book") {
            pId = "rust-book";
          }
          ctx.selectPack(pId);
          emitQaEvent("pack_switch", { pack: pId });
        }
        break;
      }
      case "probe": {
        const { parityProbe } = await import("./qaProbe");
        return { idle: true, success: true, probe: await parityProbe(ctx.activePackId) };
      }
      default:
        return { idle: true, success: false, message: "Unknown action" };
    }
  } catch (err) {
    return { idle: true, success: false, message: String(err) };
  }

  // Wait for idle: no terminal process running and store debug not transitioning
  await new Promise((r) => setTimeout(r, 50));
  const start = Date.now();
  const maxWaitMs = 15000;

  while (Date.now() - start < maxWaitMs) {
    const currentCtx = activeContextGetter ? activeContextGetter() : ctx;
    const isRunning = currentCtx.isTabRunning ? currentCtx.isTabRunning(payload.tab) : currentCtx.isTerminalRunning;
    if (!isRunning) {
      return { idle: true, success: true };
    }
    await new Promise((r) => setTimeout(r, 100));
  }

  return { idle: false, success: true };
}

/** The snapshot as plain JSON, or, when building or serializing it throws, an answer that says so: a request left
 *  unanswered reaches the driver only as a timeout (every /state on one lesson was lost that way). */
export function safeSnapshot(ctx: QaBridgeContext): unknown {
  try {
    return JSON.parse(
      JSON.stringify(buildSnapshot(ctx), (_key, value) => (typeof value === "string" ? wellFormed(value) : value)),
    );
  } catch (e) {
    console.error("[qa-bridge] snapshot failed", e);
    return {
      error: `snapshot failed: ${e instanceof Error ? e.message : String(e)}`,
      stack: e instanceof Error ? clip(e.stack ?? "", 2000) : null,
      lesson_id: ctx.lessonId,
      step_id: ctx.stepId,
    };
  }
}

const handledRequestIds = new Set<string>();

async function handleBridgeRequest(id: string, action: string, payload?: QaAction) {
  if (handledRequestIds.has(id)) return;
  handledRequestIds.add(id);
  if (handledRequestIds.size > 500) {
    handledRequestIds.clear();
  }

  if (!activeContextGetter) return;
  const ctx = activeContextGetter();

  console.log(`[qa-bridge] Handling request ${id}: ${action}`);
  if (action === "state") {
    try {
      await invoke("qa_bridge_push_state", { reqId: id, stateJson: safeSnapshot(ctx) });
    } catch (e) {
      // The snapshot was built but not delivered: answer with the reason, small enough to get through
      await invoke("qa_bridge_push_state", {
        reqId: id,
        stateJson: {
          error: `snapshot not delivered: ${e instanceof Error ? e.message : String(e)}`,
          lesson_id: ctx.lessonId,
          step_id: ctx.stepId,
        },
      });
    }
  } else if (action === "act" && payload) {
    const result = await performAction(ctx, payload);
    await invoke("qa_bridge_respond_action", { reqId: id, responseJson: result });
  }
}

let activeContextGetter: (() => QaBridgeContext) | null = null;
let initPromise: Promise<void> | null = null;

export function resetQaBridgeForTesting() {
  activeContextGetter = null;
  initPromise = null;
}

export function initQaBridge(getContext: () => QaBridgeContext): Promise<void> {
  activeContextGetter = getContext;

  if (initPromise) {
    return initPromise;
  }

  initPromise = (async () => {
    try {
      const isActive = await invoke<boolean>("qa_bridge_is_active");
      if (!isActive) return;

      if (typeof window !== "undefined") {
        // Register window.__jmQa object
        (window as unknown as { __jmQa: unknown }).__jmQa = {
          buildSnapshot: () => buildSnapshot(activeContextGetter!()),
          performAction: (action: QaAction) => performAction(activeContextGetter!(), action),
          isIdle: (tab?: number) => {
            const current = activeContextGetter!();
            return current.isTabRunning ? !current.isTabRunning(tab) : !current.isTerminalRunning;
          },
        };
      }

      // Listen for requests from Rust backend
      await listen<{ id: string; action: string; payload?: QaAction }>("qa-bridge:request", (evt) => {
        const { id, action, payload } = evt.payload;
        void handleBridgeRequest(id, action, payload);
      });

      console.log("[qa-bridge] Frontend bridge registered on window.__jmQa");
    } catch (err) {
      console.warn("[qa-bridge] init error:", err);
    }
  })();

  return initPromise;
}
