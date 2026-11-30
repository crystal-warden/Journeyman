/**
 * The panel of a tab that is not selected, when its content mounts only while it is (the Practice Record, the mentor,
 * Flow Lab). Every tab's `aria-controls` then names a panel that is in the window, labelled by its tab, and hidden.
 * Bare on purpose: the real panel's class sets `display`, which would override `hidden`.
 */
export function EmptyTabPanel({ id, labelledBy }: { id: string; labelledBy: string }) {
  return <div id={id} role="tabpanel" aria-labelledby={labelledBy} hidden />;
}
