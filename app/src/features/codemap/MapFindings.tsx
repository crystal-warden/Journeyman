import { InlineMarkdown } from "../../flows/InlineMarkdown";
import {
  frameSymbol,
  sentence,
  useCodeMapQuestion,
  type Finding,
  type Frame,
  type Outcome,
  type SinceGreen,
} from "./diagnostics";

const GROUPS: { outcome: Outcome; title: string }[] = [
  { outcome: "confirmed", title: "Known" },
  { outcome: "candidate", title: "Worth checking" },
  { outcome: "unknown", title: "Can't tell" },
];

/** The last failed run, explained from the code map, under the lesson: what is known, what is worth checking, and
 *  what the map cannot tell. Shown for the chapter the run belonged to (`forChapter`). */
export function MapFindings({
  findings,
  frames = [],
  sinceGreen = [],
  forChapter,
  chapterId,
  onOpen,
}: {
  findings: Finding[];
  frames?: Frame[];
  sinceGreen?: SinceGreen[];
  forChapter: string | null;
  chapterId: string | null;
  onOpen: (file: string, line: number) => void;
}) {
  if ((findings.length === 0 && sinceGreen.length === 0) || forChapter !== chapterId) return null;
  return (
    <section className="map-findings" aria-label="The error, from the code map" data-qa="map-findings">
      <h4>The error, from the code map</h4>
      {GROUPS.map(({ outcome, title }) => {
        const items = findings.filter((f: Finding) => f.outcome === outcome);
        if (items.length === 0) return null;
        return (
          <div key={outcome} className={`map-findings-group map-${outcome}`}>
            <div className="map-findings-title">{title}</div>
            <ul>
              {items.map((f, i) => {
                const { text, site } = sentence(f);
                const [file, line] = site
                  ? [site.slice(0, site.lastIndexOf(":")), Number(site.slice(site.lastIndexOf(":") + 1))]
                  : [];
                return (
                  <li key={i}>
                    <InlineMarkdown text={text} />
                    {site && (
                      <button
                        type="button"
                        className="local-link"
                        onClick={() => onOpen(file as string, line as number)}
                      >
                        {site}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
      {frames.length > 1 && (
        <div className="map-findings-group map-observed">
          <div className="map-findings-title">Observed in this run</div>
          <p className="codemap-muted map-observed-note">
            The path this error took through your code, outermost first. It shows the calls that were still running when
            it happened, not everything that ran before.
          </p>
          <ol>
            {frames.map((f, i) => {
              const symbol = frameSymbol(f);
              return (
                <li key={i}>
                  <button type="button" className="local-link" onClick={() => onOpen(f.file as string, f.line)}>
                    {f.file}:{f.line}
                  </button>{" "}
                  <code>{f.function}</code>
                  {symbol && (
                    <button
                      type="button"
                      className="local-link map-observed-map"
                      data-qa={`map-frame-${i}`}
                      aria-label={`Map ${symbol}`}
                      onClick={() => useCodeMapQuestion.getState().ask(symbol)}
                    >
                      map
                    </button>
                  )}
                </li>
              );
            })}
          </ol>
        </div>
      )}
      {sinceGreen.map((g) => {
        const name = g.test.split(".").pop();
        const candidates = g.findings.filter((f) => f.outcome === "candidate");
        const rest = g.findings.filter((f) => f.outcome !== "candidate");
        return (
          <div key={g.test} className="map-findings-group map-since" data-qa={`since-green-${name}`}>
            <div className="map-findings-title">
              Since <code>{name}</code> last passed
            </div>
            <ul>
              {rest.map((f, i) => (
                <li key={i}>
                  <InlineMarkdown text={sentence(f).text} />
                </li>
              ))}
            </ul>
            {candidates.length > 0 && (
              <>
                <div className="map-since-check">Worth checking: changed, and on this test's path</div>
                <ul>
                  {candidates.map((f, i) => (
                    <li key={i}>
                      <InlineMarkdown text={sentence(f).text} />
                      <button
                        type="button"
                        className="local-link map-observed-map"
                        aria-label={`Map ${f.subject ?? "this name"}`}
                        onClick={() => useCodeMapQuestion.getState().ask(f.subject ?? "")}
                      >
                        map
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        );
      })}
    </section>
  );
}
