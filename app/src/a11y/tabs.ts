import type React from "react";

/**
 * The keys of a WAI-ARIA tab list (automatic activation): Left/Right move to the previous/next tab and select it,
 * Home and End to the first and last. `ids` are the tab buttons' element ids, in order; `select` receives an index.
 */
export function onTabListKey(
  e: React.KeyboardEvent,
  ids: string[],
  current: number,
  select: (index: number) => void,
): void {
  const n = ids.length;
  const to =
    e.key === "ArrowRight"
      ? (current + 1) % n
      : e.key === "ArrowLeft"
        ? (current - 1 + n) % n
        : e.key === "Home"
          ? 0
          : e.key === "End"
            ? n - 1
            : -1;
  if (to < 0 || n === 0) return;
  e.preventDefault();
  select(to);
  document.getElementById(ids[to])?.focus();
}
