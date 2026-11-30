// Cutting and cleaning text that crosses into Rust as JSON.

/** The first n UTF-16 units of s, never ending on half of a surrogate pair: an emoji cut in two leaves a lone
 *  surrogate, which JSON.stringify writes as \udXXX and the Rust side refuses ("unexpected end of hex escape"),
 *  so the whole message is lost (the QA bridge lost every state on one lesson whose page put an emoji across a cut). */
export function clip(s: string, n: number): string {
  if (s.length <= n) return s;
  const code = s.charCodeAt(n - 1);
  return s.slice(0, code >= 0xd800 && code <= 0xdbff ? n - 1 : n);
}

/** s with any lone surrogate replaced by U+FFFD, so it always serializes to JSON the Rust side can read. */
export function wellFormed(s: string): string {
  return s.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "\uFFFD");
}
