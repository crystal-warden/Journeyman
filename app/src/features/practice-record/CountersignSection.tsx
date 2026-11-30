import { useEffect, useState } from "react";
import { readForest } from "../../ledger/chain";
import { readCountersignatures, verifyCountersignature, type Countersignature } from "../../ledger/countersign";
import {
  buildSigningRequest,
  checkSigningRequest,
  importCountersignature,
  signRequest,
  type SigningRequest,
} from "../../ledger/witness";
import { keyFingerprint, witnessKey } from "../../ledger/witnessKey";
import { buildReport } from "../../verifier/report";

/**
 * Countersigning, both sides of it (ledger/witness.ts): a learner asks someone to vouch for their record and
 * keeps what comes back; a witness checks a request and signs it in their own words, which also issues an Open
 * Badges 3.0 credential. Every file moves by hand between the two people; nothing is sent anywhere.
 */

const small = { fontSize: "0.85rem" } as const;
const muted = { fontSize: "0.85rem", color: "var(--text-secondary)" } as const;

function download(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

function Status({ ok, text }: { ok: boolean; text: string }) {
  return (
    <p
      role="status"
      style={{ ...small, marginTop: "8px", color: ok ? "var(--success-color, #22c55e)" : "var(--error-color)" }}
    >
      {ok ? "✓ " : "✕ "}
      {text}
    </p>
  );
}

/** The learner's side: ask for a countersignature, then keep the one that comes back. */
function AskForCountersignature({ recordsLength }: { recordsLength: number }) {
  const [badgeFor, setBadgeFor] = useState("");
  const [result, setResult] = useState<{ ok: boolean; text: string; badge?: string } | null>(null);
  const [kept, setKept] = useState<{ cs: Countersignature; ok: boolean }[]>([]);
  // Bumped when a countersignature is kept, so the list re-reads and re-verifies what is stored.
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const forest = readForest();
    void Promise.all(
      readCountersignatures().map(async (cs) => ({
        cs,
        ok: (await verifyCountersignature(cs, forest[cs.lineageId] ?? [])).valid,
      })),
    ).then((list) => {
      if (!cancelled) setKept(list);
    });
    return () => {
      cancelled = true;
    };
  }, [version]);

  const ask = async () => {
    const req = await buildSigningRequest(undefined, undefined, badgeFor);
    download("journeyman-signing-request.json", JSON.stringify(req, null, 2), "application/json");
  };
  const take = async (file: File) => {
    const r = await importCountersignature(await file.text());
    setResult({ ok: r.ok, text: r.message, badge: r.openBadge });
    setVersion((v) => v + 1);
  };

  return (
    <div style={{ marginTop: "8px" }}>
      <h4 style={{ fontSize: "0.92rem", margin: "12px 0 4px" }}>Ask someone to vouch for your record</h4>
      <p style={muted}>
        An instructor, a mentor or a study-group lead can countersign your record: they read it, and sign a statement
        about it in their own words. The request you send them holds your practice record, the same file you would share
        anyway.
      </p>
      <label htmlFor="badge-for" style={{ ...small, display: "block", margin: "6px 0 4px" }}>
        Who the Open Badge names (optional: an email address or a DID; left empty, the badge names no one)
      </label>
      <input
        id="badge-for"
        value={badgeFor}
        onChange={(e) => setBadgeFor(e.target.value)}
        placeholder="mailto:you@example.com"
        style={{ ...small, width: "100%", maxWidth: "360px", padding: "4px 6px" }}
      />
      <div style={{ marginTop: "8px" }}>
        <button className="btn" onClick={() => void ask()} disabled={recordsLength === 0}>
          Download a signing request
        </button>
      </div>
      <label htmlFor="countersign-import" style={{ ...small, display: "block", margin: "12px 0 4px" }}>
        Keep a countersignature someone sent you
      </label>
      <input
        id="countersign-import"
        type="file"
        accept="application/json,.json"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void take(file);
        }}
        style={{ fontSize: "0.8rem", maxWidth: "100%" }}
      />
      {result && <Status ok={result.ok} text={result.text} />}
      {result?.ok && result.badge && (
        <button
          className="btn"
          style={{ marginTop: "6px" }}
          onClick={() => download("journeyman-open-badge.jwt", result.badge!, "application/jwt")}
        >
          Save the Open Badge
        </button>
      )}
      {kept.length > 0 && (
        <ul style={{ ...small, marginTop: "10px", paddingLeft: "18px" }}>
          {kept.map(({ cs, ok }) => (
            <li key={cs.signature}>
              {ok ? "✓" : "✕"} {cs.signer}, {cs.signedAt.slice(0, 10)}, over {cs.count} session(s): "{cs.statement}"
              {!ok && " (no longer matches your record)"}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The witness's side: check a request, read it, sign it in their own words. */
function CountersignForSomeone() {
  const [check, setCheck] = useState<{ ok: boolean; text: string; request?: SigningRequest } | null>(null);
  const [name, setName] = useState("");
  const [statement, setStatement] = useState("");
  const [badge, setBadge] = useState(true);
  const [key, setKey] = useState<{ fingerprint: string; persistent: boolean } | null>(null);
  const [signed, setSigned] = useState<string>("");

  // The key is asked for only once someone opens a signing request to countersign, since the first ask makes it. The
  // backend holds it in a file (ledger/witnessKey.ts), so no step of this asks macOS for the keychain password.
  const requested = check?.request;
  useEffect(() => {
    if (!requested || key) return;
    void witnessKey()
      .then(async (k) => setKey({ fingerprint: await keyFingerprint(k.signer.publicKeyJwk), persistent: k.persistent }))
      .catch(() => undefined); // signing reports the same failure, in words, when it is tried
  }, [requested, key]);

  const open = async (file: File) => {
    setSigned("");
    const r = await checkSigningRequest(await file.text());
    setCheck(
      r.ok
        ? { ok: true, text: "The record in this request verifies.", request: r.request }
        : { ok: false, text: r.reason ?? "" },
    );
  };
  const sign = async () => {
    if (!check?.request) return;
    try {
      const file = await signRequest(check.request, { name, statement, badge });
      download("journeyman-countersignature.json", JSON.stringify(file, null, 2), "application/json");
      setSigned("Signed. Send the countersignature file back to the learner; they keep it with their record.");
    } catch (e) {
      setSigned(`Not signed: ${String(e)}`);
    }
  };
  const report = check?.request ? buildReport(check.request.record) : null;

  return (
    <div style={{ marginTop: "8px" }}>
      <h4 style={{ fontSize: "0.92rem", margin: "16px 0 4px" }}>Countersign someone's record</h4>
      <p style={muted}>
        Open a signing request a learner sent you. Sign only what you can vouch for, in your own words: Journeyman adds
        no grade or level, and a reader decides what your word is worth.
        {key && ` Your witness key is ${key.fingerprint}; it is in every countersignature you make.`}
        {key && !key.persistent && " This key could not be stored and lasts only until the app closes."}
        {key?.persistent &&
          " It is kept on this device only and never in a backup. Delete My Data removes it, and your next countersignature then comes from a new key."}
      </p>
      <input
        aria-label="Choose a signing request"
        type="file"
        accept="application/json,.json"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void open(file);
        }}
        style={{ fontSize: "0.8rem", maxWidth: "100%" }}
      />
      {check && <Status ok={check.ok} text={check.text} />}
      {report && (
        <div
          style={{
            ...small,
            border: "1px solid var(--border-color)",
            borderRadius: "6px",
            padding: "10px",
            marginTop: "8px",
          }}
        >
          <p>
            {report.sessions} session(s), {report.hours} h of recorded practice.
          </p>
          {report.work.map((g) => (
            <p key={g.title} style={{ marginTop: "4px" }}>
              {g.title.split(":")[0]}: {g.items.map((it) => `${it.count} ${it.label}`).join(", ")}
            </p>
          ))}
          <p style={{ marginTop: "4px" }}>Chapters: {report.chapters.map((c) => c.id).join(", ")}</p>
          <label htmlFor="witness-name" style={{ display: "block", marginTop: "10px" }}>
            Your name, as the reader should see it
          </label>
          <input
            id="witness-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            style={{ ...small, width: "100%", padding: "4px 6px" }}
          />
          <label htmlFor="witness-statement" style={{ display: "block", marginTop: "8px" }}>
            What you vouch for, in your own words
          </label>
          <textarea
            id="witness-statement"
            aria-label="What you vouch for, in your own words"
            value={statement}
            onChange={(e) => setStatement(e.target.value)}
            rows={3}
            style={{ ...small, width: "100%", padding: "4px 6px" }}
          />
          <label style={{ display: "flex", gap: "6px", alignItems: "center", marginTop: "6px" }}>
            <input
              type="checkbox"
              aria-label="Also issue it as an Open Badge"
              checked={badge}
              onChange={(e) => setBadge(e.target.checked)}
            />
            Also issue it as an Open Badge (for a credential wallet or a learning platform)
          </label>
          <button
            className="btn btn-primary"
            style={{ marginTop: "8px" }}
            disabled={!name.trim() || !statement.trim()}
            onClick={() => void sign()}
          >
            Sign and download
          </button>
          {signed && (
            <p role="status" style={{ marginTop: "6px" }}>
              {signed}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

export function CountersignSection({ recordsLength }: { recordsLength: number }) {
  return (
    <section aria-labelledby="record-countersign-heading" style={{ marginTop: "20px" }}>
      <h3 id="record-countersign-heading" style={{ fontSize: "1rem" }}>
        Countersignatures
      </h3>
      <AskForCountersignature recordsLength={recordsLength} />
      <CountersignForSomeone />
    </section>
  );
}
