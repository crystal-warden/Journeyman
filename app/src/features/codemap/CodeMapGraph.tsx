import { CERTAINTY_LABEL, type Certainty, type WhereAnswer } from "./codemap";
import { ContestDetail } from "./ContestDetail";
import { CONTESTED, contestedSites, contestWords } from "./contested";
import { COLUMN_MAX, foldSites, type GraphNode } from "./graphModel";

/**
 * The code map drawn as a graph: the name asked about in the middle, what calls it on the left (the lesson's tests
 * among them, marked), what it calls on the right. A line's style says how sure the link is (solid certain, dashed
 * likely, dotted can't tell), and the same word is in every node's label, so colour and dash are never the only
 * signal. A certain call a second checker contests has the word contested in its box and its label, and is spelled
 * out under the graph with both answers and the line to open. Choosing a node asks the map about that name, so the
 * graph is walked one name at a time; choosing the name in the middle opens its definition.
 */

/** The last parts of a dotted name, cut to what fits in a node; the whole name is in its label. */
function short(name: string, room = 24): string {
  const parts = name.split(".");
  const tail = parts.length > 2 ? parts.slice(-2).join(".") : name;
  return tail.length > room ? `${tail.slice(0, room - 1)}…` : tail;
}

const DASH: Record<Certainty, string | undefined> = { semantic: undefined, heuristic: "7 5", unknown: "2 4" };

const W = 680;
const NODE_W = 190;
const NODE_H = 30;
const GAP = 12;
const LEFT_X = 8;
const MID_X = (W - NODE_W) / 2;
const RIGHT_X = W - NODE_W - 8;

export function CodeMapGraph({
  answer,
  onAsk,
  onOpen,
}: {
  answer: WhereAnswer;
  onAsk: (name: string) => void;
  onOpen: (file: string, line: number) => void;
}) {
  const symbol = answer.symbol ?? answer.query;
  const callers = [...foldSites(answer.calledFrom), ...foldSites(answer.testedBy ?? [], true)];
  const callees = foldSites(answer.calls);
  const left = callers.slice(0, COLUMN_MAX);
  const right = callees.slice(0, COLUMN_MAX);
  const leftMore = callers.length - left.length;
  const rightMore = callees.length - right.length;
  const rows = Math.max(left.length + (leftMore > 0 ? 1 : 0), right.length + (rightMore > 0 ? 1 : 0), 1);
  const height = rows * (NODE_H + GAP) + GAP;
  const y = (i: number, count: number) => (height - count * (NODE_H + GAP) + GAP) / 2 + i * (NODE_H + GAP);
  const midY = (height - NODE_H) / 2;
  const defined = answer.defined[0];
  // Every contested call of the answer, in the list's order, spelled out under the graph: a box has no room for both
  // answers and the line to open.
  const contested = contestedSites(answer);

  const node = (n: GraphNode, x: number, top: number, side: "caller" | "callee") => {
    const role = side === "caller" ? (n.test ? "a test that calls it" : "calls it") : "it calls this";
    const times = n.sites > 1 ? `, ${n.sites} places` : "";
    // A call whose target can't be told has no name to ask about, so it is shown but is not a button.
    const walkable = n.certainty !== "unknown" || side === "caller";
    const word = n.contested ? CONTESTED : CERTAINTY_LABEL[n.certainty];
    const why = n.contested ? ` ${contestWords(n.contested)}` : n.note ? ` ${n.note}.` : "";
    const label = `${n.name}, ${role}, ${word}${times}.${why}${walkable ? " Show its map." : ""}`;
    const act = () => onAsk(n.name);
    // The words in the box: "test" before a test, "contested" before a contested line, and the name in the room left.
    const lead = `${n.test ? "test " : ""}${n.contested ? `${CONTESTED} ` : ""}`;
    return (
      <g
        key={`${side}:${n.name}`}
        className={`codemap-graph-node codemap-graph-${n.certainty}${n.test ? " codemap-graph-test" : ""}${n.contested ? " codemap-graph-contested" : ""}`}
        transform={`translate(${x},${top})`}
        role={walkable ? "button" : "img"}
        tabIndex={walkable ? 0 : undefined}
        aria-label={label}
        data-qa={`codemap-graph-${side}`}
        onClick={walkable ? act : undefined}
        onKeyDown={
          walkable
            ? (e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  act();
                }
              }
            : undefined
        }
      >
        <title>{label}</title>
        <rect width={NODE_W} height={NODE_H} rx={6} strokeDasharray={DASH[n.certainty]} />
        <text x={10} y={NODE_H / 2} dominantBaseline="central">
          {n.contested ? <tspan className="codemap-graph-word">{lead}</tspan> : lead}
          {short(n.name, 24 - lead.length - (n.sites > 1 ? 3 : 0))}
          {n.sites > 1 ? ` ×${n.sites}` : ""}
        </text>
      </g>
    );
  };

  const edge = (from: [number, number], to: [number, number], n: GraphNode, key: string) => {
    const [x1, y1] = from;
    const [x2, y2] = to;
    const bend = (x2 - x1) / 2;
    const certainty: Certainty = n.certainty;
    return (
      <path
        key={key}
        className={`codemap-graph-edge codemap-graph-${n.contested ? "contested" : certainty}`}
        d={`M${x1},${y1} C${x1 + bend},${y1} ${x2 - bend},${y2} ${x2},${y2}`}
        strokeDasharray={DASH[certainty]}
        markerEnd="url(#codemap-arrow)"
      />
    );
  };

  const more = (count: number, x: number, top: number, side: string) => (
    <text
      key={`more:${side}`}
      className="codemap-graph-more"
      x={x + NODE_W / 2}
      y={top + NODE_H / 2}
      textAnchor="middle"
      dominantBaseline="central"
    >
      and {count} more in the list
    </text>
  );

  const leftCount = left.length + (leftMore > 0 ? 1 : 0);
  const rightCount = right.length + (rightMore > 0 ? 1 : 0);
  const summary = `Graph for ${symbol}: ${callers.length} ${callers.length === 1 ? "caller" : "callers"} on the left, ${callees.length} ${callees.length === 1 ? "call" : "calls"} on the right.`;

  return (
    <figure className="codemap-graph">
      <svg viewBox={`0 0 ${W} ${height}`} role="group" aria-label={summary} data-qa="codemap-graph">
        <defs>
          <marker
            id="codemap-arrow"
            viewBox="0 0 10 10"
            refX="10"
            refY="5"
            markerWidth="7"
            markerHeight="7"
            orient="auto-start-reverse"
          >
            <path d="M0,0 L10,5 L0,10 z" className="codemap-graph-arrowhead" />
          </marker>
        </defs>
        {left.map((n, i) =>
          edge([LEFT_X + NODE_W, y(i, leftCount) + NODE_H / 2], [MID_X, midY + NODE_H / 2], n, `e:l:${n.name}`),
        )}
        {right.map((n, i) =>
          edge([MID_X + NODE_W, midY + NODE_H / 2], [RIGHT_X, y(i, rightCount) + NODE_H / 2], n, `e:r:${n.name}`),
        )}
        {left.map((n, i) => node(n, LEFT_X, y(i, leftCount), "caller"))}
        {leftMore > 0 && more(leftMore, LEFT_X, y(left.length, leftCount), "left")}
        <g
          className="codemap-graph-node codemap-graph-focus"
          transform={`translate(${MID_X},${midY})`}
          role="button"
          tabIndex={defined ? 0 : undefined}
          aria-label={`${symbol}, the name asked about.${defined ? ` Open its definition, ${defined.file} line ${defined.line}.` : ""}`}
          data-qa="codemap-graph-focus"
          onClick={defined ? () => onOpen(defined.file, defined.line) : undefined}
          onKeyDown={
            defined
              ? (e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onOpen(defined.file, defined.line);
                  }
                }
              : undefined
          }
        >
          <title>{symbol}</title>
          <rect width={NODE_W} height={NODE_H} rx={6} />
          <text x={NODE_W / 2} y={NODE_H / 2} textAnchor="middle" dominantBaseline="central">
            {short(symbol)}
          </text>
        </g>
        {right.map((n, i) => node(n, RIGHT_X, y(i, rightCount), "callee"))}
        {rightMore > 0 && more(rightMore, RIGHT_X, y(right.length, rightCount), "right")}
      </svg>
      <figcaption className="codemap-graph-legend">
        <span>
          <svg width="28" height="8" aria-hidden="true">
            <line x1="0" y1="4" x2="28" y2="4" className="codemap-graph-edge" />
          </svg>{" "}
          certain
        </span>
        <span>
          <svg width="28" height="8" aria-hidden="true">
            <line x1="0" y1="4" x2="28" y2="4" className="codemap-graph-edge" strokeDasharray={DASH.heuristic} />
          </svg>{" "}
          likely
        </span>
        <span>
          <svg width="28" height="8" aria-hidden="true">
            <line x1="0" y1="4" x2="28" y2="4" className="codemap-graph-edge" strokeDasharray={DASH.unknown} />
          </svg>{" "}
          can't tell
        </span>
        {contested.length > 0 && (
          <span>
            <svg width="28" height="8" aria-hidden="true">
              <line x1="0" y1="4" x2="28" y2="4" className="codemap-graph-edge codemap-graph-contested" />
            </svg>{" "}
            contested, a second checker names another function
          </span>
        )}
        <span className="codemap-muted">Choose a name to see its map. Choose the middle to open it.</span>
      </figcaption>
      {contested.length > 0 && (
        <section className="codemap-section" data-qa="codemap-graph-contested">
          <h4>Contested calls ({contested.length})</h4>
          <ul>
            {contested.map((s, i) => (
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
                <span className="codemap-certainty codemap-contested">{CONTESTED}</span>
                {s.contested && <ContestDetail contest={s.contested} onOpen={onOpen} />}
              </li>
            ))}
          </ul>
        </section>
      )}
    </figure>
  );
}
