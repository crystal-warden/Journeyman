/**
 * The practice record carried inside the verifier page: one file the learner sends,
 * which a receiver opens to read the report and see the verdict, and from which the record itself can be saved.
 *
 * The page holds an empty `<script id="embedded-record" type="application/json">` (scripts/build_verifier.mjs);
 * exporting fills it. A JSON script is data, never run, and every `<` in the record is written as `<`, so
 * no text in a record (a chapter id, a detail) can close the element and become markup.
 */
export const EMBED_SLOT = '<script id="embedded-record" type="application/json"></script>';

/** The verifier page with `record` inside it. Throws if the page has no slot (an old or foreign page). */
export function embedRecord(page: string, record: unknown): string {
  if (!page.includes(EMBED_SLOT)) throw new Error("this verifier page has no place for a record");
  const json = JSON.stringify(record).replace(/</g, "\\u003c");
  return page.replace(EMBED_SLOT, () => EMBED_SLOT.replace("></script>", `>${json}</script>`));
}

/**
 * The record inside a report page's text, as JSON text, or null when there is none. Lets every verifier take the
 * report page itself as well as the record file.
 */
export function extractEmbeddedRecord(text: string): string | null {
  const m = /<script id="embedded-record" type="application\/json">([\s\S]*?)<\/script>/.exec(text);
  return m && m[1].trim() ? m[1] : null;
}
