import type React from "react";

/**
 * An add-on to the reading: something the app or the pack adds beside the text, never part of it. Its own box, a small symbol and a label, and none of the reading's heading styles; the stylesheet
 * gives a pack's `aside.pack-note` the same look. An `aside`, so a screen reader announces it as complementary
 * and by its label.
 */
export function AddOn({
  label,
  symbol = "✦",
  children,
  qa,
}: {
  label: string;
  symbol?: string;
  children: React.ReactNode;
  qa?: string;
}) {
  return (
    <aside className="addon" aria-label={label} data-qa={qa}>
      <p className="addon-label">
        <span className="addon-mark" aria-hidden="true">
          {symbol}
        </span>
        {label}
      </p>
      <div className="addon-body">{children}</div>
    </aside>
  );
}
