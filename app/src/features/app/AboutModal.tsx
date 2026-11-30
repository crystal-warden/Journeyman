import { useEffect, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { useDialogFocus } from "./useDialogFocus";
import { LegalMarkdown } from "./legalMarkdown";
import { DOCS, PUBLISHER, type Doc } from "./legalDocs";

function DocSection({ doc }: { doc: Doc }) {
  const [open, setOpen] = useState(false);
  const [content, setContent] = useState<{ text: string; markdown: boolean } | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!open || content || failed) return;
    let live = true;
    doc.body().then(
      (c) => live && setContent(c),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [open, content, failed, doc]);
  const headingId = `about-${doc.id}`;
  const bodyId = `about-${doc.id}-text`;
  return (
    <section className="settings-section" aria-labelledby={headingId}>
      <h3 id={headingId}>{doc.title}</h3>
      <p>{doc.summary}</p>
      <button
        type="button"
        className="btn"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => setOpen((o) => !o)}
      >
        {open ? `Hide the ${doc.title.toLowerCase()}` : `Read the ${doc.title.toLowerCase()}`}
      </button>
      {open && (
        <div
          id={bodyId}
          className="about-doc"
          role="region"
          aria-label={`Text of the ${doc.title.toLowerCase()}`}
          tabIndex={0}
        >
          {failed && (
            <p role="alert">
              This text could not be loaded. The third-party notices are also the file THIRD_PARTY_NOTICES.txt in the
              folder that holds the app's resources.
            </p>
          )}
          {!content && !failed && <p role="status">Loading…</p>}
          {content &&
            (content.markdown ? (
              <LegalMarkdown source={content.text} />
            ) : (
              <pre className="about-pre">{content.text}</pre>
            ))}
        </div>
      )}
    </section>
  );
}

/**
 * Help > About and Legal Notices. The version, who makes Journeyman, and the four texts a learner is owed: the
 * licence, the third-party notices, the privacy notice and the AI notice. All four are inside the app, so they read
 * with no network. The privacy and AI notices are copies of the ones on the website.
 */
export function AboutModal({ onClose }: { onClose: () => void }) {
  const ref = useDialogFocus(onClose);
  const [version, setVersion] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    getVersion().then(
      (v) => live && setVersion(v),
      () => live && setVersion(null),
    );
    return () => {
      live = false;
    };
  }, []);
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="about-title">
      <div className="modal-content settings-content about-content" ref={ref}>
        <div className="modal-header">
          <h2 id="about-title" className="settings-title">
            About Journeyman
          </h2>
          <button type="button" className="btn btn-icon-only" onClick={onClose} aria-label="Close About Journeyman">
            ✕
          </button>
        </div>
        <div className="modal-body settings-body">
          <section className="settings-section" aria-labelledby="about-version">
            <h3 id="about-version">Version</h3>
            <p>Journeyman {version === undefined ? "" : version ? `version ${version}` : "(version unknown)"}</p>
            <p>Made by {PUBLISHER}. Journeyman is released under the Apache License 2.0.</p>
          </section>
          {DOCS.map((d) => (
            <DocSection key={d.id} doc={d} />
          ))}
        </div>
      </div>
    </div>
  );
}
