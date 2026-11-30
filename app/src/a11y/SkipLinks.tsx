/**
 * The first stops of the Tab order, shown only when focused (SC 2.4.1): a keyboard learner reaches the editor or
 * the terminal without tabbing through the whole reader first. Each moves focus to where typing happens, or to the
 * reading's title. In a narrow window the columns stack (index.css, "A narrow window"), and focus scrolls the column
 * it lands in into view. The lesson's link first unfolds a folded help column (`onReveal`, features/app/helpFold.ts),
 * then moves focus once the column shows.
 */
const SKIP_TARGETS: { label: string; selector: string; reveal?: boolean }[] = [
  { label: "Skip to the reading", selector: '[data-qa="reading-title"], #tab-ereader' },
  { label: "Skip to the editor", selector: ".cm-content" },
  { label: "Skip to the terminal", selector: "input.terminal-input" },
  { label: "Skip to the lesson", selector: "#help-lesson-panel, .help-column", reveal: true },
];

export function SkipLinks({ onReveal }: { onReveal?: () => void } = {}) {
  return (
    <nav className="skip-links" aria-label="Skip links">
      {SKIP_TARGETS.map((t) => (
        <a
          key={t.label}
          href="#"
          className="skip-link"
          onClick={(e) => {
            e.preventDefault();
            const go = () => {
              const el = document.querySelector<HTMLElement>(t.selector);
              if (!el) return;
              if (!el.matches("input, textarea, [contenteditable], a, button") && !el.hasAttribute("tabindex"))
                el.tabIndex = -1;
              el.focus();
              // A heading or a column, not a field: bring its top into view, which in a narrow window's stacked columns
              // is the start of that column rather than its bottom edge.
              if (!el.matches("input, textarea, [contenteditable]")) el.scrollIntoView?.({ block: "start" });
            };
            // A target in a folded column: unfold it, and focus after the render that shows it (a timeout, not a frame,
            // which does not fire in a hidden window).
            if (t.reveal && onReveal && document.querySelector(".help-column.folded")) {
              onReveal();
              setTimeout(go, 0);
            } else go();
          }}
        >
          {t.label}
        </a>
      ))}
    </nav>
  );
}
