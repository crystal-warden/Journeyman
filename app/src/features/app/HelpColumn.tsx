import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { onTabListKey } from "../../a11y/tabs";
import { EmptyTabPanel } from "../../a11y/EmptyTabPanel";

export type HelpTab = "lesson" | "mentor";

const TABS: { tab: HelpTab; id: string; panel: string; icon: string; label: string }[] = [
  { tab: "lesson", id: "tab-lesson", panel: "help-lesson-panel", icon: "🧭", label: "Lesson" },
  { tab: "mentor", id: "tab-mentor", panel: "help-mentor-panel", icon: "💬", label: "Mentor" },
];

/**
 * The right column: the lesson, and the mentor in a tab beside it, one at a time so the editor keeps the whole middle
 * column. With both, they are a tab list whose tabs each name a panel that is in the window: the one not chosen is an
 * empty hidden panel, since its content mounts only while it shows. With one of them, there are no tabs.
 *
 * `lesson` is the page's lesson with its help under it, or null on a page without one; `stuck` is the help shown alone
 * on such a page; `mentor` is the chat, or null where no model runs (the floor device tier), not even its download offer.
 *
 * With `onToggleFold`, the column folds to a slim rail (helpFold.ts). Its one button is the same element folded and
 * open, so focus on it survives either way, and a fold while focus is inside the column moves focus to it. The content
 * stays mounted while folded, hidden, so the chat and the lesson keep their place. `badge` names what a folded column
 * holds, and the fold and the unfold are announced.
 *
 * `device` is the mentor's status on this device ("Mentor: ready (Qwen3-4B)", "Mentor: downloading 42%", "No mentor on
 * this device"), which moved here from the top bar. It changes while the app runs (mentorStatus.ts), so a polite live
 * region says each change. Open, it is a button in the column's header that opens Settings (`onDevice`);
 * folded, it is part of the rail button's description, so a screen reader still hears it.
 */
/**
 * What the live region says of the mentor's status. The status counts whole percents while the model downloads, and a
 * screen reader would say each one, so the count is said in steps of 25 and the button still shows the exact figure.
 */
function spokenDevice(device: string | undefined): string | undefined {
  return device?.replace(/downloading (\d+)%/, (_, n: string) => `downloading ${Math.floor(Number(n) / 25) * 25}%`);
}

export function HelpColumn({
  tab,
  onTab,
  lesson,
  stuck,
  mentor,
  folded = false,
  onToggleFold,
  badge = null,
  shortcut,
  device,
  onDevice,
}: {
  tab: HelpTab;
  onTab: (tab: HelpTab) => void;
  lesson: ReactNode | null;
  stuck: ReactNode;
  mentor: ReactNode | null;
  folded?: boolean;
  onToggleFold?: () => void;
  badge?: string | null;
  /** The fold's shortcut as the platform prints it, for the button's tooltip. */
  shortcut?: string;
  /** The mentor's status on this device, in a few words. */
  device?: string;
  /** Opens what this computer runs, and why (Settings). */
  onDevice?: () => void;
}) {
  const tabbed = lesson !== null && mentor !== null;
  const showLesson = lesson !== null && (tab === "lesson" || mentor === null);
  const current = showLesson ? 0 : 1;
  const rootRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  // Whether focus is in the column, kept through a focused element the fold hides before the browser moves focus on.
  const focusInside = useRef(false);
  // The fold and the unfold are announced; the state the column starts in is not.
  const [seen, setSeen] = useState(folded);
  const [announcement, setAnnouncement] = useState("");
  if (seen !== folded) {
    setSeen(folded);
    setAnnouncement(folded ? `Help column folded.${badge ? ` ${badge}.` : ""}` : "Help column open.");
  }
  const wasFolded = useRef(folded);
  useLayoutEffect(() => {
    if (folded && !wasFolded.current) {
      const active = document.activeElement;
      if (focusInside.current || (active && active !== toggleRef.current && rootRef.current?.contains(active)))
        toggleRef.current?.focus();
    }
    wasFolded.current = folded;
  }, [folded]);
  return (
    <div
      ref={rootRef}
      className={`help-column${folded ? " folded" : ""}`}
      data-qa="help-column"
      onFocus={() => {
        focusInside.current = true;
      }}
      onBlur={(e) => {
        if (!rootRef.current?.contains(e.relatedTarget as Node | null)) focusInside.current = false;
      }}
    >
      <div className="sr-only" role="status" aria-live="polite" data-qa="help-fold-announcer">
        {announcement}
      </div>
      <div className="sr-only" role="status" aria-live="polite" data-qa="help-device-live">
        {spokenDevice(device)}
      </div>
      {(onToggleFold || device) && (
        <div className="help-column-head">
          {device && !folded && (
            <button
              type="button"
              className="help-device"
              data-qa="help-device"
              title="What this computer runs, and why"
              onClick={onDevice}
            >
              {device}
            </button>
          )}
          {device && folded && (
            <span id="help-fold-device" className="sr-only" data-qa="help-device">
              {device}
            </span>
          )}
          {onToggleFold && (
            <button
              ref={toggleRef}
              type="button"
              className="help-fold-toggle"
              data-qa="help-fold-toggle"
              aria-label="Help column"
              aria-expanded={!folded}
              aria-controls="help-column-body"
              aria-describedby={
                folded
                  ? [badge && "help-fold-badge", device && "help-fold-device"].filter(Boolean).join(" ") || undefined
                  : undefined
              }
              title={`${folded ? "Unfold" : "Fold"} the help column${shortcut ? ` (${shortcut})` : ""}`}
              onClick={onToggleFold}
            >
              <span aria-hidden="true">{folded ? "«" : "»"}</span>
            </button>
          )}
          {folded && badge && (
            <span className="help-fold-badge" data-qa="help-fold-badge" title={badge}>
              <span aria-hidden="true" className="help-fold-dot" />
              <span id="help-fold-badge" className="sr-only">
                {badge}
              </span>
            </span>
          )}
        </div>
      )}
      <div className="help-column-body" id="help-column-body" hidden={folded}>
        {tabbed && (
          <div role="tablist" className="reader-tabs" aria-label="Lesson and mentor">
            {TABS.map((t, i) => (
              <button
                key={t.tab}
                type="button"
                role="tab"
                id={t.id}
                data-qa={t.id}
                aria-selected={i === current}
                aria-controls={t.panel}
                tabIndex={i === current ? 0 : -1}
                className={`reader-tab ${i === current ? "active" : ""}`}
                onClick={() => onTab(t.tab)}
                onKeyDown={(e) =>
                  onTabListKey(
                    e,
                    TABS.map((x) => x.id),
                    i,
                    (k) => onTab(TABS[k].tab),
                  )
                }
              >
                <span aria-hidden="true">{t.icon} </span>
                {t.label}
              </button>
            ))}
          </div>
        )}
        {showLesson ? (
          <>
            <div
              className="help-lesson"
              id="help-lesson-panel"
              {...(tabbed ? { role: "tabpanel", "aria-labelledby": "tab-lesson" } : {})}
            >
              {lesson}
            </div>
            {tabbed && <EmptyTabPanel id="help-mentor-panel" labelledBy="tab-mentor" />}
          </>
        ) : (
          <>
            {lesson === null && stuck}
            {tabbed && <EmptyTabPanel id="help-lesson-panel" labelledBy="tab-lesson" />}
            {mentor !== null && (
              <div
                className="help-mentor"
                id="help-mentor-panel"
                {...(tabbed ? { role: "tabpanel", "aria-labelledby": "tab-mentor" } : {})}
              >
                {mentor}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
