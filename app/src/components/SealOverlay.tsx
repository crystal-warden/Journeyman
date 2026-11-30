export interface SealOverlayProps {
  enabled?: boolean;
  /** Kept for API compatibility; only "off" (hide) is meaningful now. */
  intensity?: "off" | "subtle" | "full";
}

/**
 * The product signature — a small, static text footer pinned to the bottom-right corner: "Journeyman
 * by Crystal Warden Labs". It is a non-interactive watermark (pointer-events: none), sized and faded
 * to stay out of the way — deliberately in the corner, never over the terminal workspace. Replaces
 * the earlier decorative seal (a framed border + a gem-like bloom over the terminal), which was
 * visually intrusive.
 */
export function SealOverlay({ enabled = true, intensity = "subtle" }: SealOverlayProps) {
  if (!enabled || intensity === "off") {
    return null;
  }

  // The ink follows the theme through --seal-ink. A brand signature, so not graded as text (WCAG 1.4.3 exempts logotypes).
  const ink = "var(--seal-ink)";

  return (
    <div
      className="seal-overlay-root"
      aria-hidden="true"
      style={{
        position: "fixed",
        bottom: 4,
        right: 10,
        pointerEvents: "none",
        zIndex: 50,
        fontSize: "0.66rem",
        letterSpacing: "0.03em",
        color: ink,
        opacity: 0.45,
        fontFamily: "system-ui, -apple-system, sans-serif",
        userSelect: "none",
        whiteSpace: "nowrap",
      }}
    >
      Journeyman <span style={{ opacity: 0.75 }}>by Crystal Warden Labs</span>
    </div>
  );
}
