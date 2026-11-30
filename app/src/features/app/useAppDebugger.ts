import { useEffect, useCallback, useRef } from "react";
import {
  useUiStore,
  type DebuggerInfo,
  type DebugOutputPayload,
  type FileBreakpoints,
  type ScopeInfo,
  type VariableInfo,
  type DebugStoppedPayload,
  type StackFrameInfo,
} from "../../store/uiStore";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { ToolchainManifest } from "../../flows/toolchain";
import { usePythonDebugger, type DebugStop } from "../debugger/usePythonDebugger";

const isTauri =
  typeof window !== "undefined" &&
  (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ !== undefined;

/** Shown when the debugger is asked for in the Mac App Store build, which does not contain it. */
export const STORE_BUILD_NO_DEBUGGER =
  "The step debugger is not part of the Mac App Store edition: macOS does not let an app from the App Store attach a debugger to another program. Use println! or dbg! to look inside your program instead.";

/** The output categories that are the program's own (Debug Adapter Protocol): lldb's `console` chatter and `telemetry` are not shown. */
export const PROGRAM_OUTPUT_CATEGORIES: ReadonlySet<string> = new Set(["stdout", "stderr", "important"]);

export function useAppDebugger({
  toolchain,
  packId,
  storeBuild = false,
  saveActiveFile,
  handleSelectLocation,
  activeFile = null,
  launchPythonDebug = () => false,
  onFollowStop,
  onStopped,
}: {
  toolchain: ToolchainManifest | null;
  packId: string | null;
  /** The Mac App Store build: its backend has no debugger commands, so explain instead of calling them. */
  storeBuild?: boolean;
  saveActiveFile: () => Promise<void>;
  handleSelectLocation: (file: string, line: number, column: number) => void;
  /** The file in the editor: what Debug runs, for the Python pack. */
  activeFile?: string | null;
  /** Run `debug FILE` in the terminal (the Python pack's debugger); false when a program is already running. */
  launchPythonDebug?: (file: string) => boolean;
  /** The Python debugger stopped in a function of the learner's code: the dotted name the code map knows it by. */
  onFollowStop?: (symbol: string) => void;
  /** Either debugger stopped: why, and where (the top frame), for the lesson flow (observedEvents `debugStopEvents`). */
  onStopped?: (stop: DebugStop) => void;
}) {
  // The Python pack's debugger runs inside the learner's program (jmdebug, no other process attached), so it is the
  // same in every build, the Mac App Store one included.
  const isPython = toolchain?.debugger === "jmdebug/1";
  const py = usePythonDebugger({
    enabled: isPython,
    activeFile,
    saveActiveFile,
    launch: launchPythonDebug,
    handleSelectLocation,
    onFollowStop,
    onStopped,
  });
  const stoppedRef = useRef(onStopped);
  useEffect(() => {
    stoppedRef.current = onStopped;
  });
  // Debugger store state
  const breakpoints = useUiStore((s) => s.breakpoints);
  const debugSessionActive = useUiStore((s) => s.debugSessionActive);
  const setDebugSessionActive = useUiStore((s) => s.setDebugSessionActive);
  const debugStopped = useUiStore((s) => s.debugStopped);
  const setDebugStopped = useUiStore((s) => s.setDebugStopped);
  const stackFrames = useUiStore((s) => s.stackFrames);
  const setStackFrames = useUiStore((s) => s.setStackFrames);
  const scopes = useUiStore((s) => s.scopes);
  const setScopes = useUiStore((s) => s.setScopes);
  const variables = useUiStore((s) => s.variables);
  const setVariables = useUiStore((s) => s.setVariables);
  const selectedFrameId = useUiStore((s) => s.selectedFrameId);
  const setSelectedFrameId = useUiStore((s) => s.setSelectedFrameId);
  const cltMessage = useUiStore((s) => s.cltMessage);
  const setCltMessage = useUiStore((s) => s.setCltMessage);
  const debugOutput = useUiStore((s) => s.debugOutput);
  const appendDebugOutput = useUiStore((s) => s.appendDebugOutput);
  const clearDebugOutput = useUiStore((s) => s.clearDebugOutput);
  const debugExitCode = useUiStore((s) => s.debugExitCode);
  const setDebugExitCode = useUiStore((s) => s.setDebugExitCode);

  const handleStartDebug = useCallback(
    async (pkg?: string, binName?: string) => {
      if (storeBuild) {
        setCltMessage(STORE_BUILD_NO_DEBUGGER);
        setDebugSessionActive(true);
        return;
      }
      if (!isTauri) {
        setCltMessage("Debugging is supported in the desktop app on macOS.");
        setDebugSessionActive(true);
        return;
      }
      try {
        const info = await invoke<DebuggerInfo>("check_debugger_available");
        if (!info.available) {
          setCltMessage(info.message || "Xcode Command Line Tools are required for debugging.");
          setDebugSessionActive(true);
          return;
        }
        setCltMessage(null);
        clearDebugOutput();
        setDebugSessionActive(true);

        const bpList: FileBreakpoints[] = Object.entries(breakpoints).map(([path, lines]) => ({ path, lines }));
        await saveActiveFile();
        const wsDir = (await invoke<string>("init_workspace", { toolchain, packId })) || "";
        await invoke("start_debug_session", {
          workspaceDir: wsDir,
          package: pkg,
          binName: binName,
          breakpoints: bpList,
        });
      } catch (err: unknown) {
        const errorMsg = typeof err === "string" ? err : (err as { message?: string })?.message || String(err);
        setCltMessage(errorMsg);
      }
    },
    [
      breakpoints,
      saveActiveFile,
      toolchain,
      packId,
      storeBuild,
      setCltMessage,
      setDebugSessionActive,
      clearDebugOutput,
    ],
  );

  const handleDebugContinue = useCallback(async () => {
    if (!isTauri) return;
    try {
      setDebugStopped(null);
      await invoke("debug_continue", { threadId: debugStopped?.thread_id });
    } catch (err) {
      console.error("debug_continue error:", err);
    }
  }, [debugStopped, setDebugStopped]);

  const handleDebugStepOver = useCallback(async () => {
    if (!isTauri || !debugStopped) return;
    try {
      setDebugStopped(null);
      await invoke("debug_step_over", { threadId: debugStopped.thread_id });
    } catch (err) {
      console.error("debug_step_over error:", err);
    }
  }, [debugStopped, setDebugStopped]);

  const handleDebugStepInto = useCallback(async () => {
    if (!isTauri || !debugStopped) return;
    try {
      setDebugStopped(null);
      await invoke("debug_step_into", { threadId: debugStopped.thread_id });
    } catch (err) {
      console.error("debug_step_into error:", err);
    }
  }, [debugStopped, setDebugStopped]);

  const handleDebugStepOut = useCallback(async () => {
    if (!isTauri || !debugStopped) return;
    try {
      setDebugStopped(null);
      await invoke("debug_step_out", { threadId: debugStopped.thread_id });
    } catch (err) {
      console.error("debug_step_out error:", err);
    }
  }, [debugStopped, setDebugStopped]);

  const handleStopDebug = useCallback(async () => {
    setDebugSessionActive(false);
    setDebugExitCode(null);
    setDebugStopped(null);
    setStackFrames([]);
    setScopes([]);
    setVariables([]);
    if (isTauri && !storeBuild) {
      try {
        await invoke("stop_debug_session");
      } catch (err) {
        console.error("stop_debug_session error:", err);
      }
    }
  }, [storeBuild, setDebugSessionActive, setDebugStopped, setStackFrames, setScopes, setVariables, setDebugExitCode]);

  const handleDebugStoppedEvent = useCallback(
    async (payload: DebugStoppedPayload) => {
      setDebugSessionActive(true);
      try {
        const frames = await invoke<StackFrameInfo[]>("debug_stack_trace", { threadId: payload.thread_id });
        setStackFrames(frames);
        let file = payload.file;
        let line = payload.line;
        if (frames.length > 0) {
          const top = frames[0];
          file = top.file || file;
          line = top.line || line;
          setSelectedFrameId(top.id);
        }
        setDebugStopped({ ...payload, file, line });
        stoppedRef.current?.({ reason: payload.reason, file, line });
        if (file && line) {
          handleSelectLocation(file, line, 1);
        }
        if (frames.length > 0 && frames[0].id) {
          try {
            const scs = await invoke<ScopeInfo[]>("debug_scopes", { frameId: frames[0].id });
            setScopes(scs);
            if (scs.length > 0) {
              const vars = await invoke<VariableInfo[]>("debug_variables", {
                variablesReference: scs[0].variables_reference,
              });
              setVariables(vars);
            }
          } catch (err) {
            console.error("debug_scopes error:", err);
          }
        }
      } catch (err) {
        console.error("error handling debug-stopped event:", err);
        setDebugStopped(payload);
        stoppedRef.current?.({ reason: payload.reason, file: payload.file, line: payload.line });
      }
    },
    [
      handleSelectLocation,
      setDebugSessionActive,
      setDebugStopped,
      setScopes,
      setSelectedFrameId,
      setStackFrames,
      setVariables,
    ],
  );

  useEffect(() => {
    if (!isTauri) return;
    // A listener that resolves after cleanup is removed at once: without this, every re-subscription (a new
    // handler identity, or StrictMode's double effect) left the earlier listeners attached, and a stop was handled twice.
    let cancelled = false;
    const offs: (() => void)[] = [];
    const on = <T>(name: string, handler: (e: { payload: T }) => void) =>
      listen<T>(name, handler).then((off) => (cancelled ? off() : offs.push(off)));
    // The program ended. With output to read, the panel stays open on it (saying how the program ended) until the
    // learner closes it; with none it closes, as it always has. `exited` comes before `terminated` and carries the code.
    const endState = (exitCode?: number) => {
      setDebugStopped(null);
      setStackFrames([]);
      setScopes([]);
      setVariables([]);
      if (useUiStore.getState().debugOutput) {
        if (exitCode !== undefined) setDebugExitCode(exitCode);
        else if (useUiStore.getState().debugExitCode === null) setDebugExitCode(0);
      } else {
        setDebugSessionActive(false);
      }
    };
    void on<DebugStoppedPayload>("debug-stopped", (e) => void handleDebugStoppedEvent(e.payload));
    // The program's own output: the debugger runs it with no terminal, so the Debug panel shows what it prints. It stays
    // after the program ends (the panel closes on exit; the next session starts it empty).
    void on<DebugOutputPayload>("debug-output", (e) => {
      if (PROGRAM_OUTPUT_CATEGORIES.has(e.payload.category) && e.payload.text) appendDebugOutput(e.payload.text);
    });
    void on("debug-terminated", () => endState());
    void on<{ exitCode?: number }>("debug-exited", (e) =>
      endState(typeof e.payload?.exitCode === "number" ? e.payload.exitCode : 0),
    );
    return () => {
      cancelled = true;
      offs.forEach((off) => off());
    };
  }, [
    handleDebugStoppedEvent,
    setDebugSessionActive,
    setDebugStopped,
    setScopes,
    setStackFrames,
    setVariables,
    appendDebugOutput,
    setDebugExitCode,
  ]);

  const handleSelectFrame = useCallback(
    async (frameId: number) => {
      setSelectedFrameId(frameId);
      const frame = stackFrames.find((f) => f.id === frameId);
      if (frame && frame.file && frame.line) {
        handleSelectLocation(frame.file, frame.line, frame.column || 1);
      }
      if (isTauri) {
        try {
          const scs = await invoke<ScopeInfo[]>("debug_scopes", { frameId });
          setScopes(scs);
          if (scs.length > 0) {
            const vars = await invoke<VariableInfo[]>("debug_variables", {
              variablesReference: scs[0].variables_reference,
            });
            setVariables(vars);
          }
        } catch (err) {
          console.error("debug_scopes error:", err);
        }
      }
    },
    [stackFrames, setSelectedFrameId, handleSelectLocation, setScopes, setVariables],
  );

  const handleExpandVariable = useCallback(async (vRef: number): Promise<VariableInfo[]> => {
    if (!isTauri) return [];
    return await invoke<VariableInfo[]>("debug_variables", { variablesReference: vRef });
  }, []);

  const handlers = isPython
    ? py
    : {
        handleStartDebug,
        handleDebugContinue,
        handleDebugStepOver,
        handleDebugStepInto,
        handleDebugStepOut,
        handleStopDebug,
        handleSelectFrame,
        handleExpandVariable,
      };

  return {
    ...handlers,
    isPython,
    debugSessionActive,
    debugStopped,
    stackFrames,
    scopes,
    variables,
    selectedFrameId,
    cltMessage,
    /** The native debugger's program output; undefined for Python, whose program prints in the terminal. */
    debugOutput: isPython ? undefined : debugOutput,
    debugExitCode: isPython ? null : debugExitCode,
  };
}
