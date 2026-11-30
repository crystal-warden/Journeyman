import { useId } from "react";

/**
 * A feature this device cannot run, and why. Focusable so a keyboard user can reach the explanation; the
 * explanation is the chip's description (aria-describedby), so a screen reader reads it with the label, and it shows
 * as a tooltip on hover and focus.
 */
export function LockChip({
  label,
  why,
  show,
  setShow,
  size = "0.72rem",
}: {
  label: string;
  why: string;
  show: boolean;
  setShow: (v: boolean) => void;
  size?: string;
}) {
  const id = useId();
  return (
    <div
      className="tooltip-trigger"
      role="note"
      tabIndex={0}
      aria-label={`${label}: not available on this device`}
      aria-describedby={id}
      onFocus={() => setShow(true)}
      onBlur={() => setShow(false)}
      onMouseEnter={() => setShow(true)}
      onMouseLeave={() => setShow(false)}
    >
      <span className="locked-feature-indicator" style={{ cursor: "help", fontSize: size }}>
        <span aria-hidden="true">🔒 </span>
        {label}
      </span>
      <div
        id={id}
        role="tooltip"
        className={`tooltip-box ${show ? "visible" : ""}`}
        style={{ visibility: show ? "visible" : "hidden", opacity: show ? 1 : 0 }}
      >
        {why}
      </div>
    </div>
  );
}
