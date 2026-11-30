// A lesson's goals: in its first step (the brief), a `**By the end.**` paragraph followed by a bullet list, one goal
// per item. The shell lifts the list out of the step and shows it on the lesson card's first step and, ticked, on the
// completion card (src/features/help/hints.ts `extractGoals`). This checks a lesson writes it so: in the start step
// only, once, and followed by a list, so it is never left in the step as stray text.

const LABEL = "**By the end.**";

/** Problems with a lesson's goals; empty when it has none or writes them well. */
export function goalProblems(text, start) {
  const problems = [];
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let step = null;
  let seen = 0;
  lines.forEach((line, i) => {
    const heading = /^## (\S+)\s*$/.exec(line);
    if (heading) step = heading[1];
    if (!line.includes(LABEL)) return;
    seen += 1;
    if (line.trim() !== LABEL)
      problems.push(`"${LABEL}" must be a paragraph of its own, followed by the list of goals`);
    if (step !== start)
      problems.push(`[${step}] has "${LABEL}": a lesson's goals belong in its first step, [${start}]`);
    const items = [];
    for (let j = i + 1; j < lines.length && /^[ \t]*[-*] \S/.test(lines[j]); j++) items.push(lines[j]);
    if (items.length === 0) problems.push(`"${LABEL}" must be followed directly by a bullet list, one goal per item`);
  });
  if (seen > 1) problems.push(`"${LABEL}" appears ${seen} times; a lesson has one list of goals`);
  return problems;
}
