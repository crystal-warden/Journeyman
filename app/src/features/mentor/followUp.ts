/**
 * A follow-up ("why though?", "can you show an example?") says almost nothing on its own, so searching the course for its
 * words finds the wrong passage, or nothing, and the search score calls it off topic. Before the search, the mentor's
 * own model rewrites it into one standalone question that names what it continues ("Why do lists start counting at
 * 0?"). The rewrite is used only to search: the model still answers the learner's own words, with the conversation,
 * and the rewrite is never shown. (A dedicated query-rewrite adapter did this in about a second in a trial. This does the same with the model
 * already loaded.)
 */
export interface Turn {
  role: "user" | "assistant";
  content: string;
}

export const FOLLOW_UP_REWRITE_PROMPT =
  "You rewrite a learner's last message in a Python course as one standalone question for searching the course. Use " +
  "the conversation to name what the message refers to, keep the learner's meaning, do not answer it, and reply with " +
  "only the question.";

/** The messages for the rewrite request: the instruction, the last exchanges, and the follow-up itself. */
export function rewriteMessages(question: string, history: Turn[]): { role: string; content: string }[] {
  const conversation = history
    .slice(-4)
    .map((t) => `${t.role === "user" ? "Learner" : "Mentor"}: ${t.content}`)
    .join("\n");
  return [
    { role: "system", content: FOLLOW_UP_REWRITE_PROMPT },
    { role: "user", content: `${conversation}\nLearner: ${question}\n\nThe standalone question:` },
  ];
}

/** One clean line from the model's reply, or the learner's own question when the reply is unusable. */
export function cleanRewrite(reply: string, question: string): string {
  const line = reply
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l.length > 0);
  const text = (line ?? "")
    .replace(/^(standalone question|question|rewritten)\s*[:-]\s*/i, "")
    .replace(/^["'“”]+|["'“”]+$/g, "")
    .trim();
  // A rewrite that is empty, runs on, or has turned into an answer is no better a search than the learner's words.
  if (text.length < 4 || text.length > 200) return question;
  return text;
}

/**
 * The question to search the course with: the learner's own when there is no conversation yet, otherwise the
 * model's standalone rewrite. `ask` sends messages to the mentor's model and returns its text; any failure falls back
 * to the learner's own question, so a rewrite can only ever improve the search.
 */
export async function searchQuestion(
  question: string,
  history: Turn[],
  ask: (messages: { role: string; content: string }[]) => Promise<string>,
): Promise<string> {
  if (history.length === 0) return question;
  try {
    return cleanRewrite(await ask(rewriteMessages(question, history)), question);
  } catch {
    return question;
  }
}
