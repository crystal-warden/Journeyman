import type { CertaintyChange, TimelineSession } from "./codemap";
import { changeWords, eventWithoutCertainty } from "./contested";

/**
 * This session's changes, read from the code map's edit log: what changed in your code in the order it changed, the
 * renames, anything written in the editor and not saved, the file changed most, and each call whose certainty changed
 * (certain to can't tell after a patch elsewhere and back, or a certain call a second checker now contests). A changed
 * name is a button that shows its map, and a call whose certainty changed is a button that opens the call. First
 * readings of a file are left out of the list, since they record no change of yours.
 */
export function CodeMapTimeline({
  sessions,
  onAsk,
  onOpenCall,
  busy = false,
}: {
  sessions: TimelineSession[];
  onAsk: (name: string) => void;
  onOpenCall?: (change: CertaintyChange) => void;
  busy?: boolean;
}) {
  const session = sessions[sessions.length - 1];
  if (!session) {
    return <p className="local-browser-note">No changes are recorded yet. Save a file and ask again.</p>;
  }
  const events = session.events.filter((e) => e.change);
  const at = new Map(session.events.map((e) => [e.event, e.at]));
  const moved = session.certainty_changed ?? [];
  const unsaved = new Set(session.created_unsaved);
  const renamedTo = new Map(session.renamed.map(([from, to]) => [to, from]));
  return (
    <div className="codemap-timeline" data-qa="codemap-timeline">
      <h3 className="codemap-symbol">
        This session, {clock(session.started)} to {clock(session.ended)}
      </h3>
      <section className="codemap-section">
        <h4>Changed, in order ({session.changed.length})</h4>
        <ul>
          {session.changed.length === 0 && <li className="codemap-muted">Nothing in your code has changed yet.</li>}
          {session.changed.map(([name]) => (
            <li key={name}>
              <button
                type="button"
                className="local-link"
                onClick={() => onAsk(name)}
                aria-label={`${name}, show its map`}
              >
                <code>{name}</code>
              </button>
              {renamedTo.has(name) && (
                <span className="codemap-muted">
                  {" "}
                  renamed from <code>{renamedTo.get(name)}</code>
                </span>
              )}
              {unsaved.has(name) && <span className="codemap-muted"> written in the editor, not saved</span>}
            </li>
          ))}
        </ul>
      </section>
      {session.most_churn && events.length > 1 && <p className="codemap-muted">Changed most: {session.most_churn}</p>}
      <section className="codemap-section">
        <h4>What happened ({events.length})</h4>
        <ol className="codemap-events">
          {events.map((e) => (
            <li key={e.event}>
              <span className="codemap-muted">{clock(e.at)}</span> {eventWithoutCertainty(e.words, e.certainty_changed)}
            </li>
          ))}
        </ol>
      </section>
      {moved.length > 0 && (
        <section className="codemap-section" data-qa="codemap-certainty-changes">
          <h4>How sure the map is ({moved.length})</h4>
          {session.certainty_words && <p className="codemap-muted">{session.certainty_words}</p>}
          <ol className="codemap-events">
            {moved.map((c, i) => (
              <li key={`${c.event}:${i}`}>
                <span className="codemap-muted">{clock(at.get(c.event) ?? session.ended)}</span>{" "}
                {(c.direction === "contested" || c.direction === "uncontested") && (
                  <span
                    className={`codemap-certainty codemap-${c.direction === "contested" ? "contested" : "semantic"}`}
                  >
                    {c.direction === "contested" ? "contested" : "no longer contested"}
                  </span>
                )}{" "}
                {changeWords(c)}{" "}
                {onOpenCall && (
                  <button
                    type="button"
                    className="local-link"
                    data-qa="codemap-certainty-call"
                    disabled={busy}
                    aria-label={`Open the call to ${c.target ?? c.name ?? "it"} in ${c.file}`}
                    onClick={() => onOpenCall(c)}
                  >
                    {c.file}
                  </button>
                )}
              </li>
            ))}
          </ol>
        </section>
      )}
    </div>
  );
}

/** A time of day in the learner's own clock. */
function clock(seconds: number): string {
  return new Date(seconds * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}
