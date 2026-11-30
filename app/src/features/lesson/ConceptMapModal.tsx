import { useEffect, useMemo, useRef, useState } from "react";
import {
  conceptSummary,
  countConcepts,
  filterConceptMap,
  type ConceptFilter,
  type ConceptGroup,
  type ConceptKind,
  type ConceptRow,
} from "./conceptMap";
import { useDialogFocus } from "../app/useDialogFocus";

/** The kind as the learner reads it beside the name. */
const KIND_LABEL: Record<ConceptKind, string> = {
  language: "language",
  library: "library",
  skill: "skill",
  tool: "tool",
};

/** How many "Used next in" lessons a row lists before it says how many more there are. */
const USED_NEXT_SHOWN = 3;

const rowId = (id: string) => `concept-row-${id}`;

/**
 * Go > Concept Map…: every concept in the pack, by act, with the lesson that teaches it, what it builds on,
 * where it is used next and whether the learner has learned it, read it or not reached it yet. Mounted only while
 * open, so it shows the progress as of opening. The list is the one view today; a graph view later takes the same
 * `groups` and sits beside `ConceptList` behind a view switch, so nothing here depends on the rows being a list.
 */
export function ConceptMapModal({
  groups,
  onOpenLesson,
  onClose,
}: {
  groups: ConceptGroup[];
  /** Open a lesson in the reader by its index in the pack's chapter list. */
  onOpenLesson: (index: number) => void;
  onClose: () => void;
}) {
  const ref = useDialogFocus(onClose);
  const [filter, setFilter] = useState<ConceptFilter>("all");
  const [query, setQuery] = useState("");
  // A "Builds on" link names a concept; its row gets focus once it is rendered, which may need the filter widened.
  // The id waits in a ref and the tick asks for the render after which the effect below focuses the row.
  const pendingFocus = useRef<string | null>(null);
  const [jumpTick, setJumpTick] = useState(0);

  const all = useMemo(() => countConcepts(groups), [groups]);
  const shown = useMemo(() => filterConceptMap(groups, filter, query), [groups, filter, query]);
  const shownCount = countConcepts(shown).total;
  const summary = conceptSummary(all, shownCount, filter, query);

  useEffect(() => {
    const id = pendingFocus.current;
    if (!id) return;
    pendingFocus.current = null;
    const row = ref.current?.querySelector<HTMLElement>(`#${CSS.escape(rowId(id))}`);
    if (row) {
      row.scrollIntoView({ block: "nearest" });
      row.focus();
    }
  }, [jumpTick, ref]);

  const jumpTo = (id: string) => {
    // The row is hidden when the filter or the search leaves it out; show everything so the jump lands.
    pendingFocus.current = id;
    setFilter("all");
    setQuery("");
    setJumpTick((t) => t + 1);
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="concept-map-title"
      aria-describedby="concept-map-intro"
    >
      <div className="modal-content settings-content concept-map-content" ref={ref}>
        <div className="modal-header">
          <h2 id="concept-map-title" className="settings-title">
            Concept Map
          </h2>
          <button type="button" className="btn btn-icon-only" onClick={onClose} aria-label="Close Concept Map">
            ✕
          </button>
        </div>
        <div className="modal-body settings-body">
          <p id="concept-map-intro" className="settings-hint">
            Every concept this pack teaches, by act. A concept is learned once you finish its lesson, read once you have
            read the lesson, and not yet until then. Choose a lesson to open it.
          </p>
          <div className="concept-controls">
            <fieldset className="settings-fieldset concept-filter">
              <legend>Show</legend>
              <div className="settings-options">
                {(["all", "known"] as const).map((f) => (
                  <span key={f} className="settings-option">
                    <input
                      type="radio"
                      id={`concept-filter-${f}`}
                      name="concept-filter"
                      checked={filter === f}
                      onChange={() => setFilter(f)}
                    />
                    <label htmlFor={`concept-filter-${f}`}>{f === "all" ? "All" : "What I know"}</label>
                  </span>
                ))}
              </div>
            </fieldset>
            <div className="concept-search">
              <label htmlFor="concept-search">Search by name</label>
              <input
                id="concept-search"
                type="search"
                className="concept-search-input"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                autoComplete="off"
              />
            </div>
          </div>
          <p className="settings-hint concept-summary" role="status" aria-live="polite">
            {summary}
          </p>
          <ConceptList groups={shown} onOpenLesson={onOpenLesson} onJumpTo={jumpTo} />
        </div>
      </div>
    </div>
  );
}

/** The list view: one section per act, one row per concept. */
function ConceptList({
  groups,
  onOpenLesson,
  onJumpTo,
}: {
  groups: ConceptGroup[];
  onOpenLesson: (index: number) => void;
  onJumpTo: (conceptId: string) => void;
}) {
  return (
    <>
      {groups.map((g, i) => {
        const headingId = `concept-act-${i}`;
        return (
          <section
            key={g.key}
            className="settings-section"
            aria-labelledby={g.heading ? headingId : undefined}
            aria-label={g.heading ? undefined : "Other pages"}
          >
            {g.heading && <h3 id={headingId}>{g.heading}</h3>}
            <ul className="concept-list">
              {g.concepts.map((c) => (
                <ConceptItem key={c.id} row={c} onOpenLesson={onOpenLesson} onJumpTo={onJumpTo} />
              ))}
            </ul>
          </section>
        );
      })}
    </>
  );
}

function ConceptItem({
  row,
  onOpenLesson,
  onJumpTo,
}: {
  row: ConceptRow;
  onOpenLesson: (index: number) => void;
  onJumpTo: (conceptId: string) => void;
}) {
  const more = row.usedNext.length - USED_NEXT_SHOWN;
  return (
    <li
      id={rowId(row.id)}
      tabIndex={-1}
      className={row.status === "not yet" ? "concept-row concept-row-notyet" : "concept-row"}
    >
      <div className="concept-head">
        <span className="concept-name">{row.name}</span>
        {row.kind && <span className="concept-kind">{KIND_LABEL[row.kind]}</span>}
        <span className="concept-status">{row.status}</span>
      </div>
      <dl className="concept-facts">
        <div className="concept-fact">
          <dt>Taught in</dt>
          <dd>
            <button type="button" className="concept-link" onClick={() => onOpenLesson(row.taughtIn.index)}>
              <span className="sr-only">Open lesson </span>
              {row.taughtIn.text}
            </button>
          </dd>
        </div>
        {row.buildsOn.length > 0 && (
          <div className="concept-fact">
            <dt>Builds on</dt>
            <dd>
              {row.buildsOn.map((b, i) => (
                <span key={b.id}>
                  {i > 0 && ", "}
                  <button type="button" className="concept-link" onClick={() => onJumpTo(b.id)}>
                    <span className="sr-only">Go to the concept </span>
                    {b.name}
                  </button>
                </span>
              ))}
            </dd>
          </div>
        )}
        {row.usedNext.length > 0 && (
          <div className="concept-fact">
            <dt>Used next in</dt>
            <dd>
              {row.usedNext.slice(0, USED_NEXT_SHOWN).map((l, i) => (
                <span key={l.id}>
                  {i > 0 && ", "}
                  <button type="button" className="concept-link" onClick={() => onOpenLesson(l.index)}>
                    <span className="sr-only">Open lesson </span>
                    {l.text}
                  </button>
                </span>
              ))}
              {more > 0 && <span className="concept-more">{` and ${more} more`}</span>}
            </dd>
          </div>
        )}
      </dl>
    </li>
  );
}
