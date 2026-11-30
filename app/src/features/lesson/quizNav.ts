/** Where the quiz's next button goes: the next question, or from the last one to the first question still open, so a
 * learner who skipped one is taken to it ("Back to question 1" while question 3 was the open one). */
export function nextQuestion(
  currentIdx: number,
  count: number,
  answered: ReadonlySet<number>,
): { idx: number; label: string } {
  if (currentIdx < count - 1) return { idx: currentIdx + 1, label: "Next Question ➔" };
  const open = Array.from({ length: count }, (_, i) => i).find((i) => i !== currentIdx && !answered.has(i));
  if (open !== undefined) return { idx: open, label: `Go to question ${open + 1} ➔` };
  return { idx: 0, label: "Back to question 1 ➔" };
}
