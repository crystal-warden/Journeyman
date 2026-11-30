import { useCallback, useEffect, useMemo, useRef } from "react";
import { useUiStore, type StackFrameInfo, type VariableInfo } from "../../store/uiStore";
import { frameSymbol, useCodeMapQuestion } from "../codemap/diagnostics";
import type { DebugBreakpoints, DebugPanelProps, DebugWatches } from "./DebugPanel";
import { breakpointsFor, pythonDebug, usePythonDebugExtras, type PyEvent, type PyFrame } from "./pythonDebugger";

/** The dotted name the code map knows a debugger frame's function by (none for module level). */
export function symbolOf(frame: StackFrameInfo): string | null {
  return frameSymbol({ file: frame.file ?? "", line: frame.line ?? 0, function: frame.name });
}

/** Where and why a debugger stopped, as the lesson flow reads it. */
export interface DebugStop {
  reason?: string | null;
  file?: string | null;
  line?: number | null;
}

/** The terminal command that debugs `file` (workspace-relative) from the terminal's directory `cwd`. */
export function debugCommandFor(file: string, cwd: string): string {
  const from = cwd.split("/").filter(Boolean);
  const to = file.split("/").filter(Boolean);
  let i = 0;
  while (i < from.length && i < to.length - 1 && from[i] === to[i]) i++;
  const rel = [...from.slice(i).map(() => ".."), ...to.slice(i)].join("/");
  return `debug ${/\s/.test(rel) ? `"${rel}"` : rel}`;
}

/**
 * The Debug panel's handlers for the Python pack's in-process debugger: the same panel and editor state the lldb
 * session fills, filled from jmdebug's events. The run itself is a terminal command (`debug FILE`), so the program's
 * output and input stay in the terminal, and a learner who types `debug desk.py` gets the same session as the button.
 */
export function usePythonDebugger({
  enabled,
  activeFile,
  saveActiveFile,
  launch,
  handleSelectLocation,
  onFollowStop,
  onStopped,
}: {
  enabled: boolean;
  activeFile: string | null;
  saveActiveFile: () => Promise<void>;
  /** Run `debug FILE` in the terminal; false when it cannot (a program is already running there). */
  launch: (file: string) => boolean;
  handleSelectLocation: (file: string, line: number, column: number) => void;
  onFollowStop?: (symbol: string) => void;
  /** jmdebug stopped: its reason ("breakpoint", "step", "exception") and where. */
  onStopped?: (stop: DebugStop) => void;
}) {
  const setDebugSessionActive = useUiStore((s) => s.setDebugSessionActive);
  const setDebugStopped = useUiStore((s) => s.setDebugStopped);
  const setStackFrames = useUiStore((s) => s.setStackFrames);
  const setScopes = useUiStore((s) => s.setScopes);
  const setVariables = useUiStore((s) => s.setVariables);
  const setSelectedFrameId = useUiStore((s) => s.setSelectedFrameId);
  const setCltMessage = useUiStore((s) => s.setCltMessage);
  const setWatchValues = usePythonDebugExtras((s) => s.setWatchValues);
  const selectRef = useRef(handleSelectLocation);
  const followRef = useRef(onFollowStop);
  const stoppedRef = useRef(onStopped);
  useEffect(() => {
    selectRef.current = handleSelectLocation;
    followRef.current = onFollowStop;
    stoppedRef.current = onStopped;
  });

  const showFrame = useCallback(
    async (frame: PyFrame) => {
      setSelectedFrameId(frame.id);
      setScopes([{ name: "Locals", variables_reference: frame.locals_ref }]);
      setVariables(await pythonDebug.variables(frame.locals_ref));
    },
    [setScopes, setSelectedFrameId, setVariables],
  );

  const clear = useCallback(() => {
    setDebugSessionActive(false);
    setDebugStopped(null);
    setStackFrames([]);
    setScopes([]);
    setVariables([]);
    setWatchValues([]);
  }, [setDebugSessionActive, setDebugStopped, setScopes, setStackFrames, setVariables, setWatchValues]);

  useEffect(() => {
    if (!enabled) return;
    return pythonDebug.subscribe((event: PyEvent) => {
      if (event.event === "ready") {
        const { breakpoints } = useUiStore.getState();
        const { conditions, watches } = usePythonDebugExtras.getState();
        const any = Object.values(breakpoints).some((lines) => lines.length > 0);
        setCltMessage(null);
        setDebugSessionActive(true);
        setDebugStopped(null);
        // No breakpoint set: stop on the program's first line, so Debug always shows something to step from.
        void pythonDebug.send({
          cmd: "start",
          breakpoints: breakpointsFor(breakpoints, conditions),
          watches,
          stopOnEntry: !any,
        });
      } else if (event.event === "stopped") {
        const frames: StackFrameInfo[] = event.frames;
        setDebugSessionActive(true);
        setStackFrames(frames);
        setDebugStopped({
          thread_id: 1,
          reason: event.reason,
          description: event.description,
          file: event.file,
          line: event.line,
        });
        setWatchValues(event.watches);
        selectRef.current(event.file, event.line, 1);
        stoppedRef.current?.({ reason: event.reason, file: event.file, line: event.line });
        if (event.frames[0]) {
          void showFrame(event.frames[0]);
          // Where it stopped is what happened; the Code map, if open, says what the code there is.
          const symbol = symbolOf(event.frames[0]);
          if (symbol) followRef.current?.(symbol);
        }
      } else if (event.event === "watches") {
        setWatchValues((event as unknown as { watches: [] }).watches);
      } else if (event.event === "exited") {
        clear();
      }
    });
  }, [
    enabled,
    clear,
    setCltMessage,
    setDebugSessionActive,
    setDebugStopped,
    setStackFrames,
    setWatchValues,
    showFrame,
  ]);

  // Breakpoints, conditions and watches changed during a session reach it (applied at its next pause).
  useEffect(() => {
    if (!enabled) return;
    const sent = {
      breakpoints: useUiStore.getState().breakpoints,
      conditions: usePythonDebugExtras.getState().conditions,
    };
    const syncBreakpoints = () => {
      const { breakpoints } = useUiStore.getState();
      const { conditions } = usePythonDebugExtras.getState();
      if (breakpoints === sent.breakpoints && conditions === sent.conditions) return;
      const files = new Set([...Object.keys(breakpoints), ...Object.keys(sent.breakpoints)]);
      const now = breakpointsFor(breakpoints, conditions);
      const before = breakpointsFor(sent.breakpoints, sent.conditions);
      sent.breakpoints = breakpoints;
      sent.conditions = conditions;
      if (!pythonDebug.runId) return;
      for (const file of files) {
        if (JSON.stringify(now[file] ?? []) !== JSON.stringify(before[file] ?? [])) {
          void pythonDebug.send({ cmd: "setBreakpoints", file, breakpoints: now[file] ?? [] });
        }
      }
    };
    const offUi = useUiStore.subscribe(syncBreakpoints);
    const offExtras = usePythonDebugExtras.subscribe((s, prev) => {
      syncBreakpoints();
      if (s.watches !== prev.watches && pythonDebug.runId)
        void pythonDebug.send({ cmd: "watches", watches: s.watches });
    });
    return () => {
      offUi();
      offExtras();
    };
  }, [enabled]);

  const handleStartDebug = useCallback(async () => {
    if (!activeFile || !activeFile.endsWith(".py")) {
      setCltMessage("Open the Python file you want to run under the debugger, then press Debug.");
      setDebugSessionActive(true);
      return;
    }
    await saveActiveFile();
    if (!launch(activeFile)) {
      setCltMessage("A program is already running in the terminal. Stop it (Ctrl+C) before starting the debugger.");
      setDebugSessionActive(true);
    }
  }, [activeFile, launch, saveActiveFile, setCltMessage, setDebugSessionActive]);

  const resume = useCallback(
    (cmd: string) => {
      setDebugStopped(null);
      void pythonDebug.send({ cmd });
    },
    [setDebugStopped],
  );

  const handleStopDebug = useCallback(async () => {
    await pythonDebug.stopRun();
    clear();
    setCltMessage(null);
  }, [clear, setCltMessage]);

  const handleSelectFrame = useCallback(
    async (frameId: number) => {
      const frame = pythonDebug.frames.find((f) => f.id === frameId);
      if (!frame) return;
      if (frame.file && frame.line) selectRef.current(frame.file, frame.line, 1);
      await showFrame(frame);
    },
    [showFrame],
  );

  const handleExpandVariable = useCallback((ref: number): Promise<VariableInfo[]> => pythonDebug.variables(ref), []);

  return {
    handleStartDebug,
    handleDebugContinue: async () => resume("continue"),
    handleDebugStepOver: async () => resume("next"),
    handleDebugStepInto: async () => resume("step"),
    handleDebugStepOut: async () => resume("out"),
    handleStopDebug,
    handleSelectFrame,
    handleExpandVariable,
  };
}

/** The Debug panel's Python-only parts: watches, breakpoints with conditions, a Code map link per frame. */
export function usePythonDebugPanelProps(
  enabled: boolean,
  codeMap: boolean,
  workspaceFiles: readonly string[] = [],
): Partial<DebugPanelProps> {
  const exprs = usePythonDebugExtras((s) => s.watches);
  const values = usePythonDebugExtras((s) => s.watchValues);
  const conditions = usePythonDebugExtras((s) => s.conditions);
  const breakpoints = useUiStore((s) => s.breakpoints);
  return useMemo(() => {
    if (!enabled) return {};
    const extras = usePythonDebugExtras.getState();
    const watches: DebugWatches = { exprs, values, onChange: extras.setWatches };
    const list: DebugBreakpoints = {
      // Breakpoints are the learner's, so none is deleted here; one in a file that is no longer in the workspace
      // (a lesson's scratch file removed) is left out of the list, and comes back if the file does.
      list: Object.entries(breakpoints)
        .filter(([file]) => workspaceFiles.length === 0 || workspaceFiles.includes(file))
        .flatMap(([file, lines]) =>
          [...lines].sort((a, b) => a - b).map((line) => ({ file, line, condition: conditions[`${file}:${line}`] })),
        ),
      onCondition: extras.setCondition,
      onRemove: (file, line) => {
        extras.setCondition(file, line, "");
        useUiStore.getState().toggleBreakpoint(file, line);
      },
    };
    const onMapFrame = codeMap
      ? (frame: StackFrameInfo) => {
          const symbol = symbolOf(frame);
          if (symbol) useCodeMapQuestion.getState().ask(symbol);
        }
      : undefined;
    return { watches, breakpoints: list, onMapFrame, stdinNote: "Typed input goes to the terminal below" };
  }, [enabled, codeMap, exprs, values, conditions, breakpoints, workspaceFiles]);
}
