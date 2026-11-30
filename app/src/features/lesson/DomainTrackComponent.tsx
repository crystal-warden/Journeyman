import { useState } from "react";
import type { ContentBankEntry } from "../../types";
import { WorkedExamplesComponent } from "./WorkedExamplesComponent";

// The specialized tracks, as data. Each carries the substrings that identify its examples' domain
// tags (the tags use spaces — "Network Engineering: …" — while the ids use underscores, so the match
// is on the shared word, not the id). Domain content is concentrated in ~11 of 111 chapters and split
// by domain, so a track is only meaningful where THIS chapter actually has examples for it.
const DOMAIN_TRACKS: { id: string; label: string; match: string[] }[] = [
  { id: "network_engineering", label: "🌐 Network Engineering Track", match: ["network"] },
  { id: "security_audit", label: "🛡️ Security Auditor Track", match: ["security"] },
  { id: "niche_rust", label: "⚡ Advanced Niche Patterns Track", match: ["niche", "advanced"] },
];

function matchesTrack(ex: NonNullable<ContentBankEntry["worked_examples"]>[number], match: string[]): boolean {
  return (ex.domain_tags ?? []).some((t) => {
    const tag = t.toLowerCase();
    return match.some((m) => tag.includes(m));
  });
}

export function DomainTrackComponent({ examples }: { examples: NonNullable<ContentBankEntry["worked_examples"]> }) {
  const [selectedDomain, setSelectedDomain] = useState<string | null>(null);

  // Only the tracks THIS chapter carries content for. Showing a button with an empty state behind it
  // (as the UI did before) reads as "the feature is broken" on the ~100 chapters that have no domain
  // examples — the buttons appeared everywhere while the content lived in a handful of chapters.
  const activeTracks = DOMAIN_TRACKS.map((track) => ({
    ...track,
    items: examples.filter((ex) => matchesTrack(ex, track.match)),
  })).filter((track) => track.items.length > 0);

  // Nothing specialized for this chapter — render nothing rather than an empty shell.
  if (activeTracks.length === 0) return null;

  const selected = activeTracks.find((t) => t.id === selectedDomain) ?? null;
  const domainItems = selected?.items ?? [];

  return (
    <div
      style={{
        marginTop: "20px",
        padding: "14px",
        background: "var(--bg-active)",
        borderRadius: "8px",
        border: "1px solid var(--border-color)",
      }}
    >
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          marginBottom: "10px",
        }}
      >
        <span
          style={{
            fontSize: "0.88rem",
            fontWeight: 700,
            color: "var(--accent-color)",
          }}
        >
          🎯 Specialized Domain Learning Tracks
        </span>
        <span
          style={{
            fontSize: "0.72rem",
            color: "var(--text-secondary)",
          }}
        >
          3-Factor Lens: Implementation • Received • Emitted
        </span>
      </div>

      <div
        style={{
          display: "flex",
          gap: "8px",
          marginBottom: "12px",
          flexWrap: "wrap",
        }}
      >
        {activeTracks.map((track) => (
          <button
            key={track.id}
            className={`btn ${selectedDomain === track.id ? "btn-primary" : ""}`}
            onClick={() => setSelectedDomain(selectedDomain === track.id ? null : track.id)}
            style={{ fontSize: "0.78rem", padding: "4px 10px" }}
          >
            {track.label} ({track.items.length})
          </button>
        ))}
      </div>

      {selected && domainItems.length > 0 && (
        <div style={{ marginTop: "10px" }}>
          <WorkedExamplesComponent examples={domainItems} />
        </div>
      )}
    </div>
  );
}
