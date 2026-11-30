import { useState } from "react";
import type { StackFrameInfo, ScopeInfo, VariableInfo, DebugStoppedPayload } from "../../store/uiStore";
import type { WatchValue } from "./pythonDebugger";
import {
  breakpointConditionQaId,
  changedText,
  changedVariables,
  debugStatusText,
  type VariableSnapshot,
} from "./debugStatus";

/** Watched expressions: evaluated in the selected frame at every pause (the Python debugger). */
export interface DebugWatches {
  exprs: string[];
  values: WatchValue[];
  onChange: (exprs: string[]) => void;
}

/** The breakpoints set in the editor, each with the condition that must hold for it to stop (the Python debugger). */
export interface DebugBreakpoints {
  list: { file: string; line: number; condition?: string }[];
  onCondition: (file: string, line: number, condition: string) => void;
  onRemove: (file: string, line: number) => void;
}

export interface DebugPanelProps {
  active: boolean;
  onClose?: () => void;
  debugStopped: DebugStoppedPayload | null;
  stackFrames: StackFrameInfo[];
  scopes: ScopeInfo[];
  variables: VariableInfo[];
  selectedFrameId: number | null;
  onSelectFrame: (frameId: number) => void;
  onContinue: () => void;
  onStepOver: () => void;
  onStepInto: () => void;
  onStepOut: () => void;
  onStop: () => void;
  onExpandVariable: (varRef: number) => Promise<VariableInfo[]>;
  cltMessage?: string | null;
  watches?: DebugWatches;
  breakpoints?: DebugBreakpoints;
  /** Ask the Code map about a frame's function; absent when the toolchain has no code map. */
  onMapFrame?: (frame: StackFrameInfo) => void;
  /** Where the program's typed input goes while it is debugged. */
  stdinNote?: string;
  /**
   * What the program has printed (the native debugger runs it with no terminal, so this is the only place it shows).
   * Absent for the Python debugger, whose program prints in the terminal.
   */
  output?: string;
  /** The program ended with this exit code; the panel stays open on its output until it is closed. */
  exitCode?: number | null;
}

function DebugOutput({ output }: { output: string }) {
  return (
    <section className="debug-section" data-qa="debug-output" aria-labelledby="debug-output-heading">
      <h3 id="debug-output-heading">Output</h3>
      {output ? (
        <pre className="debug-output" role="log" tabIndex={0} aria-label="What the program printed">
          {output}
        </pre>
      ) : (
        <p className="debug-empty">Nothing printed yet</p>
      )}
    </section>
  );
}

function DebugHeaderControls({
  debugStopped,
  onContinue,
  onStepOver,
  onStepInto,
  onStepOut,
  onStop,
  onClose,
}: {
  debugStopped: DebugStoppedPayload | null;
  onContinue: () => void;
  onStepOver: () => void;
  onStepInto: () => void;
  onStepOut: () => void;
  onStop: () => void;
  onClose?: () => void;
}) {
  return (
    <div className="debug-controls" role="toolbar" aria-label="Debugger controls">
      <h2>
        <span aria-hidden="true">🐞 </span>Debug
      </h2>
      <button
        type="button"
        className="btn"
        data-qa="debug-continue"
        onClick={onContinue}
        disabled={!debugStopped}
        title="Run to the next breakpoint"
      >
        Continue
      </button>
      <button
        type="button"
        className="btn"
        data-qa="debug-step-over"
        onClick={onStepOver}
        disabled={!debugStopped}
        title="Run this line, without stopping inside the functions it calls"
      >
        Step Over
      </button>
      <button
        type="button"
        className="btn"
        data-qa="debug-step-into"
        onClick={onStepInto}
        disabled={!debugStopped}
        title="Stop at the next line run, inside a called function too"
      >
        Step Into
      </button>
      <button
        type="button"
        className="btn"
        data-qa="debug-step-out"
        onClick={onStepOut}
        disabled={!debugStopped}
        title="Run until this function returns"
      >
        Step Out
      </button>
      <button type="button" className="btn debug-stop" data-qa="debug-stop" onClick={onStop} title="End the program">
        Stop
      </button>
      {onClose && (
        <button type="button" className="btn debug-close" onClick={onClose} aria-label="Close the debug panel">
          ✕
        </button>
      )}
    </div>
  );
}

function DebugStackFrames({
  stackFrames,
  selectedFrameId,
  onSelectFrame,
  onMapFrame,
}: {
  stackFrames: StackFrameInfo[];
  selectedFrameId: number | null;
  onSelectFrame: (frameId: number) => void;
  onMapFrame?: (frame: StackFrameInfo) => void;
}) {
  return (
    <section className="debug-section" aria-labelledby="debug-stack-heading">
      <h3 id="debug-stack-heading">Call Stack</h3>
      {stackFrames.length === 0 ? (
        <p className="debug-empty">No stack frames available</p>
      ) : (
        <ul className="debug-list">
          {stackFrames.map((frame) => {
            const where = frame.file ? `${frame.file.split("/").pop()}:${frame.line ?? 0}` : "";
            return (
              <li key={frame.id} className="debug-frame">
                <button
                  type="button"
                  className="debug-frame-select"
                  aria-current={frame.id === selectedFrameId ? "true" : undefined}
                  onClick={() => onSelectFrame(frame.id)}
                  title={where ? `${frame.name} at ${where}` : frame.name}
                >
                  {frame.name}
                  {where && <span className="debug-frame-where">{where}</span>}
                </button>
                {onMapFrame && !frame.name.startsWith("<") && (
                  <button
                    type="button"
                    className="local-link"
                    data-qa="debug-frame-map"
                    aria-label={`Ask the Code map about ${frame.name}`}
                    onClick={() => onMapFrame(frame)}
                  >
                    map
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function DebugVariableRow({
  v,
  expandedVars,
  loadingVar,
  toggleExpand,
  changed = false,
}: {
  v: VariableInfo;
  expandedVars: Record<number, VariableInfo[]>;
  loadingVar: number | null;
  toggleExpand: (vRef: number) => void;
  /** Its value changed on the last step: highlighted, and said in words for a screen reader. */
  changed?: boolean;
}) {
  const hasChildren = v.variables_reference > 0;
  const isExpanded = !!expandedVars[v.variables_reference];
  const childList = expandedVars[v.variables_reference] || [];
  const isLoading = loadingVar === v.variables_reference;

  return (
    <li
      className={`debug-var${changed ? " debug-var-changed" : ""}`}
      data-qa={changed ? "debug-var-changed" : undefined}
    >
      <div className="debug-var-line">
        {hasChildren ? (
          <button
            type="button"
            className="debug-expander"
            aria-expanded={isExpanded}
            aria-busy={isLoading || undefined}
            aria-label={`${isExpanded ? "Collapse" : "Expand"} ${v.name}`}
            onClick={() => toggleExpand(v.variables_reference)}
          >
            <span aria-hidden="true">{isLoading ? "…" : isExpanded ? "▼" : "▶"}</span>
          </button>
        ) : (
          <span className="debug-expander-spacer" />
        )}
        <span className="code-name">{v.name}</span>
        {v.type && <span className="code-type">: {v.type}</span>}
        <span className="code-value">= {v.value}</span>
        {changed && (
          <span className="debug-var-changed-mark">
            <span aria-hidden="true">●</span>
            <span className="sr-only"> changed on the last step</span>
          </span>
        )}
      </div>
      {isExpanded && (
        <ul className="debug-list">
          {childList.map((cv, cIdx) => (
            <DebugVariableRow
              key={`child-${cv.name}-${cIdx}`}
              v={cv}
              expandedVars={expandedVars}
              loadingVar={loadingVar}
              toggleExpand={toggleExpand}
            />
          ))}
        </ul>
      )}
    </li>
  );
}

export function DebugVariables({
  variables,
  expandedVars,
  loadingVar,
  toggleExpand,
  changed,
}: {
  variables: VariableInfo[];
  expandedVars: Record<number, VariableInfo[]>;
  loadingVar: number | null;
  toggleExpand: (vRef: number) => void;
  changed: ReadonlySet<string>;
}) {
  return (
    <section className="debug-section debug-section-grow" aria-labelledby="debug-vars-heading">
      <h3 id="debug-vars-heading">Variables</h3>
      {variables.length === 0 ? (
        <p className="debug-empty">No local variables in frame</p>
      ) : (
        <ul className="debug-list">
          {variables.map((v, idx) => (
            <DebugVariableRow
              key={`${v.name}-${idx}`}
              v={v}
              expandedVars={expandedVars}
              loadingVar={loadingVar}
              toggleExpand={toggleExpand}
              changed={changed.has(v.name)}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

function DebugWatchList({ watches }: { watches: DebugWatches }) {
  const [draft, setDraft] = useState("");
  const add = () => {
    const expr = draft.trim();
    if (expr && !watches.exprs.includes(expr)) watches.onChange([...watches.exprs, expr]);
    setDraft("");
  };
  return (
    <section className="debug-section" data-qa="debug-watches" aria-labelledby="debug-watch-heading">
      <h3 id="debug-watch-heading">Watch</h3>
      <ul className="debug-list">
        {watches.exprs.map((expr) => {
          const w = watches.values.find((v) => v.expr === expr);
          return (
            <li key={expr} className="debug-watch">
              <span className="code-name">{expr}</span>
              <span className={w?.error ? "debug-watch-error" : "code-value"}>
                {w ? (w.error ? w.error : `= ${w.value}`) : "(at the next pause)"}
              </span>
              <button
                type="button"
                className="btn debug-remove"
                aria-label={`Stop watching ${expr}`}
                onClick={() => watches.onChange(watches.exprs.filter((e) => e !== expr))}
              >
                ✕
              </button>
            </li>
          );
        })}
      </ul>
      <input
        type="text"
        className="debug-input"
        value={draft}
        placeholder="Add an expression, e.g. len(units)"
        aria-label="Expression to watch"
        data-qa="debug-watch-input"
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") add();
        }}
      />
    </section>
  );
}

function DebugBreakpointList({
  breakpoints,
  standalone = false,
}: {
  breakpoints: DebugBreakpoints;
  standalone?: boolean;
}) {
  return (
    <section
      className="debug-section"
      data-qa="debug-breakpoints"
      aria-labelledby={standalone ? undefined : "debug-bp-heading"}
      aria-label={standalone ? "Breakpoint list" : undefined}
    >
      {!standalone && <h3 id="debug-bp-heading">Breakpoints</h3>}
      {breakpoints.list.length === 0 ? (
        <p className="debug-empty">
          None: the run stops on its first line. Click in the strip between the line numbers and the code to stop there.
        </p>
      ) : (
        <ul className="debug-list">
          {breakpoints.list.map((b, i) => (
            <li key={`${b.file}:${b.line}`} className="debug-breakpoint">
              <div className="debug-breakpoint-line">
                <span className="debug-breakpoint-where" title={`${b.file} line ${b.line}`}>
                  {b.file}:{b.line}
                </span>
                <button
                  type="button"
                  className="btn debug-remove"
                  aria-label={`Remove the breakpoint at ${b.file} line ${b.line}`}
                  onClick={() => breakpoints.onRemove(b.file, b.line)}
                >
                  ✕
                </button>
              </div>
              <input
                type="text"
                className="debug-input"
                defaultValue={b.condition ?? ""}
                key={b.condition ?? ""}
                placeholder="stop only when… e.g. n > 3"
                aria-label={`Condition for the breakpoint at ${b.file} line ${b.line}`}
                data-qa={breakpointConditionQaId(b.file, b.line, i)}
                onBlur={(e) => breakpoints.onCondition(b.file, b.line, e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") breakpoints.onCondition(b.file, b.line, e.currentTarget.value);
                }}
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * The breakpoints alone, shown while no program is being debugged, so a learner can set a condition before a run
 * rather than only while paused. The next run uses them as they stand here.
 */
export function BreakpointsPanel({ breakpoints }: { breakpoints: DebugBreakpoints }) {
  return (
    <div className="debug-panel" role="region" aria-label="Breakpoints">
      <div className="debug-controls">
        <h2>Breakpoints</h2>
      </div>
      <div className="debug-body">
        <DebugBreakpointList breakpoints={breakpoints} standalone />
        <p className="debug-status-note" data-qa="debug-idle">
          The debugger is not running. The next time you debug, the program stops at each of these.
        </p>
      </div>
    </div>
  );
}

export function DebugPanel(props: DebugPanelProps) {
  const {
    active,
    onClose,
    debugStopped,
    stackFrames,
    variables,
    selectedFrameId,
    onSelectFrame,
    onContinue,
    onStepOver,
    onStepInto,
    onStepOut,
    onStop,
    onExpandVariable,
    cltMessage,
    watches,
    breakpoints,
    onMapFrame,
    stdinNote = "Stdin not supported in debug session",
    output,
    exitCode = null,
  } = props;

  const [expandedVars, setExpandedVars] = useState<Record<number, VariableInfo[]>>({});
  const [loadingVar, setLoadingVar] = useState<number | null>(null);
  // A value's reference names it for one pause only: what was open at the last pause is closed at this one.
  const [expandedAt, setExpandedAt] = useState(debugStopped);
  if (expandedAt !== debugStopped) {
    setExpandedAt(debugStopped);
    setExpandedVars({});
  }

  // What changed on the last step: the values at this pause against the last pause's, in the same frame. Variables
  // arrive after the pause itself, so a new list at a new pause moves the last one to `before`; a new list at the
  // same pause (another frame selected) replaces `now` only.
  const frame = stackFrames.find((f) => f.id === selectedFrameId) ?? stackFrames[0];
  const frameKey = frame ? `${frame.file ?? ""}:${frame.name}` : "";
  const [seen, setSeen] = useState<{
    vars: VariableInfo[];
    stop: typeof debugStopped;
    now: VariableSnapshot | null;
    before: VariableSnapshot | null;
  }>({ vars: variables, stop: debugStopped, now: null, before: null });
  if (seen.vars !== variables && debugStopped) {
    const now = { frame: frameKey, values: Object.fromEntries(variables.map((v) => [v.name, v.value])) };
    setSeen({ vars: variables, stop: debugStopped, now, before: seen.stop !== debugStopped ? seen.now : seen.before });
  }
  const changed = debugStopped ? changedVariables(seen.before, seen.now) : new Set<string>();

  if (!active) return null;

  const toggleExpand = async (vRef: number) => {
    if (vRef <= 0) return;
    if (expandedVars[vRef]) {
      const next = { ...expandedVars };
      delete next[vRef];
      setExpandedVars(next);
      return;
    }
    setLoadingVar(vRef);
    try {
      const children = await onExpandVariable(vRef);
      setExpandedVars((prev) => ({ ...prev, [vRef]: children }));
    } catch {
      // ignore error
    } finally {
      setLoadingVar(null);
    }
  };

  return (
    <div className="debug-panel" role="region" aria-label="Debugger">
      <DebugHeaderControls
        debugStopped={debugStopped}
        onContinue={onContinue}
        onStepOver={onStepOver}
        onStepInto={onStepInto}
        onStepOut={onStepOut}
        onStop={onStop}
        onClose={onClose}
      />
      {cltMessage ? (
        <p className="debug-message" role="alert">
          {cltMessage}
        </p>
      ) : (
        <div className="debug-body">
          <div className="debug-status">
            <span role="status" data-qa="debug-status">
              {exitCode !== null
                ? `The program ended with exit code ${exitCode}.`
                : `${debugStatusText(debugStopped)}${changedText(changed)}`}
            </span>
            <span className="debug-status-note">{stdinNote}</span>
          </div>
          <DebugStackFrames
            stackFrames={stackFrames}
            selectedFrameId={selectedFrameId}
            onSelectFrame={onSelectFrame}
            onMapFrame={onMapFrame}
          />
          {watches && <DebugWatchList watches={watches} />}
          <DebugVariables
            variables={variables}
            expandedVars={expandedVars}
            loadingVar={loadingVar}
            toggleExpand={toggleExpand}
            changed={changed}
          />
          {output !== undefined && <DebugOutput output={output} />}
          {breakpoints && <DebugBreakpointList breakpoints={breakpoints} />}
        </div>
      )}
    </div>
  );
}
