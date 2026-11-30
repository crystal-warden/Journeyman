import type { ErrorTranslation as Translation } from "../content/errorTranslation";

/**
 * The compiler-error translator's surface: when a failed toolchain command's stderr contains an
 * error the PACK explains, this card turns the raw diagnostic into plain language — what happened,
 * how to fix it, a jump to the chapter that teaches it, and a one-click hand-off to the mentor. It
 * renders pack DATA (validated by parseErrorMap); the shell owns only the card + the two actions.
 */
export function ErrorTranslation({
  translations,
  resolveChapterTitle,
  onReadChapter,
  onAskMentor,
  onDismiss,
}: {
  translations: Translation[];
  resolveChapterTitle: (chapterId: string) => string | undefined;
  onReadChapter: (chapterId: string) => void;
  onAskMentor: (t: Translation) => void;
  onDismiss: () => void;
}) {
  if (translations.length === 0) return null;
  return (
    <div className="errxlate" role="note" aria-label="What this error means">
      <div className="errxlate-head">
        <span className="errxlate-lede">💡 What this error means</span>
        <button className="btn errxlate-dismiss" onClick={onDismiss} aria-label="Dismiss error explanation">
          ✕
        </button>
      </div>
      {translations.map((t) => {
        const chapterTitle = t.chapterId ? resolveChapterTitle(t.chapterId) : undefined;
        return (
          <div key={t.code} className="errxlate-item">
            <div className="errxlate-title">
              <code className="errxlate-code">{t.code}</code>
              <span>{t.title}</span>
            </div>
            <p className="errxlate-plain">{t.plain}</p>
            <p className="errxlate-fix">
              <strong>Fix:</strong> {t.fix}
            </p>
            <div className="errxlate-actions">
              {t.chapterId && chapterTitle && (
                <button className="btn" onClick={() => onReadChapter(t.chapterId!)}>
                  📖 Read: {chapterTitle}
                </button>
              )}
              <button className="btn" onClick={() => onAskMentor(t)}>
                💬 Ask the mentor
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
