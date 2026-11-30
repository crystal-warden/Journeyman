import { useState, useEffect, useRef, useCallback } from "react";
import { debuggerStops, type DebuggerStop } from "../codemap/pdb";
import { listen } from "@tauri-apps/api/event";
import { mergeStream, type StreamBounds } from "./streamLines";
import { MARK as DEBUG_MARK, parseEvent as parseDebugEvent, pythonDebug } from "../debugger/pythonDebugger";
import { useUiStore } from "../../store/uiStore";
import { invoke } from "@tauri-apps/api/core";
import { offlineReason } from "../app/workOffline";
import { type ToolchainManifest } from "../../flows/toolchain";
import { versionAdequacy, versionWarning } from "../../flows/toolchainVersion";
import {
  parseCheckpoint,
  formatInteractiveCheckpoint,
  CONTINUE_COMMAND,
  type Checkpoint,
} from "../../content/checkpoints";
import {
  hasRefusedOperator,
  hasStreamRedirection,
  isRustupInstallLine,
  splitChainedCommands,
  formatPrompt,
  STREAM_OPERATOR_UNSUPPORTED_MSG,
} from "./terminalParsers";
import { executeSingleCommand, type TerminalRunnerContext } from "./terminalRunner";

export {
  parseRedirection,
  hasRefusedOperator,
  hasHeredoc,
  splitChainedCommands,
  validateBuiltInArgs,
  parseHeadTailArgs,
  sliceLines,
  formatPrompt,
  resolvePathFrontend,
  OUTSIDE_WORKSPACE_MSG,
  REFUSED_OPERATOR_MSG,
  STREAM_OPERATOR_UNSUPPORTED_MSG,
  TERMINAL_PURPOSE_MSG,
  ECHO_UNSUPPORTED_MSG,
  HEREDOC_UNSUPPORTED_MSG,
  appendOutput,
} from "./terminalParsers";

function checkIsTauri(): boolean {
  return (
    typeof window !== "undefined" &&
    (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ !== undefined
  );
}

export interface MacReadiness {
  ready: boolean;
  missing_reason?: string;
}

/** What the backend streams for an interactive run (`interactive.rs`). */
type InteractiveEvent =
  | { kind: "output"; stream: string; text: string; run_id?: string }
  | {
      kind: "exit";
      success: boolean;
      code: number;
      stdout: string;
      stderr: string;
      timed_out: boolean;
      run_id?: string;
    };

export interface TabState {
  id: string;
  lines: string[];
  open: boolean;
  input: string;
  history: string[];
  historyIndex: number;
  cwd: string;
  running: { sub: string; args: string[] } | null;
  /**
   * How many commands typed in this tab have not finished. `running` is set only for a program the learner can type
   * to (an interactive run); a test run, a check or a tool call returns all its output at once, so `running` stays null
   * through it. A driver that waits for "not running" (the QA bridge) read that as done and looked at the terminal
   * before the output arrived (on a slow virtual machine, 2026-11-06, 8 of 27 test runs "had no summary").
   */
  busy?: number;
  pausedCheckpoint: Checkpoint | null;
}

export interface TerminalTabItem {
  id: string;
  title: string;
  lines: string[];
  input: string;
  cwd: string;
  prompt: string;
  programRunning: boolean;
  /** A command typed here has not finished: an interactive program, or a batch run whose output is still to come. */
  busy: boolean;
  checkpoint: Checkpoint | null;
}

interface UseTerminalProps {
  capabilities: { enabled: string[]; locked: string[] };
  /**
   * The active toolchain, or null for a toolchain-free pack. Drives the terminal's command grammar
   * (which `<binary> <command>` invocations are real), which sandbox bridge runs them, and which
   * setup verbs the walkthrough offers — instead of the shell hardcoding cargo.
   */
  toolchain: ToolchainManifest | null;
  /**
   * A real toolchain command finished with this outcome. Only the Tauri branch calls it — the
   * browser fallback below is a string-matching simulation, and a simulation is not an
   * observation, so it gets no vote in the lesson flow.
   */
  onCargoOutcome: (subcommand: string, args: string[], success: boolean, stdout?: string, stderr?: string) => void;
  /**
   * The learner invoked one of the installation-walkthrough commands. An observation of
   * INVOCATION — they typed the real command; whether the effect is real (`rustc --version`
   * runs the bundled binary) or rehearsed (the rustup transcript) is stated in the output.
   */
  onSetupEvent: (event: string) => void;
  runCompileCheck: (code: string, fileName: string) => { success: boolean; output: string };
  activeFile: string;
  /**
   * Runs before every real toolchain command, and its lines print first. The portfolio uses it to put
   * a lesson's gate files back before `test`, so an edited acceptance test is never what passes, and
   * to say so when it had to.
   */
  beforeToolchainRun?: (command: string, args: string[], cwd: string) => Promise<string[]>;
  /** `portfolio ...`: list and adopt catch-up checkpoints. Absent for a pack without a portfolio. */
  portfolioCommand?: (args: string[]) => Promise<string[]>;
  /** Fired when an interactive run encounters a checkpoint marker and pauses. */
  onCheckpointPause?: (cp: Checkpoint) => void;
  /** Fired for each place Python's debugger (pdb, from `breakpoint()`) says it stopped, as printed. */
  onDebuggerStop?: (stop: DebuggerStop) => void;
  /** Fired when the learner runs `debug` in terminal. */
  onStartDebug?: (pkg?: string, binName?: string) => void;
  /** Fired when files in workspace change. */
  onWorkspaceChange?: () => void;
}

function useMacReadinessCheck(toolchainKind?: string) {
  const [macReadiness, setMacReadiness] = useState<MacReadiness | null>(null);

  const checkMacReadiness = useCallback(async () => {
    if (!checkIsTauri()) return { ready: true };
    try {
      const res = await invoke<MacReadiness>("check_mac_readiness");
      setMacReadiness(res);
      return res;
    } catch {
      const res = { ready: true };
      setMacReadiness(res);
      return res;
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    checkMacReadiness();
  }, [toolchainKind, checkMacReadiness]);

  const installMacClt = async (appendError: (err: string) => void) => {
    if (!checkIsTauri()) return;
    try {
      await invoke("install_mac_clt");
      await checkMacReadiness();
    } catch (err) {
      appendError(offlineReason(err) ?? `error installing Command Line Tools: ${err}`);
    }
  };

  return { macReadiness, installMacClt };
}

// Honest, non-blocking toolchain-version check (#34). When the RESOLVED toolchain is older than the
// pack's declared floor (`min_version`) — the case a `host`-mode / content-only pack can hit — say
// so plainly, once, at load, rather than letting it surface as a baffling compile error. A bundled
// toolchain is the pinned version and clears its own floor, so this stays silent there. Never blocks.
/** What the terminal says when the toolchain is the learner's own rather than the pack's. */
export function ownToolchainNote(binary: string, packToolchainId?: string): string {
  const pack = packToolchainId ? ` (${packToolchainId})` : "";
  return `note: using your own ${binary}, not the pack's toolchain${pack}. That is allowed, but the lessons were checked only against the pack's, so yours may behave differently and is not guaranteed to work.`;
}

function useToolchainVersionProbe(toolchain: ToolchainManifest | null, addTerminalLines: (lines: string[]) => void) {
  useEffect(() => {
    if (!checkIsTauri()) return;
    const min = toolchain?.min_version;
    const bin = toolchain?.binary;
    if (!min || !bin || (toolchain?.commands ?? []).length === 0) return;
    let cancelled = false;
    invoke<string>("tool_version", { toolchain })
      .then((line) => {
        if (cancelled) return;
        const adequacy = versionAdequacy(line, min);
        if (!adequacy.adequate) {
          addTerminalLines([versionWarning(adequacy, { binary: bin, sourceUrl: toolchain?.source_url }), ""]);
        }
      })
      .catch(() => {
        /* version probe unavailable — stay silent; the check must never block or cry wolf */
      });
    // The learner's own toolchain, found on PATH, is allowed but not what the lessons were checked against: say so once.
    invoke<{ bundled: boolean; binary: string }>("toolchain_origin", { toolchain })
      .then((origin) => {
        if (cancelled || origin.bundled) return;
        addTerminalLines([ownToolchainNote(origin.binary, toolchain?.id), ""]);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [toolchain?.id, toolchain?.min_version, toolchain?.binary]);
}

function useTerminalRefs(
  onCargoOutcome: UseTerminalProps["onCargoOutcome"],
  onCheckpointPause?: (cp: Checkpoint) => void,
  onDebuggerStop?: (stop: DebuggerStop) => void,
) {
  const outcomeRef = useRef(onCargoOutcome);
  useEffect(() => {
    outcomeRef.current = onCargoOutcome;
  });

  const onCheckpointPauseRef = useRef(onCheckpointPause);
  useEffect(() => {
    onCheckpointPauseRef.current = onCheckpointPause;
  });

  const onDebuggerStopRef = useRef(onDebuggerStop);
  useEffect(() => {
    onDebuggerStopRef.current = onDebuggerStop;
  });

  return { outcomeRef, onCheckpointPauseRef, onDebuggerStopRef };
}

function useTerminalRefreshFiles(onWorkspaceChange?: () => void) {
  const setWorkspaceFiles = useUiStore((s) => s.setWorkspaceFiles);
  return useCallback(() => {
    onWorkspaceChange?.();
    if (checkIsTauri()) {
      invoke<string[]>("list_workspace_files")
        .then((files) => setWorkspaceFiles(files))
        .catch(() => undefined);
    }
  }, [onWorkspaceChange, setWorkspaceFiles]);
}

const INITIAL_LINES = ["Journeyman Floor Terminal v1.0.0", 'Type "help" for a list of available commands.', ""];
const MAX_TERMINAL_LINES = 2000;
/** What a terminal tab keeps of a run's output: 2,000 lines, none longer than 4,096 characters, 1,000,000 characters in all. */
export const TERMINAL_BOUNDS: StreamBounds = {
  maxLines: MAX_TERMINAL_LINES,
  maxLineChars: 4096,
  maxTotalChars: 1_000_000,
};
/** The longest a marked stderr line (a checkpoint, a debugger event) may be and still be read whole. */
const MAX_MARKED_LINE_CHARS = 65_536;
const cap = (lines: string[]) => (lines.length > MAX_TERMINAL_LINES ? lines.slice(-MAX_TERMINAL_LINES) : lines);

interface TabRefs {
  runningRef: React.MutableRefObject<{ sub: string; args: string[] } | null>;
  interactiveExitResolverRef: React.MutableRefObject<((result: { success: boolean }) => void) | null>;
  stderrStateRef: React.MutableRefObject<{ lines: string[]; open: boolean }>;
  stderrProcessedCountRef: React.MutableRefObject<number>;
}

export function useTerminal(props: UseTerminalProps) {
  const isTauri = checkIsTauri();
  const {
    capabilities,
    toolchain,
    onCargoOutcome,
    onSetupEvent,
    runCompileCheck,
    activeFile,
    beforeToolchainRun,
    portfolioCommand,
    onCheckpointPause,
    onDebuggerStop,
    onStartDebug,
    onWorkspaceChange,
  } = props;

  const [tabs, setTabs] = useState<TabState[]>([
    {
      id: "term-1",
      lines: INITIAL_LINES,
      open: false,
      input: "",
      history: [],
      historyIndex: 0,
      cwd: "",
      running: null,
      pausedCheckpoint: null,
    },
  ]);
  const [activeTabIndex, setActiveTabIndex] = useState<number>(1);

  const tabsRef = useRef<TabState[]>(tabs);
  useEffect(() => {
    tabsRef.current = tabs;
  }, [tabs]);

  const activeTabIndexRef = useRef<number>(activeTabIndex);
  useEffect(() => {
    activeTabIndexRef.current = activeTabIndex;
  }, [activeTabIndex]);

  const codeBuffers = useUiStore((s) => s.codeBuffers);
  const { macReadiness, installMacClt } = useMacReadinessCheck(toolchain?.kind);
  const { outcomeRef, onCheckpointPauseRef, onDebuggerStopRef } = useTerminalRefs(
    onCargoOutcome,
    onCheckpointPause,
    onDebuggerStop,
  );
  const refreshFiles = useTerminalRefreshFiles(onWorkspaceChange);

  const tabRefsMap = useRef<Map<string, TabRefs>>(new Map());
  const getTabRefs = useCallback((id: string): TabRefs => {
    let existing = tabRefsMap.current.get(id);
    if (!existing) {
      existing = {
        runningRef: { current: null },
        interactiveExitResolverRef: { current: null },
        stderrStateRef: { current: { lines: [], open: false } },
        stderrProcessedCountRef: { current: 0 },
      };
      tabRefsMap.current.set(id, existing);
    }
    return existing;
  }, []);

  const setTerminalLinesForTab = useCallback((tabId: string, value: string[] | ((prev: string[]) => string[])) => {
    setTabs((prevTabs) =>
      prevTabs.map((tab) => {
        if (tab.id !== tabId) return tab;
        const newLines = typeof value === "function" ? value(tab.lines) : value;
        return {
          ...tab,
          lines: cap(newLines),
          open: false,
        };
      }),
    );
  }, []);

  const appendStreamToTab = useCallback((tabId: string, text: string) => {
    setTabs((prevTabs) =>
      prevTabs.map((tab) => {
        if (tab.id !== tabId) return tab;
        const merged = mergeStream({ lines: tab.lines, open: tab.open }, text, TERMINAL_BOUNDS);
        return { ...tab, lines: merged.lines, open: merged.open };
      }),
    );
  }, []);

  const setCwdForTab = useCallback((tabId: string, newCwd: string) => {
    setTabs((prevTabs) => prevTabs.map((tab) => (tab.id === tabId ? { ...tab, cwd: newCwd } : tab)));
  }, []);

  const setRunningForTab = useCallback((tabId: string, running: { sub: string; args: string[] } | null) => {
    setTabs((prevTabs) => prevTabs.map((tab) => (tab.id === tabId ? { ...tab, running } : tab)));
  }, []);

  const setPausedCheckpointForTab = useCallback((tabId: string, cp: Checkpoint | null) => {
    setTabs((prevTabs) => prevTabs.map((tab) => (tab.id === tabId ? { ...tab, pausedCheckpoint: cp } : tab)));
  }, []);

  const addBusyForTab = useCallback((tabId: string, delta: 1 | -1) => {
    setTabs((prevTabs) =>
      prevTabs.map((tab) => (tab.id === tabId ? { ...tab, busy: Math.max(0, (tab.busy ?? 0) + delta) } : tab)),
    );
  }, []);

  // Bumped when Stop finds nothing to stop for a busy tab and clears it, so the abandoned command's late finish does
  // not take away the busy state of the command typed after it.
  const busyEpochRef = useRef<Map<string, number>>(new Map());

  /**
   * Ctrl+C and Stop for a tab. The backend ends the tab's program or test run; when it has nothing running for the tab
   * ("no program is running") and the tab is still shown busy, whatever it waited for is gone, so the tab is cleared
   * and Stop is never a button that does nothing.
   */
  const stopTab = useCallback((tabId: string) => {
    invoke("interactive_stop", { runId: tabId }).catch(() => {
      const t = tabsRef.current.find((x) => x.id === tabId);
      if (!t || t.running !== null || (t.busy ?? 0) === 0) return;
      busyEpochRef.current.set(tabId, (busyEpochRef.current.get(tabId) ?? 0) + 1);
      setTabs((prev) => prev.map((x) => (x.id === tabId ? { ...x, busy: 0 } : x)));
    });
  }, []);

  const setTerminalInputForTab = useCallback((tabId: string, input: string) => {
    setTabs((prevTabs) => prevTabs.map((tab) => (tab.id === tabId ? { ...tab, input } : tab)));
  }, []);

  useToolchainVersionProbe(toolchain, (lines) => {
    const firstTab = tabsRef.current[0];
    if (firstTab) setTerminalLinesForTab(firstTab.id, (prev) => [...prev, ...lines]);
  });

  const toolchainCheckpoints = toolchain?.checkpoints;
  const toolchainDebugger = toolchain?.debugger;
  const lineEvents = toolchainCheckpoints === "jm-checkpoint/1" || toolchainDebugger === "jmdebug/1";
  const handleInteractiveEvent = useCallback(
    (payload: InteractiveEvent) => {
      const currentTabs = tabsRef.current;
      // An event for a tab the learner closed is dropped: sent to tab 1 instead, its output landed there and its exit
      // ended whatever tab 1 was running.
      const targetTab = payload.run_id
        ? currentTabs.find((t) => t.id === payload.run_id)
        : (currentTabs[activeTabIndexRef.current - 1] ?? currentTabs[0]);

      if (!targetTab) return;
      const targetId = targetTab.id;
      const refs = getTabRefs(targetId);

      if (payload.kind === "output") {
        // pdb prints where it stopped on stdout; each stop moves the editor there (and the Code map, if open).
        if (payload.stream === "stdout" && payload.text.includes("> ")) {
          for (const stop of debuggerStops(payload.text)) onDebuggerStopRef.current?.(stop);
        }
        // Marked stderr lines (checkpoints, the Python debugger's events) are read whole, never shown as they are.
        if (lineEvents && payload.stream === "stderr") {
          const nextState = mergeStream(refs.stderrStateRef.current, payload.text, {
            maxLineChars: MAX_MARKED_LINE_CHARS,
          });
          const completeCount = nextState.open ? nextState.lines.length - 1 : nextState.lines.length;
          // The text to show from this event goes to the tab in one update, not one per line.
          let shown = "";
          const flushShown = () => {
            if (shown) appendStreamToTab(targetId, shown);
            shown = "";
          };
          while (refs.stderrProcessedCountRef.current < completeCount) {
            let line = nextState.lines[refs.stderrProcessedCountRef.current];
            refs.stderrProcessedCountRef.current++;
            // A debugger event written after the program's own stderr text that had no newline (a progress line)
            // arrives on the end of that text: the text is shown, the event read, so the pause is never missed.
            const at = toolchainDebugger === "jmdebug/1" ? line.indexOf(DEBUG_MARK) : -1;
            if (at > 0) {
              shown += line.slice(0, at);
              line = line.slice(at);
            }
            const debugEvent = toolchainDebugger === "jmdebug/1" ? parseDebugEvent(line) : null;
            const cp = debugEvent ? null : parseCheckpoint(line);
            if (debugEvent) {
              flushShown();
              pythonDebug.receive(debugEvent, targetId);
            } else if (cp) {
              shown += `${formatInteractiveCheckpoint(cp)}\n`;
              flushShown();
              setPausedCheckpointForTab(targetId, cp);
              onCheckpointPauseRef.current?.(cp);
            } else {
              shown += `${line}\n`;
            }
          }
          flushShown();
          // Everything read is handled: keep only the line still being written, so the scratch buffer stays one
          // line long however much the program prints (it was every line of the run, copied on every chunk).
          refs.stderrStateRef.current = {
            lines: nextState.open ? [nextState.lines[nextState.lines.length - 1]] : [],
            open: nextState.open,
          };
          refs.stderrProcessedCountRef.current = 0;
        } else {
          appendStreamToTab(targetId, payload.text);
        }
        return;
      }

      if (
        lineEvents &&
        refs.stderrStateRef.current.open &&
        refs.stderrStateRef.current.lines.length > refs.stderrProcessedCountRef.current
      ) {
        const line = refs.stderrStateRef.current.lines[refs.stderrProcessedCountRef.current];
        refs.stderrProcessedCountRef.current++;
        const debugEvent = toolchainDebugger === "jmdebug/1" ? parseDebugEvent(line) : null;
        const cp = debugEvent ? null : parseCheckpoint(line);
        if (debugEvent) {
          pythonDebug.receive(debugEvent, targetId);
        } else if (cp) {
          appendStreamToTab(targetId, `${formatInteractiveCheckpoint(cp)}\n`);
        } else {
          appendStreamToTab(targetId, `${line}\n`);
        }
      }
      refs.stderrStateRef.current = { lines: [], open: false };
      refs.stderrProcessedCountRef.current = 0;
      setPausedCheckpointForTab(targetId, null);
      // A debug run that ended without saying so (killed at the time limit, a crash in the debugger) ends its session.
      pythonDebug.runEnded(targetId, payload.code);

      const run = refs.runningRef.current;
      refs.runningRef.current = null;
      setRunningForTab(targetId, null);
      setTerminalLinesForTab(targetId, (prev) => [
        ...prev,
        payload.timed_out ? "[stopped at the time limit]" : `[process exited with code ${payload.code}]`,
        "",
      ]);

      if (run) outcomeRef.current(run.sub, run.args, payload.success, payload.stdout, payload.stderr);
      if (refs.interactiveExitResolverRef.current) {
        const resolve = refs.interactiveExitResolverRef.current;
        refs.interactiveExitResolverRef.current = null;
        resolve({ success: payload.success });
      }
    },
    [
      appendStreamToTab,
      getTabRefs,
      onCheckpointPauseRef,
      onDebuggerStopRef,
      outcomeRef,
      setPausedCheckpointForTab,
      setRunningForTab,
      setTerminalLinesForTab,
      lineEvents,
      toolchainDebugger,
    ],
  );

  useEffect(() => {
    if (!isTauri) return;
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    void listen<InteractiveEvent>("interactive", ({ payload }) => {
      handleInteractiveEvent(payload);
    }).then((fn) => {
      if (cancelled) fn();
      else unlisten = fn;
    });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [handleInteractiveEvent, isTauri]);

  const getRunnerContextForTab = useCallback(
    (tabId: string): TerminalRunnerContext => {
      const refs = getTabRefs(tabId);
      return {
        toolchain,
        capabilities,
        codeBuffers,
        activeFile,
        macReadiness,
        isTauri,
        onCargoOutcome,
        onSetupEvent,
        runCompileCheck,
        beforeToolchainRun,
        portfolioCommand,
        onStartDebug,
        onWorkspaceChange,
        setCwd: (newCwd) => setCwdForTab(tabId, newCwd),
        setTerminalLines: (lines) => setTerminalLinesForTab(tabId, lines),
        refreshFiles,
        appendStream: (text) => appendStreamToTab(tabId, text),
        setPausedCheckpoint: (cp) => setPausedCheckpointForTab(tabId, cp),
        runningRef: refs.runningRef,
        setRunning: (r) => setRunningForTab(tabId, r),
        interactiveExitResolverRef: refs.interactiveExitResolverRef,
        stderrStateRef: refs.stderrStateRef,
        stderrProcessedCountRef: refs.stderrProcessedCountRef,
        runId: tabId,
      };
    },
    [
      activeFile,
      appendStreamToTab,
      beforeToolchainRun,
      capabilities,
      codeBuffers,
      getTabRefs,
      isTauri,
      macReadiness,
      onCargoOutcome,
      onSetupEvent,
      onStartDebug,
      onWorkspaceChange,
      portfolioCommand,
      refreshFiles,
      runCompileCheck,
      setCwdForTab,
      setPausedCheckpointForTab,
      setRunningForTab,
      setTerminalLinesForTab,
      toolchain,
    ],
  );

  /**
   * Ctrl+D, as a terminal takes it: on a line with typed text it sends that text without the newline (the program
   * reads a line that has not ended) and keeps the input open; on an empty line it is end-of-file.
   */
  const endInputForTab = useCallback(
    (t: TabState | undefined) => {
      if (!t || !isTauri || t.running === null) return;
      if (t.input) {
        appendStreamToTab(t.id, t.input);
        setTerminalInputForTab(t.id, "");
        invoke("interactive_input", { line: t.input, runId: t.id, newline: false }).catch((err) =>
          setTerminalLinesForTab(t.id, (prev) => [...prev, `error: ${err}`]),
        );
        return;
      }
      invoke("interactive_eof", { runId: t.id }).catch(() => undefined);
    },
    [appendStreamToTab, isTauri, setTerminalInputForTab, setTerminalLinesForTab],
  );

  const executeTerminalCommand = useCallback(
    (rawCmd: string, tabIndex?: number) => {
      const currentTabs = tabsRef.current;
      const targetIdx = (tabIndex !== undefined ? tabIndex : activeTabIndexRef.current) - 1;
      const targetTab = currentTabs[targetIdx] || currentTabs[0];
      if (!targetTab) return;
      const targetId = targetTab.id;

      if (targetTab.running && isTauri) {
        appendStreamToTab(targetId, `${rawCmd}\n`);
        setTerminalInputForTab(targetId, "");
        invoke("interactive_input", { line: rawCmd, runId: targetId }).catch((err) =>
          setTerminalLinesForTab(targetId, (prev) => [...prev, `error: ${err}`]),
        );
        return;
      }

      setTerminalInputForTab(targetId, "");
      if (rawCmd.trim()) {
        setTabs((prev) =>
          prev.map((t) =>
            t.id === targetId
              ? {
                  ...t,
                  history: [...t.history, rawCmd.trim()],
                  historyIndex: t.history.length + 1,
                }
              : t,
          ),
        );
      }

      if ((hasRefusedOperator(rawCmd) && !isRustupInstallLine(rawCmd)) || hasStreamRedirection(rawCmd)) {
        const currentPrompt = formatPrompt(targetTab.cwd);
        setTerminalLinesForTab(targetId, (prev) => [
          ...prev,
          `${currentPrompt} ${rawCmd.trim()}`,
          STREAM_OPERATOR_UNSUPPORTED_MSG,
          "",
        ]);
        return;
      }

      const commands = splitChainedCommands(rawCmd);
      addBusyForTab(targetId, 1);
      const epoch = busyEpochRef.current.get(targetId) ?? 0;
      void (async () => {
        try {
          let activeCwd = targetTab.cwd;
          const ctx = getRunnerContextForTab(targetId);
          for (const cmdStr of commands) {
            const res = await executeSingleCommand(ctx, cmdStr, activeCwd);
            activeCwd = res.newCwd;
            if (!res.success) break;
          }
        } finally {
          if ((busyEpochRef.current.get(targetId) ?? 0) === epoch) addBusyForTab(targetId, -1);
        }
      })();
    },
    [addBusyForTab, appendStreamToTab, getRunnerContextForTab, isTauri, setTerminalInputForTab, setTerminalLinesForTab],
  );

  const createTab = useCallback(() => {
    const currentTabs = tabsRef.current;
    if (currentTabs.length >= 3) return;
    const newIdx = currentTabs.length + 1;
    const newId = `term-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const newTab: TabState = {
      id: newId,
      lines: INITIAL_LINES,
      open: false,
      input: "",
      history: [],
      historyIndex: 0,
      cwd: "",
      running: null,
      pausedCheckpoint: null,
    };
    setTabs((prev) => [...prev, newTab]);
    setActiveTabIndex(newIdx);
  }, []);

  const closeTab = useCallback(
    (tabIndex: number) => {
      if (tabIndex <= 1) return; // Tab 1 always exists
      const currentTabs = tabsRef.current;
      const targetIdx = tabIndex - 1;
      if (targetIdx < 0 || targetIdx >= currentTabs.length) return;
      const tabToClose = currentTabs[targetIdx];

      // If running, interrupt first!
      if (tabToClose.running && isTauri) {
        invoke("interactive_stop", { runId: tabToClose.id }).catch(() => undefined);
      }
      // The closed tab's command is over: its waiter is answered now, since its exit event will find no tab.
      const closing = tabRefsMap.current.get(tabToClose.id);
      const waiter = closing?.interactiveExitResolverRef.current;
      if (closing) closing.interactiveExitResolverRef.current = null;
      waiter?.({ success: false });
      tabRefsMap.current.delete(tabToClose.id);

      setTabs((prev) => prev.filter((_, idx) => idx !== targetIdx));
      setActiveTabIndex((prevActive) => {
        if (prevActive === tabIndex) {
          return Math.max(1, tabIndex - 1);
        } else if (prevActive > tabIndex) {
          return prevActive - 1;
        }
        return prevActive;
      });
    },
    [isTauri],
  );

  const handleHistoryUp = useCallback((tabIndex: number) => {
    const currentTabs = tabsRef.current;
    const targetTab = currentTabs[tabIndex - 1];
    if (!targetTab || targetTab.history.length === 0) return;
    const newIndex = Math.max(0, targetTab.historyIndex - 1);
    const cmd = targetTab.history[newIndex] || "";
    setTabs((prev) => prev.map((t) => (t.id === targetTab.id ? { ...t, historyIndex: newIndex, input: cmd } : t)));
  }, []);

  const handleHistoryDown = useCallback((tabIndex: number) => {
    const currentTabs = tabsRef.current;
    const targetTab = currentTabs[tabIndex - 1];
    if (!targetTab || targetTab.history.length === 0) return;
    if (targetTab.historyIndex >= targetTab.history.length - 1) {
      setTabs((prev) =>
        prev.map((t) => (t.id === targetTab.id ? { ...t, historyIndex: t.history.length, input: "" } : t)),
      );
    } else {
      const newIndex = targetTab.historyIndex + 1;
      const cmd = targetTab.history[newIndex] || "";
      setTabs((prev) => prev.map((t) => (t.id === targetTab.id ? { ...t, historyIndex: newIndex, input: cmd } : t)));
    }
  }, []);

  const safeActiveIndex = Math.min(Math.max(1, activeTabIndex), tabs.length);
  const activeTab = tabs[safeActiveIndex - 1] || tabs[0];

  const tabItems: TerminalTabItem[] = tabs.map((t, idx) => ({
    id: t.id,
    title: `Terminal ${idx + 1}`,
    lines: t.lines,
    input: t.input,
    cwd: t.cwd,
    prompt: formatPrompt(t.cwd),
    programRunning: t.running !== null,
    busy: t.running !== null || (t.busy ?? 0) > 0,
    checkpoint: t.pausedCheckpoint,
  }));

  return {
    // Single-tab / active-tab backward compatibility:
    terminalLines: activeTab.lines,
    terminalInput: activeTab.input,
    setTerminalInput: (val: string) => setTerminalInputForTab(activeTab.id, val),
    setTerminalLines: (lines: string[] | ((prev: string[]) => string[])) => setTerminalLinesForTab(activeTab.id, lines),
    executeTerminalCommand,
    clearTerminal: (customLines?: string[]) => {
      setTerminalLinesForTab(activeTab.id, customLines || []);
      setTerminalInputForTab(activeTab.id, "");
    },
    programRunning: activeTab.running !== null,
    /** A command is in progress in the active tab (a program, or a batch run such as the tests): Stop applies. */
    busy: activeTab.running !== null || (activeTab.busy ?? 0) > 0,
    interruptProgram: (tabIndex?: number) => {
      const targetIdx = (tabIndex !== undefined ? tabIndex : activeTabIndex) - 1;
      const t = tabs[targetIdx];
      if (t && isTauri) {
        stopTab(t.id);
      }
    },
    endProgramInput: (tabIndex?: number) => {
      const targetIdx = (tabIndex !== undefined ? tabIndex : activeTabIndex) - 1;
      endInputForTab(tabsRef.current[targetIdx]);
    },
    pausedCheckpoint: activeTab.pausedCheckpoint,
    continueCheckpoint: (tabIndex?: number) => {
      const targetIdx = (tabIndex !== undefined ? tabIndex : activeTabIndex) - 1;
      const t = tabs[targetIdx];
      if (!t || !isTauri) return;
      setPausedCheckpointForTab(t.id, null);
      invoke("interactive_input", { line: CONTINUE_COMMAND, runId: t.id }).catch((err) =>
        setTerminalLinesForTab(t.id, (prev) => [...prev, `error: ${err}`]),
      );
    },
    stopCheckpoint: (tabIndex?: number) => {
      const targetIdx = (tabIndex !== undefined ? tabIndex : activeTabIndex) - 1;
      const t = tabs[targetIdx];
      if (!t) return;
      setPausedCheckpointForTab(t.id, null);
      if (isTauri) {
        stopTab(t.id);
      }
    },
    cwd: activeTab.cwd,
    setCwd: (newCwd: string) => setCwdForTab(activeTab.id, newCwd),
    macReadiness,
    installMacClt: () => installMacClt((e) => setTerminalLinesForTab(activeTab.id, (prev) => [...prev, e, ""])),
    prompt: formatPrompt(activeTab.cwd),

    // Multi-tab properties:
    tabs: tabItems,
    activeTabIndex,
    setActiveTabIndex,
    createTab,
    closeTab,
    isTabRunning: (tabIndex?: number) => {
      const targetIdx = (tabIndex !== undefined ? tabIndex : activeTabIndex) - 1;
      const t = tabs[targetIdx];
      // Busy as well as running: the QA bridge waits on this, and a batch run (tests, checks) is not "running".
      return t ? t.running !== null || (t.busy ?? 0) > 0 : false;
    },
    onTabInputChange: (tabIndex: number, val: string) => {
      const t = tabs[tabIndex - 1];
      if (t) setTerminalInputForTab(t.id, val);
    },
    onTabInterrupt: (tabIndex: number) => {
      const t = tabs[tabIndex - 1];
      if (t && isTauri) {
        stopTab(t.id);
      }
    },
    onTabEndInput: (tabIndex: number) => endInputForTab(tabsRef.current[tabIndex - 1]),
    onTabHistoryUp: handleHistoryUp,
    onTabHistoryDown: handleHistoryDown,
  };
}
