import { useEffect, useRef } from "react";

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Open dialogs, innermost last. Only the innermost handles keys, so Escape in a dialog opened over another closes just the top one. */
const open: object[] = [];

/**
 * Focus handling for a modal dialog that is mounted only while open (the command palette's pattern):
 * on open, focus moves to `initial` (a selector inside the dialog) or the first control; Tab and
 * Shift-Tab cycle inside it; Escape closes it; on close, focus returns to whatever had it before.
 * A dialog that strands focus behind itself, or loses it on close, leaves a keyboard or screen-reader
 * user not knowing where they are.
 */
export function useDialogFocus(onClose: () => void, initial?: string) {
  const ref = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  useEffect(() => {
    const returnTo = document.activeElement as HTMLElement | null;
    const root = ref.current;
    const token = {};
    open.push(token);
    const first = (initial && root?.querySelector<HTMLElement>(initial)) || root?.querySelector<HTMLElement>(FOCUSABLE);
    first?.focus();

    const onKey = (e: KeyboardEvent) => {
      if (!ref.current || open[open.length - 1] !== token) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (e.key !== "Tab") return;
      const items = [...ref.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
      if (items.length === 0) return;
      const at = items.indexOf(document.activeElement as HTMLElement);
      if (e.shiftKey && at <= 0) {
        e.preventDefault();
        items[items.length - 1].focus();
      } else if (!e.shiftKey && at === items.length - 1) {
        e.preventDefault();
        items[0].focus();
      }
    };
    // Capture, so the dialog's Escape is handled before the Library's or the palette's window listeners.
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      open.splice(open.indexOf(token), 1);
      returnTo?.focus?.();
    };
  }, [initial]);

  return ref;
}
