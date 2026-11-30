import { typedCommand } from "./terminalRunner";
import React from "react";
import { plainTerminalText } from "../../utils/plainText";
import { runsInHostMode, type ToolchainManifest } from "../../flows/toolchain";
import { HostModeNotice } from "./HostModeNotice";
import type { Checkpoint } from "../../content/checkpoints";
import { displayTracebacks, displayWorkspacePaths, pythonLocation, testLineOutcome } from "./pythonOutput";
import { isToolStatusLine } from "./terminalStatus";

interface MacReadiness {
  ready: boolean;
  missing_reason?: string;
}

interface TerminalPanelProps {
  terminalLines?: string[];
  terminalInput?: string;
  setTerminalInput?: (val: string) => void;
  executeTerminalCommand?: (cmd: string, tabIndex?: number) => void;
  clearTerminal?: () => void;
  terminalEndRef?: React.RefObject<HTMLDivElement | null>;
  style?: React.CSSProperties;
  /** The compiler-error translation card, shown above the log after a failed compile (or null). */
  errorHelp?: React.ReactNode;
  toolchain?: ToolchainManifest | null;
  /** A program is running and the input line is its stdin. */
  programRunning?: boolean;
  /** Ctrl+C while a program runs. */
  onInterrupt?: () => void;
  /** Ctrl+D while a program runs. */
  onEndInput?: () => void;
  /** Jump to file, line, col when a recognized compiler/panic location is clicked or Enter pressed. */
  onSelectLocation?: (file: string, line: number, column: number) => void;
  /** Active paused checkpoint if process is paused at a checkpoint. */
  checkpoint?: Checkpoint | null;
  onContinueCheckpoint?: () => void;
  onStopCheckpoint?: () => void;
  cwd?: string;
  prompt?: string;
  macReadiness?: MacReadiness | null;
  /**
   * Runs Apple's Command Line Tools installer. Absent in the Mac App Store build, which cannot run
   * it: the banner then shows only the backend's instruction for installing them by hand.
   */
  onInstallMacClt?: () => void;

  /** Multi-tab terminal tabs */
  tabs?: Array<{
    id: string;
    title: string;
    lines: string[];
    input: string;
    cwd: string;
    prompt: string;
    programRunning: boolean;
    /** A command is in progress (a batch run such as the tests): Ctrl+C stops it, though the input line is not its stdin. */
    busy?: boolean;
    checkpoint?: Checkpoint | null;
  }>;
  activeTabIndex?: number;
  onSelectTab?: (index: number) => void;
  onAddTab?: () => void;
  onCloseTab?: (index: number) => void;
  onTabInputChange?: (index: number, val: string) => void;
  onTabInterrupt?: (index: number) => void;
  onTabEndInput?: (index: number) => void;
  onTabHistoryUp?: (index: number) => void;
  onTabHistoryDown?: (index: number) => void;
}

function renderLocationButton(
  rawPath: string,
  lineNum: number,
  colNum: number,
  normPath: string,
  onSelectLocation: (file: string, line: number, column: number) => void,
) {
  return (
    <button
      type="button"
      className="terminal-location-link"
      style={{
        background: "none",
        border: "none",
        // The terminal is dark in both themes, so its links use its own palette (the theme accent is dark blue
        // in the light theme, unreadable on the terminal's navy).
        color: "var(--term-name)",
        textDecoration: "underline",
        cursor: "pointer",
        padding: 0,
        font: "inherit",
      }}
      onClick={(e) => {
        e.preventDefault();
        onSelectLocation(normPath, lineNum, colNum);
      }}
      aria-label={`Jump to ${normPath} line ${lineNum} column ${colNum}`}
    >
      {`${rawPath}:${lineNum}:${colNum}`}
    </button>
  );
}

function matchRustcLocation(
  line: string,
  onSelectLocation: (file: string, line: number, column: number) => void,
): React.ReactNode | null {
  // Check rustc location line: --> path:line:col
  const locMatch = /(-->\s*)(.+?):(\d+):(\d+)/.exec(line);
  if (!locMatch) return null;

  const prefixStr = line.slice(0, locMatch.index);
  const arrow = locMatch[1];
  const rawPath = locMatch[2];
  const lineNum = parseInt(locMatch[3], 10);
  const colNum = parseInt(locMatch[4], 10);
  const suffixStr = line.slice(locMatch.index + locMatch[0].length);
  const normPath = rawPath.replace(/\\/g, "/");

  const isRelative = !normPath.startsWith("/") && !/^[A-Za-z]:/.test(normPath) && !normPath.startsWith("..");

  if (!isRelative) return null;

  return (
    <>
      {prefixStr}
      {arrow}
      {renderLocationButton(rawPath, lineNum, colNum, normPath, onSelectLocation)}
      {suffixStr}
    </>
  );
}

function matchPanicLocation(
  line: string,
  onSelectLocation: (file: string, line: number, column: number) => void,
): React.ReactNode | null {
  // Check panic line: thread '...' panicked at path:line:col:
  const panicMatch = /(thread '[^']+' panicked at )([^:\n]+):(\d+):(\d+)(:?)/.exec(line);
  if (!panicMatch) return null;

  const prefixStr = line.slice(0, panicMatch.index);
  const threadPrefix = panicMatch[1];
  const rawPath = panicMatch[2];
  const lineNum = parseInt(panicMatch[3], 10);
  const colNum = parseInt(panicMatch[4], 10);
  const colonSuffix = panicMatch[5];
  const suffixStr = line.slice(panicMatch.index + panicMatch[0].length);
  const normPath = rawPath.replace(/\\/g, "/");

  const isRelative = !normPath.startsWith("/") && !/^[A-Za-z]:/.test(normPath) && !normPath.startsWith("..");

  if (!isRelative) return null;

  return (
    <>
      {prefixStr}
      {threadPrefix}
      {renderLocationButton(rawPath, lineNum, colNum, normPath, onSelectLocation)}
      {colonSuffix}
      {suffixStr}
    </>
  );
}

function renderLineWithLinks(
  line: string,
  onSelectLocation?: (file: string, line: number, column: number) => void,
): React.ReactNode {
  if (!onSelectLocation) return line;

  const rustcNode = matchRustcLocation(line, onSelectLocation);
  if (rustcNode) return rustcNode;

  const panicNode = matchPanicLocation(line, onSelectLocation);
  if (panicNode) return panicNode;

  const py = pythonLocation(line);
  if (py) {
    return (
      <>
        {py.before}
        {renderLocationButton(py.shown, py.line, 1, py.file, onSelectLocation)}
        {py.after}
      </>
    );
  }

  return line;
}

/**
 * A tab's output lines, re-rendered only when that output changes. The app re-renders on every keystroke in the editor,
 * and each line runs a few regular expressions (test outcome, file locations): unmemoized, three tabs of 2,000 lines
 * were parsed again per keystroke.
 */
const TerminalLines = React.memo(function TerminalLines({
  lines,
  onSelectLocation,
}: {
  lines: string[];
  onSelectLocation?: (file: string, line: number, column: number) => void;
}) {
  // A test run's tracebacks show the learner's own frames; the lines kept (and any gate) hold every frame.
  const shown = React.useMemo(() => displayTracebacks(lines), [lines]);
  return (
    <>
      {shown.map((line, idx) => (
        <TerminalLine key={idx} line={line} onSelectLocation={onSelectLocation} />
      ))}
    </>
  );
});

/** A unittest result line carries a mark as well as a colour, so colour is never the only cue. A tool's status line
 *  and the exit line are drawn quieter (terminalStatus.ts), never hidden. */
function TerminalLine({
  line,
  onSelectLocation,
}: {
  line: string;
  onSelectLocation?: (file: string, line: number, column: number) => void;
}) {
  const outcome = testLineOutcome(line);
  const status = !outcome && isToolStatusLine(line);
  return (
    <div
      className={`terminal-output-line${outcome ? ` terminal-test-${outcome}` : ""}${status ? " terminal-status" : ""}`}
    >
      {outcome && (
        <span aria-hidden="true" className="terminal-test-mark">
          {outcome === "ok" ? "✓ " : "✕ "}
        </span>
      )}
      {renderLineWithLinks(displayWorkspacePaths(line), onSelectLocation)}
    </div>
  );
}

function MacReadinessBanner({
  macReadiness,
  onInstallMacClt,
}: {
  macReadiness: MacReadiness;
  onInstallMacClt?: () => void;
}) {
  return (
    <div className="mac-readiness-banner" role="alert">
      <div className="mac-readiness-title">Command Line Tools missing</div>
      <div>{macReadiness.missing_reason}</div>
      {onInstallMacClt && (
        <div>
          <button type="button" className="btn term-btn-danger" onClick={onInstallMacClt}>
            Install the Command Line Tools
          </button>
        </div>
      )}
    </div>
  );
}

function CheckpointPanel({
  checkpoint,
  onContinueCheckpoint,
  onStopCheckpoint,
}: {
  checkpoint: Checkpoint;
  onContinueCheckpoint?: () => void;
  onStopCheckpoint?: () => void;
}) {
  return (
    <div
      className="checkpoint-panel"
      role="region"
      aria-label="Checkpoint paused"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          onContinueCheckpoint?.();
        }
      }}
    >
      <div className="checkpoint-head">
        <span className="checkpoint-title">
          <span aria-hidden="true">⏸ </span>Checkpoint paused {checkpoint.label ? `(${checkpoint.label})` : ""}
        </span>
        <div className="checkpoint-actions">
          <button type="button" className="btn term-btn-continue" onClick={onContinueCheckpoint}>
            Continue
          </button>
          <button type="button" className="btn term-btn-danger" onClick={onStopCheckpoint}>
            Stop
          </button>
        </div>
      </div>
      <div className="checkpoint-hint">Enter continues while this panel has focus.</div>
      {checkpoint.values.length > 0 && (
        <div className="checkpoint-values">
          {checkpoint.values.map((v, i) => (
            <div key={i} className="checkpoint-value">
              <span className="term-name">{v.name}</span> = <span className="term-value">{v.value}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** `on` once it has stayed true for `ms`; false at once. A program that prints and exits within half a second
 * (most of them, `./main` from the book) never flips the row to "input >" and back, which read as a stray prompt
 * on a slow first run. Ctrl+C and Ctrl+D still follow the program itself, not this. */
function useSettled(on: boolean, ms: number): boolean {
  const [settled, setSettled] = React.useState(false);
  React.useEffect(() => {
    if (!on) return;
    const t = setTimeout(() => setSettled(true), ms);
    return () => {
      clearTimeout(t);
      setSettled(false);
    };
  }, [on, ms]);
  return on && settled;
}

function TerminalInputRow({
  tabIndex,
  programRunning,
  busy,
  activePrompt,
  checkpoint,
  terminalInput,
  setTerminalInput,
  executeTerminalCommand,
  onInterrupt,
  onEndInput,
  onHistoryUp,
  onHistoryDown,
  placeholder,
}: {
  tabIndex: number;
  programRunning: boolean;
  busy?: boolean;
  activePrompt: string;
  checkpoint?: Checkpoint | null;
  terminalInput: string;
  setTerminalInput: (val: string) => void;
  executeTerminalCommand: (cmd: string) => void;
  onInterrupt?: () => void;
  onEndInput?: () => void;
  onHistoryUp?: () => void;
  onHistoryDown?: () => void;
  placeholder: string;
}) {
  const inputMode = useSettled(programRunning, 500);
  return (
    <div className="terminal-input-row">
      <span className="terminal-prompt">{inputMode ? "input >" : activePrompt}</span>
      <input
        type="text"
        className="terminal-input"
        data-qa="terminal-input"
        data-tab={tabIndex}
        disabled={!!checkpoint}
        value={terminalInput}
        // A terminal takes code, not prose: no capital first letter, no autocorrect, and no smart
        // dashes or quotes (`--version` must not become an em dash). plainTerminalText undoes any
        // substitution a keyboard applies anyway.
        autoCapitalize="off"
        autoCorrect="off"
        autoComplete="off"
        spellCheck={false}
        onChange={(e) => setTerminalInput(plainTerminalText(e.target.value))}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            executeTerminalCommand(terminalInput);
          } else if ((programRunning || busy) && e.ctrlKey && (e.key === "c" || e.key === "C")) {
            e.preventDefault();
            onInterrupt?.();
          } else if (programRunning && e.ctrlKey && (e.key === "d" || e.key === "D")) {
            e.preventDefault();
            onEndInput?.();
          } else if (!programRunning && e.key === "ArrowUp") {
            e.preventDefault();
            onHistoryUp?.();
          } else if (!programRunning && e.key === "ArrowDown") {
            e.preventDefault();
            onHistoryDown?.();
          }
        }}
        aria-label={
          inputMode
            ? "Input for the running program; Enter sends a line, Ctrl+D ends input, Ctrl+C stops it"
            : "Terminal inputs, type command here"
        }
        placeholder={inputMode ? "type input, Enter to send (Ctrl+D ends, Ctrl+C stops)" : placeholder}
      />
    </div>
  );
}

function TerminalOutputBody({
  tabIndex,
  terminalLines,
  onSelectLocation,
  checkpoint,
  onContinueCheckpoint,
  onStopCheckpoint,
  programRunning,
  busy,
  activePrompt,
  terminalInput,
  setTerminalInput,
  executeTerminalCommand,
  onInterrupt,
  onEndInput,
  onHistoryUp,
  onHistoryDown,
  placeholder,
  terminalEndRef,
}: {
  tabIndex: number;
  terminalLines: string[];
  onSelectLocation?: (file: string, line: number, column: number) => void;
  checkpoint?: Checkpoint | null;
  onContinueCheckpoint?: () => void;
  onStopCheckpoint?: () => void;
  programRunning: boolean;
  busy?: boolean;
  activePrompt: string;
  terminalInput: string;
  setTerminalInput: (val: string) => void;
  executeTerminalCommand: (cmd: string) => void;
  onInterrupt?: () => void;
  onEndInput?: () => void;
  onHistoryUp?: () => void;
  onHistoryDown?: () => void;
  placeholder: string;
  terminalEndRef?: React.RefObject<HTMLDivElement | null>;
}) {
  // A terminal follows its newest output: after Enter the result is in view, not off screen below (commands once ran
  // unseen, which tempted a retype). Only this box scrolls; the reader and editor stay.
  const bodyRef = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const body = bodyRef.current;
    if (body) body.scrollTop = body.scrollHeight;
  }, [terminalLines, checkpoint]);
  const announcement = useTerminalAnnouncement(tabIndex, terminalLines, programRunning);
  // A click anywhere in the terminal returns the cursor to its input line, unless text is being selected to copy.
  const focusInput = () => {
    if (window.getSelection()?.toString()) return;
    bodyRef.current?.querySelector<HTMLInputElement>("input.terminal-input")?.focus();
  };
  return (
    <div className="terminal-body" ref={bodyRef} onClick={focusInput}>
      {/* The log itself is not live, so long or fast output cannot flood a screen reader. A short summary of
          each burst goes through the status node instead, and the whole output stays readable as text here. */}
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {announcement}
      </div>
      <div className="terminal-lines" role="log" aria-live="off" aria-label="Terminal output">
        <TerminalLines lines={terminalLines} onSelectLocation={onSelectLocation} />
      </div>
      {checkpoint && (
        <CheckpointPanel
          checkpoint={checkpoint}
          onContinueCheckpoint={onContinueCheckpoint}
          onStopCheckpoint={onStopCheckpoint}
        />
      )}
      <TerminalInputRow
        tabIndex={tabIndex}
        programRunning={programRunning}
        busy={busy}
        activePrompt={activePrompt}
        checkpoint={checkpoint}
        terminalInput={terminalInput}
        setTerminalInput={setTerminalInput}
        executeTerminalCommand={executeTerminalCommand}
        onInterrupt={onInterrupt}
        onEndInput={onEndInput}
        onHistoryUp={onHistoryUp}
        onHistoryDown={onHistoryDown}
        placeholder={placeholder}
      />
      <div ref={terminalEndRef} />
    </div>
  );
}

/**
 * One short sentence per burst of output, spoken a moment after the output settles: how many lines
 * arrived, whether the program has finished, and the last line. A program that prints a thousand
 * lines is therefore one announcement, not a thousand.
 */
function useTerminalAnnouncement(tabIndex: number, lines: string[], programRunning: boolean): string {
  const [text, setText] = React.useState("");
  const seen = React.useRef({ tab: tabIndex, count: lines.length, running: programRunning });
  React.useEffect(() => {
    const timer = setTimeout(() => {
      const before = seen.current;
      seen.current = { tab: tabIndex, count: lines.length, running: programRunning };
      if (before.tab !== tabIndex) return;
      const added = lines.length - before.count;
      const finished = before.running && !programRunning;
      if (added <= 0 && !finished) return;
      const last = plainTerminalText(lines[lines.length - 1] ?? "").trim();
      const shown = last.length > 120 ? `${last.slice(0, 120)}...` : last;
      const count = added > 0 ? `${added} ${added === 1 ? "line" : "lines"}` : "no new lines";
      setText(`${finished ? "Program finished" : "Output"}, ${count}.${shown ? ` The last line reads ${shown}` : ""}`);
    }, 700);
    return () => clearTimeout(timer);
  }, [tabIndex, lines, programRunning]);
  return text;
}

function TerminalHeader({
  clearTerminal,
  tabs,
  activeTabIndex,
  onSelectTab,
  onAddTab,
  onCloseTab,
}: {
  clearTerminal: () => void;
  tabs: Array<{ id: string; title: string; programRunning?: boolean }>;
  activeTabIndex: number;
  onSelectTab?: (index: number) => void;
  onAddTab?: () => void;
  onCloseTab?: (index: number) => void;
}) {
  return (
    <div className="panel-header terminal-header">
      <div style={{ display: "flex", alignItems: "center", gap: "10px", minWidth: 0, flex: 1 }}>
        <h2 className="panel-header-title">
          <span aria-hidden="true">💻 </span>Terminal output panel
        </h2>
        {/* The add button sits beside the tablist, not in it: a tablist may hold only tabs. */}
        <div className="terminal-tabs-row">
          <div role="tablist" aria-label="Terminal tabs" className="terminal-tablist">
            {tabs.map((tab, idx) => {
              const tabNum = idx + 1;
              const isActive = tabNum === activeTabIndex;
              return (
                <div role="presentation" key={tab.id} className={`terminal-tab-wrapper ${isActive ? "active" : ""}`}>
                  <button
                    type="button"
                    role="tab"
                    id={`terminal-tab-${tabNum}`}
                    data-qa={`terminal-tab-${tabNum}`}
                    aria-selected={isActive}
                    aria-controls={`terminal-tabpanel-${tabNum}`}
                    tabIndex={isActive ? 0 : -1}
                    className="terminal-tab-btn"
                    onClick={() => onSelectTab?.(tabNum)}
                    onKeyDown={(e) => {
                      const go = (n: number) => {
                        e.preventDefault();
                        onSelectTab?.(n);
                        document.getElementById(`terminal-tab-${n}`)?.focus();
                      };
                      if (e.key === "ArrowRight") go(tabNum < tabs.length ? tabNum + 1 : 1);
                      else if (e.key === "ArrowLeft") go(tabNum > 1 ? tabNum - 1 : tabs.length);
                      else if (e.key === "Home") go(1);
                      else if (e.key === "End") go(tabs.length);
                    }}
                  >
                    {tab.title}
                    {tab.programRunning && (
                      <>
                        <span className="terminal-tab-running" aria-hidden="true" title="Program running" />
                        <span className="sr-only">, program running</span>
                      </>
                    )}
                  </button>
                  {tabNum > 1 && (
                    <button
                      type="button"
                      className="terminal-tab-close"
                      data-qa={`terminal-tab-close-${tabNum}`}
                      aria-label={`Close Terminal ${tabNum}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onCloseTab?.(tabNum);
                      }}
                    >
                      ×
                    </button>
                  )}
                </div>
              );
            })}
          </div>
          {tabs.length < 3 && (
            <button
              type="button"
              className="terminal-tab-add"
              data-qa="terminal-tab-add"
              aria-label="New terminal tab"
              onClick={onAddTab}
              title="Open another terminal tab (up to 3)"
            >
              +
            </button>
          )}
        </div>
      </div>
      <div className="panel-header-actions terminal-header-actions">
        <button type="button" className="btn terminal-clear" onClick={clearTerminal}>
          Clear logs
        </button>
      </div>
    </div>
  );
}

function getTerminalPlaceholder(toolchain?: ToolchainManifest | null, checkpoint?: Checkpoint | null): string {
  if (checkpoint) return "paused at checkpoint";
  if (toolchain?.kind === "rust") return "cargo run";
  // As the learner types it: `python triage.py`, not the command's name (`python run` ran a file named "run").
  const binary = toolchain?.binary;
  const run = toolchain?.commands?.find((c) => c.name === "run") ?? toolchain?.commands?.[0];
  if (!binary || !run) return "help";
  const file = run.passthrough_args && !run.match_args?.length ? toolchain?.entry_file : undefined;
  return file ? `${typedCommand(binary, run)} ${file}` : typedCommand(binary, run);
}

export function TerminalPanel(props: TerminalPanelProps) {
  const {
    terminalLines = [],
    terminalInput = "",
    setTerminalInput = () => {},
    executeTerminalCommand = () => {},
    clearTerminal = () => {},
    terminalEndRef,
    style,
    errorHelp,
    toolchain,
    programRunning = false,
    onInterrupt,
    onEndInput,
    onSelectLocation,
    checkpoint,
    onContinueCheckpoint,
    onStopCheckpoint,
    cwd,
    prompt,
    macReadiness,
    onInstallMacClt,
    tabs,
    activeTabIndex = 1,
    onSelectTab,
    onAddTab,
    onCloseTab,
    onTabInputChange,
    onTabInterrupt,
    onTabEndInput,
    onTabHistoryUp,
    onTabHistoryDown,
  } = props;

  const placeholder = getTerminalPlaceholder(toolchain, checkpoint);
  const activePrompt = prompt || `${cwd ? `~/${cwd}` : "~"} $`;

  const effectiveTabs =
    tabs && tabs.length > 0
      ? tabs
      : [
          {
            id: "term-1",
            title: "Terminal 1",
            lines: terminalLines,
            input: terminalInput,
            cwd: cwd || "",
            prompt: activePrompt,
            programRunning,
            checkpoint,
          },
        ];
  const effectiveActiveIndex = Math.min(Math.max(1, activeTabIndex), effectiveTabs.length);

  return (
    <div className="terminal-container" style={style} aria-label="Terminal feedback window">
      <TerminalHeader
        clearTerminal={clearTerminal}
        tabs={effectiveTabs}
        activeTabIndex={effectiveActiveIndex}
        onSelectTab={onSelectTab}
        onAddTab={onAddTab}
        onCloseTab={onCloseTab}
      />
      {runsInHostMode(toolchain) && <HostModeNotice />}
      {errorHelp}
      {macReadiness && !macReadiness.ready && (
        <MacReadinessBanner macReadiness={macReadiness} onInstallMacClt={onInstallMacClt} />
      )}
      {effectiveTabs.map((tab, idx) => {
        const tabNum = idx + 1;
        const isActive = tabNum === effectiveActiveIndex;
        return (
          <div
            key={tab.id}
            role="tabpanel"
            id={`terminal-tabpanel-${tabNum}`}
            data-tabpanel={tabNum}
            aria-labelledby={`terminal-tab-${tabNum}`}
            hidden={!isActive}
            style={{
              display: isActive ? "flex" : "none",
              flexDirection: "column",
              flex: 1,
              minHeight: 0,
              height: "100%",
            }}
          >
            <TerminalOutputBody
              tabIndex={tabNum}
              terminalLines={tab.lines}
              onSelectLocation={onSelectLocation}
              checkpoint={tab.checkpoint}
              onContinueCheckpoint={isActive ? onContinueCheckpoint : undefined}
              onStopCheckpoint={isActive ? onStopCheckpoint : undefined}
              programRunning={tab.programRunning}
              busy={tab.busy}
              activePrompt={tab.prompt}
              terminalInput={tab.input}
              setTerminalInput={(val) => {
                if (onTabInputChange) onTabInputChange(tabNum, val);
                else setTerminalInput(val);
              }}
              executeTerminalCommand={(cmd) => {
                executeTerminalCommand(cmd, tabNum);
              }}
              onInterrupt={() => {
                if (onTabInterrupt) onTabInterrupt(tabNum);
                else onInterrupt?.();
              }}
              onEndInput={() => {
                if (onTabEndInput) onTabEndInput(tabNum);
                else onEndInput?.();
              }}
              onHistoryUp={() => onTabHistoryUp?.(tabNum)}
              onHistoryDown={() => onTabHistoryDown?.(tabNum)}
              placeholder={placeholder}
              terminalEndRef={isActive ? terminalEndRef : undefined}
            />
          </div>
        );
      })}
    </div>
  );
}
