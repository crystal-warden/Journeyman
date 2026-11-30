import type { Contest } from "./codemap";
import { engineWords, place, whyWords } from "./contested";

/**
 * A contested call, under its line in the list and under the graph: what the map is sure of, what the second checker
 * says, and the call to open and read to settle it. Each place is a button that opens the file at that line. Why the
 * map is sure (the checks the call passed) is folded away, for a learner who wants to trace it.
 */
export function ContestDetail({ contest, onOpen }: { contest: Contest; onOpen: (file: string, line: number) => void }) {
  const trace = place(contest.trace);
  const at = (file: string | null | undefined, line: number | null | undefined) =>
    file && line ? (
      <button type="button" className="local-link" onClick={() => onOpen(file, line)}>
        {file}:{line}
      </button>
    ) : null;
  return (
    <div className="codemap-note codemap-contest" data-qa="codemap-contest">
      <p>
        The map is sure this call reaches <code>{contest.contextCloud}</code>.
      </p>
      {contest.engines.map((e) => (
        <p key={e.engine}>
          {e.status === "definite" && !e.agrees ? (
            <>
              {e.label}, a second checker, says it reaches <code>{e.target}</code>
              {e.file && e.line ? <> at {at(e.file, e.line)}</> : null}.
            </>
          ) : (
            engineWords(e)
          )}
        </p>
      ))}
      <p>To settle it, open {trace ? at(trace.file, trace.line) : contest.trace} and follow the call yourself.</p>
      {contest.why.length > 0 && (
        <details>
          <summary>Why the map is sure</summary>
          <ul>
            {whyWords(contest.why).map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
