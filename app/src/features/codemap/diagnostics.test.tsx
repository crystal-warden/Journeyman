import { describe, it, expect, beforeEach } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { frameSymbol, hasTraceback, sentence, useMapFindings, worthFollowingUp, type Finding } from "./diagnostics";
import { MapFindings } from "./MapFindings";

// Every claim the code map's diagnosis can make (contextcloud/diagnose.py), as it makes them.
const CLAIMS: Finding[] = [
  { outcome: "confirmed", claim: "raised_at", site: "main.py:4", function: "main" },
  { outcome: "confirmed", claim: "not_defined", subject: "untis", module: "main" },
  { outcome: "confirmed", claim: "not_imported", subject: "disposition", module: "report" },
  { outcome: "confirmed", claim: "defined_at", subject: "units", site: "main.py:2" },
  { outcome: "confirmed", claim: "module_lacks", subject: "Finding", module: "model" },
  { outcome: "confirmed", claim: "module_absent", subject: "qdesc" },
  { outcome: "confirmed", claim: "module_at", subject: "qdesk.rules", site: "qdesk/rules.py:1" },
  { outcome: "confirmed", claim: "import_cycle", subject: "a,b" },
  {
    outcome: "confirmed",
    claim: "signature",
    subject: "due_date",
    site: "capa.py:4",
    params: ["found_on", "severity"],
  },
  { outcome: "candidate", claim: "similar_name", subject: "untis", name: "units", site: "main.py:2" },
  { outcome: "candidate", claim: "import_from", subject: "Finding", module: "rules" },
  { outcome: "candidate", claim: "reexport", subject: "Finding", module: "desk" },
  { outcome: "candidate", claim: "circular_import", subject: "a,b" },
  { outcome: "candidate", claim: "similar_module", subject: "qdesc", name: "qdesk" },
  { outcome: "candidate", claim: "similar_attribute", subject: "untis", name: "units", site: "lot.py:3" },
  { outcome: "candidate", claim: "import_module", subject: "qdesk.rules" },
  { outcome: "unknown", claim: "stale", subject: "main.py" },
  { outcome: "unknown", claim: "cause", reason: "a KeyError says what failed, not why" },
  // since-green (contextcloud/evidence.py)
  { outcome: "confirmed", claim: "last_green", run: 3, time: "2026-10-16 10:32:00" },
  { outcome: "confirmed", claim: "changed", subject: "desk.tally", how: "edited" },
  { outcome: "candidate", claim: "on_path", subject: "desk.tally", reach: "certain" },
  { outcome: "candidate", claim: "on_path", subject: "desk.tally", reach: "likely" },
  { outcome: "candidate", claim: "on_path", subject: "desk.tally", reach: "unresolved" },
  { outcome: "unknown", claim: "no_green" },
  { outcome: "unknown", claim: "no_record" },
];

describe("the code map's explanation of an error", () => {
  beforeEach(() => useMapFindings.getState().clear());

  it("has a sentence of its own for every claim the diagnosis makes", () => {
    for (const f of CLAIMS) expect(sentence(f).text, f.claim).not.toBe(f.claim);
  });

  it("never tells the learner what to change: a candidate is something to check", () => {
    for (const f of CLAIMS) expect(sentence(f).text, f.claim).not.toMatch(/\b(change|replace|rename|fix|should be)\b/i);
    expect(sentence(CLAIMS[9]).text).toBe("`units` is spelled like `untis`. Compare the two names.");
  });

  it("groups what is known, what is worth checking and what it can't tell, for the chapter the run belonged to", () => {
    const findings = CLAIMS.slice(0, 4).concat(CLAIMS[9], CLAIMS[17]);
    const html = renderToStaticMarkup(
      <MapFindings findings={findings} forChapter="tut-03-01-01" chapterId="tut-03-01-01" onOpen={() => {}} />,
    );
    expect(html).toContain("Known");
    expect(html).toContain("Worth checking");
    expect(html).toContain("Can&#x27;t tell");
    expect(html.indexOf("Known")).toBeLessThan(html.indexOf("Worth checking"));
    expect(
      renderToStaticMarkup(
        <MapFindings findings={findings} forChapter="tut-03-01-01" chapterId="another" onOpen={() => {}} />,
      ),
    ).toBe("");
  });

  it("names a frame's function as the map knows it, and shows the path only as this run's observation", () => {
    expect(frameSymbol({ file: "qdesk/report.py", line: 9, function: "tally" })).toBe("qdesk.report.tally");
    expect(frameSymbol({ file: "qdesk/__init__.py", line: 2, function: "load" })).toBe("qdesk.load");
    expect(frameSymbol({ file: "main.py", line: 1, function: "<module>" })).toBeNull();
    const frames = [
      { file: "main.py", line: 3, function: "<module>" },
      { file: "transform.py", line: 2, function: "normalize" },
    ];
    const html = renderToStaticMarkup(
      <MapFindings findings={CLAIMS.slice(0, 1)} frames={frames} forChapter="c" chapterId="c" onOpen={() => {}} />,
    );
    expect(html).toContain("Observed in this run");
    expect(html).toContain("not everything that ran before");
    expect(html).toContain('data-qa="map-frame-1"');
    expect(html).not.toContain('data-qa="map-frame-0"');
  });

  it("sets a failing test against what changed since it last passed, changes on its path as things to check", () => {
    const sinceGreen = [
      { test: "gates.test_desk.Gate.test_report", findings: [CLAIMS[18], CLAIMS[19], CLAIMS[20], CLAIMS[22]] },
    ];
    const html = renderToStaticMarkup(
      <MapFindings findings={[]} sinceGreen={sinceGreen} forChapter="c" chapterId="c" onOpen={() => {}} />,
    );
    expect(html).toContain("<code>test_report</code> last passed");
    expect(html).toContain("It last passed in run 3, at 10:32.");
    expect(html).toContain("Worth checking: changed, and on this test");
    expect(html).toContain("may reach it, through a call the map could not resolve");
  });
});

describe("which runs the code map reads", () => {
  it("reads a traceback", () => {
    expect(
      hasTraceback(
        "Traceback (most recent call last):\n  File \"main.py\", line 4, in main\nNameError: name 'untis' is not defined\n",
      ),
    ).toBe(true);
  });

  it("reads a SyntaxError that stopped the program before it ran, which has no Traceback header", () => {
    const out = "  File \"main.py\", line 3\n    if units > 2\n                ^\nSyntaxError: expected ':'\n";
    expect(hasTraceback(out)).toBe(true);
    expect(hasTraceback(out.replace(/\n/g, "\r\n"))).toBe(true);
    expect(hasTraceback('  File "main.py", line 2\n    print(x)\nIndentationError: unexpected indent\n')).toBe(true);
  });

  it("reads an exception group's report", () => {
    const out =
      '  + Exception Group Traceback (most recent call last):\n  |   File "desk.py", line 9, in <module>\n' +
      "  | ExceptionGroup: two lots failed (2 sub-exceptions)\n  +-+---------------- 1 ----------------\n";
    expect(hasTraceback(out)).toBe(true);
    expect(worthFollowingUp(out)).toBe(true);
  });

  it("leaves a run alone that printed only its own text, even one that mentions an error", () => {
    expect(hasTraceback("L1001 HOLD\nL1002 SHELVE\n")).toBe(false);
    expect(hasTraceback("SyntaxError: is how Python reports a typo\n")).toBe(false);
    expect(hasTraceback('  File "main.py", line 3\nnothing went wrong\n')).toBe(false);
  });
});
