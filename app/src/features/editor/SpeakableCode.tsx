import { speakableCode, type CodeLanguage } from "../../a11y/speakableCode";

/**
 * A read-only code block that a screen reader can actually read.
 *
 * The visual `<pre>` is unchanged and stays exactly as sighted learners see it; it is marked
 * `aria-hidden` and a narration is supplied alongside (see `a11y/speakableCode.ts` for what the
 * narration does and why). Nothing is removed from anyone — this is an alternative representation,
 * the standard WCAG shape for content that one modality renders badly.
 *
 * WHY `aria-hidden` ON THE VISUAL BLOCK. Without it a screen reader would read the code twice: once
 * as punctuation, once as narration. The raw characters are still reachable — a "copy" affordance
 * exists on these blocks, and the editable editor exposes source directly, which is correct there
 * because someone editing needs characters rather than a description of them.
 *
 * WHY THE NARRATION IS NOT VISUALLY HIDDEN BY `display: none`. Screen readers skip
 * `display:none`/`visibility:hidden` content entirely. The clip-rect pattern below is the one that
 * keeps text in the accessibility tree while removing it from the visual layout — getting this wrong
 * produces a component that looks correct and announces nothing, which is the failure mode this
 * whole file exists to avoid.
 */

export interface SpeakableCodeProps {
  code: string;
  /**
   * The active pack's language (`useCodeLanguage()`, from its toolchain). Required: the old default
   * of "Rust" announced every Python block as Rust and read it with Rust's operator rules.
   */
  language: CodeLanguage;
  /** Applied to the visual `<pre>`, so callers keep the styling they already had. */
  style?: React.CSSProperties;
  className?: string;
}

/** The clip-rect visually-hidden pattern: present to assistive tech, absent from the layout. */
const SR_ONLY: React.CSSProperties = {
  position: "absolute",
  width: 1,
  height: 1,
  padding: 0,
  margin: -1,
  overflow: "hidden",
  clip: "rect(0, 0, 0, 0)",
  whiteSpace: "nowrap",
  borderWidth: 0,
};

export function SpeakableCode({ code, language, style, className }: SpeakableCodeProps) {
  return (
    <>
      {/* The narration. `role="region"` with a name lets a screen-reader user jump to it, rather
          than only encountering it in reading order. */}
      <div role="region" aria-label={`${language ? `${language} code` : "Code"}, described`} style={SR_ONLY}>
        {speakableCode(code, language)}
      </div>
      <pre aria-hidden="true" style={style} className={className}>
        <code>{code}</code>
      </pre>
    </>
  );
}
