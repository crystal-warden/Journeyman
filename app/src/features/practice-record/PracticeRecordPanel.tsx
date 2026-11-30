import { useCallback, useEffect, useState } from "react";
import {
  IDLE_GAP_SECONDS,
  readForest,
  readLedger,
  timeByPack,
  verifyChain,
  type PackTime,
  type SessionRecord,
  type WorkSource,
} from "../../ledger/chain";
import { buildTranscript } from "../../ledger/transcript";
import { buildRecordV2, type RecordV2 } from "../../ledger/recordV2";
import { buildReport, renderReportText } from "../../verifier/report";
import { anchorClaim, anchorStatus, type AnchorState } from "../../ledger/anchor";
import { describeSignatures, deviceKeysOf, verifyDeviceSignatures } from "../../ledger/deviceSignature";
import { checkPracticeRecord } from "../../verifier/checkRecord";
import { embedRecord } from "../../verifier/embed";
import { CountersignSection } from "./CountersignSection";
import { importProgressBundle, type ImportSummary } from "../../ledger/bundle";
import { downloadProgressBundle } from "../../ledger/bundleFile";

/**
 * The learner's practice record — the point at which the ledger stops being an implementation
 * detail and becomes something they hold.
 *
 * Two deliberate choices in this UI:
 *
 * 1. **The disclosure is shown BEFORE the download, not after.** An exported transcript leaves the
 *    device and is beyond the reach of any later erasure. Telling someone that in a document they
 *    read afterwards is not telling them; the export is therefore a two-step flow where the middle
 *    step is reading what they are about to hand over.
 *
 * 2. **Verify accepts any transcript, not only this device's.** The value of a self-verifying
 *    record is that the person *receiving* it can check it. If verification only worked for your own
 *    file it would be a decoration.
 *
 * The vocabulary is attestation, never adjudication: hours and observed work, no grade, level, or
 * certification. Journeyman emits evidence; a guild, employer or school decides what it is worth.
 */

type ExportStage = "idle" | "review";

function hours(seconds: number): string {
  return (seconds / 3600).toFixed(1);
}

/** Who saw the work, in the order a reader should weigh it. */
const WORK_GROUPS: [WorkSource, string][] = [
  ["observed", "Observed by Journeyman"],
  ["reported", "Reported by the interface"],
  ["earlier", "Recorded before Journeyman marked who saw it"],
];

function RecordSummarySection({
  summary,
  byPack,
  hasLessons,
}: {
  summary: ReturnType<typeof buildTranscript>["summary"];
  byPack: PackTime[];
  hasLessons: boolean;
}) {
  return (
    <section aria-labelledby="record-summary-heading" style={{ marginTop: "16px" }}>
      <h3 id="record-summary-heading" style={{ fontSize: "1rem" }}>
        Recorded so far
      </h3>
      <div style={{ display: "flex", gap: "24px", flexWrap: "wrap", margin: "8px 0" }}>
        <div>
          <div style={{ fontSize: "1.6rem", fontWeight: 700 }}>
            {hours(summary.activeSeconds ?? summary.totalSeconds)}
          </div>
          <div style={{ fontSize: "0.8rem", color: "var(--text-secondary)" }}>hours of practice</div>
        </div>
        <div>
          <div style={{ fontSize: "1.6rem", fontWeight: 700 }}>{summary.sessions}</div>
          <div style={{ fontSize: "0.8rem", color: "var(--text-secondary)" }}>sessions</div>
        </div>
      </div>
      <p style={{ fontSize: "0.8rem", color: "var(--text-secondary)" }}>
        Practice is the time between pieces of recorded work. A gap of more than {IDLE_GAP_SECONDS / 60} minutes with
        nothing recorded counts as time away.
      </p>
      {byPack.length > 1 && (
        <>
          <h4 style={{ fontSize: "0.85rem", marginTop: "12px" }}>By pack</h4>
          <ul style={{ fontSize: "0.85rem", margin: "4px 0 0 18px" }} data-qa="record-by-pack">
            {byPack.map((p) => (
              <li key={p.pack}>
                {p.pack}: <strong>{hours(p.seconds)} h</strong>, {p.sessions} session{p.sessions === 1 ? "" : "s"}
              </li>
            ))}
          </ul>
        </>
      )}

      {Object.keys(summary.work).length === 0 ? (
        <p style={{ fontSize: "0.85rem", color: "var(--text-secondary)" }}>
          {hasLessons
            ? "Nothing recorded yet. Run your code, pass a lesson or answer a quiz and it will appear here."
            : "Nothing recorded yet. Run your code or answer a quiz and it will appear here."}
        </p>
      ) : (
        WORK_GROUPS.map(([source, title]) => {
          const counts = summary.workBySource?.[source] ?? (source === "earlier" ? summary.work : {});
          const rows = Object.entries(counts).sort();
          return rows.length ? (
            <div key={source}>
              <h4 style={{ fontSize: "0.85rem", marginTop: "12px" }}>{title}</h4>
              <ul style={{ fontSize: "0.85rem", margin: "4px 0 0 18px" }}>
                {rows.map(([kind, n]) => (
                  <li key={kind}>
                    {kind.replace(/_/g, " ")}: <strong>{n}</strong>
                  </li>
                ))}
              </ul>
            </div>
          ) : null;
        })
      )}
    </section>
  );
}

function RecordIntegritySection({
  chainOk,
  chainReason,
  signatures,
  anchor,
}: {
  chainOk: boolean | null;
  chainReason: string;
  signatures: string;
  anchor: AnchorState;
}) {
  return (
    <section aria-labelledby="record-integrity-heading" style={{ marginTop: "20px" }}>
      <h3 id="record-integrity-heading" style={{ fontSize: "1rem" }}>
        Integrity
      </h3>
      <p style={{ fontSize: "0.85rem" }} role="status">
        {chainOk === null
          ? "Checking…"
          : chainOk
            ? "✓ The record is internally consistent — no entry has been altered since it was written."
            : `✕ The record does not verify: ${chainReason}`}
      </p>
      {/* Who signed: the sentence comes from the module, so the UI says exactly what was checked. */}
      {signatures && <p style={{ fontSize: "0.85rem" }}>{signatures}</p>}
      {/* The permitted wording comes from the module, so the UI cannot overstate the anchoring. */}
      <p style={{ fontSize: "0.8rem", color: "var(--text-secondary)" }}>Status: {anchorClaim(anchor)}.</p>
    </section>
  );
}

function RecordExportSection({
  stage,
  recordsLength,
  pending,
  beginExport,
  confirmExport,
  cancelExport,
  exportError,
  chapters,
  leaveOut,
  toggleChapter,
  hasLessons,
}: {
  hasLessons: boolean;
  stage: ExportStage;
  recordsLength: number;
  pending: RecordV2 | null;
  beginExport: () => Promise<void>;
  confirmExport: (format: "page" | "json") => Promise<void>;
  exportError: string;
  chapters: { id: string; hours: string }[];
  leaveOut: ReadonlySet<string>;
  toggleChapter: (id: string) => void;
  cancelExport: () => void;
}) {
  return (
    <section aria-labelledby="record-export-heading" style={{ marginTop: "20px" }}>
      <h3 id="record-export-heading" style={{ fontSize: "1rem" }}>
        Export
      </h3>

      {stage === "idle" ? (
        <>
          <p style={{ fontSize: "0.85rem", color: "var(--text-secondary)" }}>
            Export a copy you own and can hand to anyone. They can check it without contacting us.
          </p>
          <button
            className="btn"
            onClick={() => void beginExport()}
            disabled={recordsLength === 0}
            aria-label="Review and export your practice record"
          >
            Export practice record…
          </button>
        </>
      ) : (
        <div
          style={{
            border: "1px solid var(--border-color)",
            borderRadius: "6px",
            padding: "12px",
            marginTop: "8px",
          }}
        >
          {/* The disclosure is the point of this step. It is read BEFORE the file exists. */}
          <p
            style={{
              fontSize: "0.85rem",
              fontWeight: 600,
              marginBottom: "6px",
            }}
            role="alert"
          >
            Before you share this
          </p>
          <p style={{ fontSize: "0.85rem", marginBottom: "10px" }}>{pending?.disclosure}</p>

          {/* Partial sharing (recordV2.ts): a chapter left out is counted in the file, never shown. */}
          {chapters.length > 1 && (
            <fieldset style={{ fontSize: "0.85rem", marginBottom: "10px", border: "none", padding: 0 }}>
              <legend style={{ fontWeight: 600, marginBottom: "4px" }}>Chapters to share</legend>
              {chapters.map((c) => (
                <label key={c.id} style={{ display: "flex", gap: "6px", alignItems: "center" }}>
                  <input
                    type="checkbox"
                    aria-label={`Share ${c.id}`}
                    checked={!leaveOut.has(c.id)}
                    onChange={() => toggleChapter(c.id)}
                  />
                  <span style={{ overflowWrap: "anywhere" }}>
                    {c.id} ({c.hours} h)
                  </span>
                </label>
              ))}
              <p style={{ color: "var(--text-secondary)", marginTop: "4px" }}>
                A chapter you leave out is not in the file. The file says how many sessions were left out, never which,
                and everything you share still checks out against your whole record.
              </p>
            </fieldset>
          )}

          {/* What leaves with the file, and what stays, in plain words. */}
          <div style={{ fontSize: "0.85rem", marginBottom: "10px" }}>
            <p style={{ fontWeight: 600 }}>This file holds</p>
            <ul style={{ margin: "4px 0 8px", paddingLeft: "18px" }}>
              <li>each session's chapter, and when it started and ended</li>
              <li>
                what happened in it: builds and test runs and whether they passed, questions answered right or wrong
                {hasLessons ? ", lesson steps reached" : ""}
              </li>
              <li>
                when you saved work to the record: your message and the names of the files, with a fingerprint of their
                contents (not the files)
              </li>
              <li>the key of the device that recorded each session, for each device you have studied on</li>
              <li>countersignatures people have made over your record, with their names and their statements</li>
            </ul>
            <p style={{ fontWeight: 600 }}>It does not hold</p>
            <ul style={{ margin: "4px 0 0", paddingLeft: "18px" }}>
              <li>your code, or the text of your answers</li>
              <li>your messages to the mentor, or the safety guard's log of them</li>
              <li>
                {hasLessons
                  ? "your place in each lesson, or your settings"
                  : "your place in each chapter, or your settings"}
              </li>
            </ul>
          </div>

          <details style={{ marginBottom: "10px" }}>
            <summary style={{ cursor: "pointer", fontSize: "0.85rem" }}>See exactly what this file contains</summary>
            <pre
              style={{
                fontSize: "0.72rem",
                maxHeight: "220px",
                overflow: "auto",
                background: "var(--bg-main)",
                padding: "8px",
                borderRadius: "4px",
                marginTop: "6px",
                whiteSpace: "pre-wrap",
              }}
            >
              {pending ? renderReportText(buildReport(pending)) : ""}
            </pre>
          </details>

          <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
            <button
              className="btn btn-primary"
              onClick={() => void confirmExport("page")}
              aria-label="Download the record as a readable page that checks itself"
            >
              Download as a readable page
            </button>
            <button
              className="btn"
              onClick={() => void confirmExport("json")}
              aria-label="Download the record file only"
            >
              Record file only (.json)
            </button>
            <button className="btn" onClick={cancelExport} aria-label="Cancel the export">
              Cancel
            </button>
          </div>
          {exportError && (
            <p role="status" style={{ marginTop: "8px", fontSize: "0.85rem" }}>
              {exportError}
            </p>
          )}
          <p style={{ marginTop: "10px", fontSize: "0.85rem", color: "var(--text-secondary)" }}>
            The readable page shows the record and checks it when opened, and it prints. The receiver can also save the
            record from it and check that with a verifier of their own.
          </p>
          <VerifierOffer />
        </div>
      )}
    </section>
  );
}

function RecordVerifySection({
  verifyMsg,
  verifyOk,
  onVerifyFile,
}: {
  verifyMsg: string;
  verifyOk: boolean | null;
  onVerifyFile: (file: File) => void;
}) {
  return (
    <section aria-labelledby="record-verify-heading" style={{ marginTop: "20px" }}>
      <h3 id="record-verify-heading" style={{ fontSize: "1rem" }}>
        Verify a record
      </h3>
      <p style={{ fontSize: "0.85rem", color: "var(--text-secondary)" }}>
        Check any practice record — yours or one someone handed you. Verification happens on this device; nothing is
        uploaded.
      </p>
      <label htmlFor="verify-file" style={{ fontSize: "0.85rem", display: "block", marginBottom: "4px" }}>
        Choose a practice record file
      </label>
      <input
        id="verify-file"
        type="file"
        accept="application/json,.json"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) onVerifyFile(file);
        }}
        style={{ fontSize: "0.8rem", maxWidth: "100%" }}
      />
      {verifyMsg && (
        <p
          role="status"
          style={{
            fontSize: "0.85rem",
            marginTop: "8px",
            color: verifyOk ? "var(--success-color, #22c55e)" : "var(--error-color)",
          }}
        >
          {verifyOk ? "✓ " : "✕ "}
          {verifyMsg}
        </p>
      )}
    </section>
  );
}

function RecordSyncSection({
  hasLessons,
  recordsLength,
  exportBundle,
  onImportBundle,
  importResult,
}: {
  hasLessons: boolean;
  recordsLength: number;
  exportBundle: () => void;
  onImportBundle: (file: File) => void;
  importResult: ImportSummary | null;
}) {
  return (
    <section aria-labelledby="record-sync-heading" style={{ marginTop: "20px" }}>
      <h3 id="record-sync-heading" style={{ fontSize: "1rem" }}>
        Private backup and your other devices
      </h3>
      <p style={{ fontSize: "0.85rem", color: "var(--text-secondary)" }}>
        Save everything as one file, then restore it on another device or keep it in your own cloud folder. Restoring{" "}
        <strong>merges</strong>; it never overwrites, so two devices combine instead of one erasing the other. We store
        nothing.
      </p>
      <p style={{ fontSize: "0.85rem", marginTop: "6px" }}>
        <strong>Keep this file to yourself.</strong> It holds more than your practice record: your place in every{" "}
        {hasLessons ? "lesson" : "chapter"}, the topics you asked the mentor about, and the safety guard's log of your
        messages to the mentor. To show someone your work, export the practice record above instead.
      </p>
      <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", marginTop: "6px" }}>
        <button
          className="btn"
          onClick={exportBundle}
          disabled={recordsLength === 0}
          aria-label="Save a private backup of your progress"
        >
          Save a private backup…
        </button>
        <label className="btn" style={{ cursor: "pointer", margin: 0 }}>
          Restore from a backup…
          <input
            type="file"
            accept="application/json,.json"
            aria-label="Restore from a private backup file"
            style={{ display: "none" }}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) onImportBundle(file);
              e.target.value = ""; // allow re-importing the same file
            }}
          />
        </label>
      </div>
      {importResult && (
        <p
          role="status"
          style={{
            fontSize: "0.85rem",
            marginTop: "8px",
            color: importResult.ok ? "var(--success-color, #22c55e)" : "var(--error-color)",
          }}
        >
          {importResult.ok
            ? `✓ Imported and verified. Added ${importResult.sessionsAdded} session(s); ` +
              `your record now spans ${importResult.lineagesAfter} device(s).`
            : `✕ Not imported: ${importResult.reason}`}
        </p>
      )}
    </section>
  );
}

function usePracticeLedger() {
  const [records, setRecords] = useState<SessionRecord[]>([]);
  const [chainOk, setChainOk] = useState<boolean | null>(null);
  const [chainReason, setChainReason] = useState<string>("");
  const [signatures, setSignatures] = useState<string>("");
  const [anchor, setAnchor] = useState<AnchorState>("unanchored");

  // All state lands in one update after the async work, rather than a synchronous setState inside
  // the effect (which cascades renders). `cancelled` guards against a late resolve on unmount.
  const refresh = useCallback(async (): Promise<void> => {
    const rows = readLedger();
    const chain = await verifyChain(rows);
    const signed = await verifyDeviceSignatures(rows);
    const status = await anchorStatus(rows);
    setRecords(rows);
    setChainOk(chain.valid);
    setChainReason(chain.valid ? "" : (chain.reason ?? ""));
    setSignatures(rows.length ? describeSignatures(signed, deviceKeysOf(rows)) : "");
    setAnchor(status.state);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (!cancelled) await refresh();
    })();
    return () => {
      cancelled = true;
    };
  }, [refresh]);

  return { records, chainOk, chainReason, signatures, anchor, refresh };
}

/**
 * The standalone verifier page, offered beside the record: whoever receives the record opens this page and
 * checks it with no install and no network (src/verifier; built into public/ by scripts/build_verifier.mjs).
 */
function VerifierOffer() {
  const [note, setNote] = useState<string>("");
  const save = async () => {
    try {
      const res = await fetch("/verify-practice-record.html");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement("a");
      a.href = url;
      a.download = "verify-practice-record.html";
      a.click();
      URL.revokeObjectURL(url);
      setNote("");
    } catch (e) {
      setNote(`The verifier page is not in this build of the app (${String(e)}).`);
    }
  };
  return (
    <div style={{ marginTop: "12px", fontSize: "0.85rem", color: "var(--text-secondary)" }}>
      <p style={{ marginBottom: "6px" }}>
        Send the verifier page with the record. Whoever receives them opens the page, drops the record on it, and sees
        whether it checks out, without installing anything and without the file leaving their computer.
      </p>
      <button className="btn" onClick={() => void save()} aria-label="Download the verifier page">
        Download the verifier page
      </button>
      {note && (
        <p role="status" style={{ marginTop: "6px" }}>
          {note}
        </p>
      )}
    </div>
  );
}

function usePracticeExport() {
  const [stage, setStage] = useState<ExportStage>("idle");
  const [pending, setPending] = useState<RecordV2 | null>(null);
  // Every chapter the record holds, and the ones the learner chose not to share (recordV2.ts: partial sharing).
  const [chapters, setChapters] = useState<{ id: string; hours: string }[]>([]);
  const [leaveOut, setLeaveOut] = useState<ReadonlySet<string>>(new Set());
  const [exportError, setExportError] = useState<string>("");

  const build = async (out: ReadonlySet<string>) => {
    try {
      setPending(await buildRecordV2(readForest(), { leaveOut: out }));
      setExportError("");
    } catch (e) {
      setExportError(`This choice cannot be exported: ${String(e)}`);
    }
  };

  const beginExport = async () => {
    const full = await buildRecordV2(readForest());
    setChapters(full.summary.byChapter.map((c) => ({ id: c.chapterId, hours: (c.seconds / 3600).toFixed(1) })));
    setLeaveOut(new Set());
    setPending(full);
    setStage("review");
  };

  const toggleChapter = (id: string) => {
    const next = new Set(leaveOut);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    // At least one chapter must be shared; a record of nothing is not worth a file.
    if (next.size >= chapters.length) return;
    setLeaveOut(next);
    void build(next);
  };

  // The page is the readable report and its own verifier, with the record inside it (src/verifier/embed.ts);
  // the JSON is the bare record, for a receiver who will check it with their own verifier or a pipeline.
  const confirmExport = async (format: "page" | "json") => {
    if (!pending) return;
    let blob: Blob;
    let name: string;
    if (format === "page") {
      try {
        const res = await fetch("/verify-practice-record.html");
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        blob = new Blob([embedRecord(await res.text(), pending)], { type: "text/html" });
        name = "journeyman-practice-record.html";
      } catch (e) {
        setExportError(
          `The readable page is not in this build of the app (${String(e)}); download the record file instead.`,
        );
        return;
      }
    } else {
      blob = new Blob([JSON.stringify(pending, null, 2)], { type: "application/json" });
      name = "journeyman-practice-record.json";
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
    URL.revokeObjectURL(url);
    setExportError("");
    setStage("idle");
    setPending(null);
  };

  const cancelExport = () => {
    setStage("idle");
    setPending(null);
  };

  return { stage, pending, beginExport, confirmExport, cancelExport, exportError, chapters, leaveOut, toggleChapter };
}

function usePracticeVerify(refresh: () => Promise<void>) {
  const [verifyMsg, setVerifyMsg] = useState<string>("");
  const [verifyOk, setVerifyOk] = useState<boolean | null>(null);
  const [importResult, setImportResult] = useState<ImportSummary | null>(null);

  const onVerifyFile = async (file: File) => {
    try {
      // The same check, in the same words, as the standalone verifier a receiver uses (src/verifier).
      const check = await checkPracticeRecord(await file.text());
      setVerifyOk(check.valid);
      setVerifyMsg(check.verdict);
    } catch (e) {
      setVerifyOk(false);
      setVerifyMsg(`Could not read that file as a practice record (${String(e)}).`);
    }
  };

  // Back up / move to another device: the whole record + resume state as one portable file. Unlike
  // the transcript above (a share-with-a-witness artifact), this is the learner's own continuity, and
  // importing it MERGES rather than overwrites — so two devices converge instead of clobbering.
  const exportBundle = downloadProgressBundle;

  const onImportBundle = async (file: File) => {
    const summary = await importProgressBundle(await file.text());
    setImportResult(summary);
    if (summary.ok) await refresh();
  };

  return { verifyMsg, verifyOk, importResult, onVerifyFile, exportBundle, onImportBundle };
}

export function PracticeRecordPanel({ hasLessons = true }: { hasLessons?: boolean } = {}) {
  const { records, chainOk, chainReason, signatures, anchor, refresh } = usePracticeLedger();
  const { stage, pending, beginExport, confirmExport, cancelExport, exportError, chapters, leaveOut, toggleChapter } =
    usePracticeExport();
  const { verifyMsg, verifyOk, importResult, onVerifyFile, exportBundle, onImportBundle } = usePracticeVerify(refresh);

  const transcript = buildTranscript(records);

  return (
    <div id="record-content-panel" className="book-content">
      <p style={{ color: "var(--text-secondary)", fontSize: "0.9rem" }}>{transcript.statement}</p>

      {/* --------------------------------------------------------------- summary */}
      <RecordSummarySection summary={transcript.summary} byPack={timeByPack(records)} hasLessons={hasLessons} />

      {/* ------------------------------------------------------------- integrity */}
      <RecordIntegritySection chainOk={chainOk} chainReason={chainReason} signatures={signatures} anchor={anchor} />

      {/* ---------------------------------------------------------------- export */}
      <RecordExportSection
        hasLessons={hasLessons}
        stage={stage}
        recordsLength={records.length}
        pending={pending}
        beginExport={beginExport}
        confirmExport={confirmExport}
        exportError={exportError}
        chapters={chapters}
        leaveOut={leaveOut}
        toggleChapter={toggleChapter}
        cancelExport={cancelExport}
      />

      {/* --------------------------------------------------------- countersign */}
      <CountersignSection recordsLength={records.length} />

      {/* ---------------------------------------------------------------- verify */}
      <RecordVerifySection verifyMsg={verifyMsg} verifyOk={verifyOk} onVerifyFile={(file) => void onVerifyFile(file)} />

      {/* --------------------------------------------------- sync / move devices */}
      <RecordSyncSection
        hasLessons={hasLessons}
        recordsLength={records.length}
        exportBundle={() => void exportBundle()}
        onImportBundle={(file) => void onImportBundle(file)}
        importResult={importResult}
      />
    </div>
  );
}
