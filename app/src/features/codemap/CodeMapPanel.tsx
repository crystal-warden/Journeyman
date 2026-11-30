import React from "react";
import type { ToolchainManifest } from "../../flows/toolchain";
import {
  timeline,
  useCodeMapFreshness,
  where,
  type CertaintyChange,
  type Site,
  type TimelineSession,
  type WhereAnswer,
} from "./codemap";
import { CodeMapTimeline } from "./CodeMapTimeline";
import { CodeMapGraph } from "./CodeMapGraph";
import { ContestDetail } from "./ContestDetail";
import { CONTESTED, contestedSites, findCallSite, siteWord } from "./contested";
import { useCodeMapQuestion } from "./diagnostics";

/**
 * The Code map tab: ask where a name in your own code is defined, who calls it and what it calls. The index is
 * brought up to date before each question, so the answer is about the files as they are now. The answer is shown as
 * lists or as a graph (CodeMapGraph.tsx); the choice is remembered for this computer.
 */

type View = "list" | "graph";
const VIEW_KEY = "journeyman.codemap.view";

function storedView(): View {
  try {
    return localStorage.getItem(VIEW_KEY) === "graph" ? "graph" : "list";
  } catch {
    return "list";
  }
}
export function CodeMapPanel({
  toolchain,
  onOpen,
  visible,
}: {
  toolchain: ToolchainManifest;
  onOpen: (file: string, line: number) => void;
  visible: boolean;
}) {
  const [query, setQuery] = React.useState("");
  const [answer, setAnswer] = React.useState<WhereAnswer | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [view, setViewState] = React.useState<View>(storedView);
  // The session's changes, shown in place of an answer until a name is asked about.
  const [changes, setChanges] = React.useState<TimelineSession[] | null>(null);
  // How many saves the shown answer covers: an answer asked before the latest save may be out of date, and is asked
  // again once the map has caught up with that save (a lookup 1.5 s after a save once answered as before).
  const [answeredAt, setAnsweredAt] = React.useState(0);
  const lastAsked = React.useRef<{ kind: "where"; name: string } | { kind: "changes" } | null>(null);
  const saved = useCodeMapFreshness((s) => s.saved);
  const covered = useCodeMapFreshness((s) => s.covered);
  const setView = (v: View) => {
    setViewState(v);
    try {
      localStorage.setItem(VIEW_KEY, v);
    } catch {
      /* the choice is a convenience; without storage it is not kept */
    }
  };

  const ask = React.useCallback(
    async (name: string) => {
      const q = name.trim();
      if (!q) return;
      setBusy(true);
      setError(null);
      lastAsked.current = { kind: "where", name: q };
      const asOf = useCodeMapFreshness.getState().saved;
      try {
        setAnswer(await where(toolchain, q));
        setChanges(null);
        setAnsweredAt(asOf);
      } catch (e) {
        setAnswer(null);
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [toolchain],
  );

  const showChanges = React.useCallback(async () => {
    setBusy(true);
    setError(null);
    lastAsked.current = { kind: "changes" };
    const asOf = useCodeMapFreshness.getState().saved;
    try {
      setChanges((await timeline(toolchain)).sessions);
      setAnswer(null);
      setAnsweredAt(asOf);
    } catch (e) {
      setChanges(null);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [toolchain]);

  // A certainty change's call, chosen in Session changes: the edit log names the call's file and function but not its
  // line, so the map of the function it reaches is asked, and the call is opened where that map places it. When the
  // map no longer places it (the call was since removed), the map itself is shown.
  const openCall = React.useCallback(
    async (change: CertaintyChange) => {
      const name = change.target ?? change.name;
      if (!name) {
        onOpen(change.file, 1);
        return;
      }
      setBusy(true);
      setError(null);
      try {
        const found = await where(toolchain, name);
        const site = findCallSite(found, change);
        if (site) {
          onOpen(site.file, site.line);
        } else {
          setQuery(name);
          setAnswer(found);
          setChanges(null);
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [toolchain, onOpen],
  );

  // Out of date: a save since the shown answer was asked. Once the map has caught up with it, the same question is
  // asked again, on screen only (a hidden tab asks when it is shown).
  const shown = answer !== null || changes !== null;
  const outdated = shown && answeredAt < saved;
  React.useEffect(() => {
    if (!outdated || busy || !visible || covered < saved) return;
    const last = lastAsked.current;
    if (last?.kind === "where") void ask(last.name);
    else if (last?.kind === "changes") void showChanges();
  }, [outdated, busy, visible, covered, saved, ask, showChanges]);

  // A question asked from elsewhere (a frame of the last error's path): put in the box and asked.
  React.useEffect(
    () =>
      useCodeMapQuestion.subscribe((s, prev) => {
        if (s.asked !== prev.asked) {
          setQuery(s.name);
          void ask(s.name);
        }
      }),
    [ask],
  );

  return (
    <div className="codemap" hidden={!visible} id="codemap-content-panel" role="tabpanel" aria-labelledby="tab-codemap">
      <form
        className="local-browser-bar"
        onSubmit={(e) => {
          e.preventDefault();
          void ask(query);
        }}
      >
        <input
          aria-label="A name in your code"
          data-qa="codemap-query"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="disposition, or qdesk.rules.disposition"
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
        />
        <button type="submit" data-qa="codemap-ask" disabled={busy}>
          {busy ? "Reading…" : "Find"}
        </button>
        <button type="button" data-qa="codemap-changes" disabled={busy} onClick={() => void showChanges()}>
          Session changes
        </button>
      </form>
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {changes ? changesAnnouncement(changes, busy) : announcement(answer, busy)}
      </div>
      <div className="codemap-body">
        {error && (
          <p className="local-browser-note" role="alert">
            {error}
          </p>
        )}
        {outdated && (
          <p className="local-browser-note" role="status" data-qa="codemap-updating">
            Updating after your last save…
          </p>
        )}
        {changes && !answer && (
          <CodeMapTimeline
            sessions={changes}
            busy={busy}
            onAsk={(name) => {
              setQuery(name);
              void ask(name);
            }}
            onOpenCall={(c) => void openCall(c)}
          />
        )}
        {!answer && !changes && !error && (
          <p className="local-browser-note">
            Type the name of a function, class or variable in your code. The map shows where it is defined, every place
            that calls it, what it calls and which files import it, and how sure each link is: certain, likely, or can't
            tell, with the reason, as lists or as a graph. A call marked contested is one the map is sure of while a
            second checker names another function, with the line to open and read to settle it. Session changes lists
            what has changed in your code since you started, in order, and each call whose certainty changed.
          </p>
        )}
        {answer &&
          answer.symbol === null &&
          (answer.matches.length === 0 ? (
            <p className="local-browser-note">Nothing in your code is named {answer.query}.</p>
          ) : (
            <Section title={`${answer.matches.length} names match ${answer.query}`}>
              {answer.matches.map((m) => (
                <li key={`${m.symbol}:${m.line}`}>
                  <button
                    type="button"
                    className="local-link"
                    onClick={() => {
                      setQuery(m.symbol);
                      void ask(m.symbol);
                    }}
                  >
                    <code>{m.symbol}</code>
                  </button>{" "}
                  <span className="codemap-muted">
                    {m.kind}, {m.file}:{m.line}
                  </span>
                </li>
              ))}
            </Section>
          ))}
        {answer && answer.symbol !== null && (
          <>
            <h3 className="codemap-symbol">
              <code>{answer.symbol}</code>
            </h3>
            <div className="codemap-view" role="group" aria-label="Show the map as">
              <button
                type="button"
                aria-pressed={view === "list"}
                data-qa="codemap-view-list"
                onClick={() => setView("list")}
              >
                List
              </button>
              <button
                type="button"
                aria-pressed={view === "graph"}
                data-qa="codemap-view-graph"
                onClick={() => setView("graph")}
              >
                Graph
              </button>
            </div>
          </>
        )}
        {answer && answer.symbol !== null && view === "graph" && (
          <CodeMapGraph
            answer={answer}
            onOpen={onOpen}
            onAsk={(name) => {
              setQuery(name);
              void ask(name);
            }}
          />
        )}
        {answer && answer.symbol !== null && view === "list" && (
          <>
            <Sites title="Defined at" sites={answer.defined} onOpen={onOpen} />
            <Sites
              title="Called from"
              sites={answer.calledFrom}
              onOpen={onOpen}
              empty="Nothing in your code calls it."
            />
            <Sites title="Tested by" sites={answer.testedBy ?? []} onOpen={onOpen} />
            <Sites title="Calls" sites={answer.calls} onOpen={onOpen} empty="It calls nothing else in your code." />
            {answer.callsPython && answer.callsPython.length > 0 && (
              <p className="codemap-muted codemap-python">
                Also calls Python's own: {answer.callsPython.map((n) => n.replace(/^builtins\./, "")).join(", ")}
              </p>
            )}
            <Sites title="Imported by" sites={answer.importedBy} onOpen={onOpen} />
            <Sites title="Read at" sites={answer.readAt} onOpen={onOpen} />
            <Sites title="A second checker says these call it too" sites={answer.contestedFrom ?? []} onOpen={onOpen} />
          </>
        )}
      </div>
    </div>
  );
}

/** The one sentence a screen reader hears when the session's changes arrive. */
function changesAnnouncement(sessions: TimelineSession[], busy: boolean): string {
  if (busy) return "";
  const last = sessions[sessions.length - 1];
  if (!last) return "No changes are recorded yet.";
  const moved = (last.certainty_changed ?? []).length;
  return (
    `This session: ${last.changed.length} ${last.changed.length === 1 ? "name" : "names"} changed.` +
    (moved ? ` How sure the map is changed ${moved} ${moved === 1 ? "time" : "times"}.` : "")
  );
}

/** The one sentence a screen reader hears when an answer arrives. */
function announcement(answer: WhereAnswer | null, busy: boolean): string {
  if (busy || !answer) return "";
  if (answer.symbol === null) {
    return answer.matches.length === 0
      ? `Nothing in your code is named ${answer.query}.`
      : `${answer.matches.length} names match ${answer.query}.`;
  }
  const n = (sites: Site[] | undefined) => (sites ?? []).length;
  const contested = contestedSites(answer).length;
  return (
    `Map for ${answer.symbol}. Defined at ${n(answer.defined)}, called from ${n(answer.calledFrom)}, calls ${n(answer.calls)}.` +
    (contested ? ` ${contested} ${contested === 1 ? "call is" : "calls are"} contested.` : "")
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="codemap-section">
      <h4>{title}</h4>
      <ul>{children}</ul>
    </section>
  );
}

function Sites({
  title,
  sites,
  onOpen,
  empty,
}: {
  title: string;
  sites: Site[];
  onOpen: (file: string, line: number) => void;
  empty?: string;
}) {
  if (sites.length === 0 && !empty) return null;
  return (
    <Section title={`${title} (${sites.length})`}>
      {sites.length === 0 ? (
        <li className="codemap-muted">{empty}</li>
      ) : (
        sites.map((s, i) => (
          <li key={`${s.file}:${s.line}:${i}`}>
            <button type="button" className="local-link" onClick={() => onOpen(s.file, s.line)}>
              {s.file}:{s.line}
            </button>
            {s.name && (
              <>
                {" "}
                <code>{s.name}</code>
              </>
            )}
            {s.certainty && (
              <span
                className={`codemap-certainty codemap-${siteWord(s) === CONTESTED ? "contested" : s.certainty}`}
                title={s.note ?? undefined}
              >
                {siteWord(s)}
              </span>
            )}
            {/* A semantic note is not shown on screen, and a tooltip on a span is out of reach of the keyboard
              and of a screen reader, so the reason is also there as text for those who read the list. */}
            {s.note && s.certainty === "semantic" && <span className="sr-only"> {s.note}</span>}
            {s.note && s.certainty !== "semantic" && <div className="codemap-note">{s.note}</div>}
            {s.contested && s.certainty === "semantic" && <ContestDetail contest={s.contested} onOpen={onOpen} />}
          </li>
        ))
      )}
    </Section>
  );
}
