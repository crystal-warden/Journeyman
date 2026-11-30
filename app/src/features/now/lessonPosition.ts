import type { FlowStep } from "../../flows/guidedFlow";

/**
 * Where the learner is in a lesson, counted the one way the lesson panel and the toolbar's breadcrumb both show it:
 * the main path, plus a detour only while the learner is on it or once they took it, and only steps that wait for
 * something. On a recovery step (the failure's "read the error", a detour) the requirement it returns to is still the
 * one being worked on, so the count stays on it. They once counted differently ("Step 1 of 6" above, "Step 1 of 3" in
 * the panel, 2026-10-30).
 */
export function lessonPosition(steps: readonly FlowStep[], complete: boolean) {
  const current = steps.find((s) => s.current && s.awaiting.length > 0) ?? null;
  const listed = steps.filter((s) => s.main || s.current || s.visited).filter((s) => s.awaiting.length > 0);
  const workingOn = complete ? null : (steps.find((s) => s.current)?.returnsTo ?? null);
  const atStep = (workingOn ? listed.find((s) => s.id === workingOn) : undefined) ?? current;
  const at = atStep ? listed.indexOf(atStep) + 1 : listed.length;
  return { current, listed, workingOn, atStep, at, of: listed.length };
}
