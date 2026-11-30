import React from "react";
import { clearKeyboardPageChange, keyboardPageChangeAt } from "./keyboardPageChange";
import { onTabListKey } from "../../a11y/tabs";
import { LocalBrowser } from "../browser/LocalBrowser";
import DOMPurify from "dompurify";
import type { Chapter, ReaderTab, LedgerWorkKind, ContentBankEntry } from "../../types";
import { ChapterPracticeBank } from "../lesson/ChapterPracticeBank";
import { Visualizer } from "../../components/Visualizer";
import { readiness } from "../../readiness";
import { buildChapterNav, chapterLabel, lessonMarking, navOptionText, packLabels } from "./chapterNav";
import { partsByChapter, type PackPart } from "../../content/sample";
import { AddOn } from "../../components/AddOn";
import { onReadingCopy } from "./copyCode";
import { useCodeLanguage } from "../../a11y/codeLanguageContext";
import { withSpokenCode } from "../../a11y/readingCode";
import { IDLE_AFTER_MS } from "./useChapterTracker";

/** What the content bar marks: pages with a guided lesson, and pages the learner has finished (raw chapter ids). */
export interface ChapterStatus {
  teachable: ReadonlySet<string>;
  completed: ReadonlySet<string>;
  /** Chapters past the pack's free sample while it is not activated (content/sample.ts). */
  locked?: ReadonlySet<string>;
}

/** The pack's content map and free sample, for grouping the chapter list and describing a locked chapter. */
export interface ContentMap {
  parts?: readonly PackPart[];
  /** The pack's own line about its sample, e.g. "Act I is free; the full pack unlocks Acts II to V." */
  sampleNote?: string;
  /** Open the Library at the pack's activation step. Absent where the build cannot activate a pack. */
  onUnlock?: () => void;
  /** Open the Library, offered while no pack is open: the top bar has no Library button. */
  onOpenLibrary?: () => void;
}

interface ReaderPanelProps {
  chapterStatus?: ChapterStatus;
  /** Report observed work to the practice ledger. */
  onWorkEvent?: (kind: LedgerWorkKind, detail?: string) => void;
  /** The whole quiz set was completed — forwarded to GuidedPath as a flow observation. */
  onQuizSetComplete?: () => void;
  chapters: Chapter[];
  activeChapterIndex: number;
  setActiveChapterIndex: React.Dispatch<React.SetStateAction<number>>;
  readerTab: ReaderTab;
  setReaderTab: React.Dispatch<React.SetStateAction<ReaderTab>>;
  /** Bumped when the learner starts the lesson over: the question set starts over with it. */
  restarts?: number;
  /** Why this page has no lesson steps (reading-only, a pack gap), shown above its practice; null for a lesson. */
  lessonNotice: string | null;
  /** Why there is no book at all (loading / no pack) — null when a pack is loaded. */
  packNotice: string | null;
  contentBank?: Record<string, ContentBankEntry>;
  /** The concept-detour suggestion surface for the active lesson, or null when it has no detours. */
  detourSurface?: React.ReactNode;
  /** The pack-scoped progress key for the current chapter (`packId:chapterId`). */
  progressChapterId?: string;
  contentMap?: ContentMap;
  /** The Code map tab, when the pack ships one: rendered with whether it is the tab shown. */
  codeMap?: (visible: boolean) => React.ReactNode;
}

function ReaderTabs({
  readerTab,
  setReaderTab,
  withCodeMap,
}: {
  readerTab: ReaderTab;
  setReaderTab: React.Dispatch<React.SetStateAction<ReaderTab>>;
  withCodeMap: boolean;
}) {
  const tabs: { tab: ReaderTab; id: string; panel: string; icon: string; label: string; qa?: string }[] = [
    { tab: "reader", id: "tab-ereader", panel: "ereader-content-panel", icon: "📖", label: "Book" },
    {
      tab: "browser",
      id: "tab-browser",
      panel: "browser-content-panel",
      icon: "🌐",
      label: "Browser",
      qa: "tab-browser",
    },
    ...(withCodeMap
      ? [
          {
            tab: "codemap" as ReaderTab,
            id: "tab-codemap",
            panel: "codemap-content-panel",
            icon: "🗺",
            label: "Code map",
            qa: "tab-codemap",
          },
        ]
      : []),
  ];
  const current = Math.max(
    0,
    tabs.findIndex((t) => t.tab === readerTab),
  );
  return (
    <div role="tablist" className="reader-tabs" aria-label="Learning Materials">
      {tabs.map((t, i) => (
        <button
          key={t.tab}
          type="button"
          className={`reader-tab ${readerTab === t.tab ? "active" : ""}`}
          onClick={() => setReaderTab(t.tab)}
          onKeyDown={(e) =>
            onTabListKey(
              e,
              tabs.map((x) => x.id),
              current,
              (k) => setReaderTab(tabs[k].tab),
            )
          }
          role="tab"
          aria-selected={readerTab === t.tab}
          aria-controls={t.panel}
          tabIndex={i === current ? 0 : -1}
          id={t.id}
          data-qa={t.qa}
        >
          <span aria-hidden="true">{t.icon} </span>
          {t.label}
        </button>
      ))}
    </div>
  );
}

function BookFooter({
  activeChapterIndex,
  setActiveChapterIndex,
  chaptersCount,
  chapters,
  chapterStatus,
  parts,
}: {
  activeChapterIndex: number;
  setActiveChapterIndex: React.Dispatch<React.SetStateAction<number>>;
  chaptersCount: number;
  chapters: Chapter[];
  chapterStatus?: ChapterStatus;
  parts?: readonly PackPart[];
}) {
  // Ids and titles only change with the pack, so the grouping is built once per chapter list.
  const nav = React.useMemo(() => buildChapterNav(chapters, parts), [chapters, parts]);
  const labels = React.useMemo(() => packLabels(chapters, parts), [chapters, parts]);
  const marking = lessonMarking(chapterStatus?.teachable.size ?? 0, chapters.length);
  const markOf = (id: string) => ({
    teachable: chapterStatus?.teachable.has(id) ?? false,
    completed: chapterStatus?.completed.has(id) ?? false,
    locked: chapterStatus?.locked?.has(id) ?? false,
  });
  const here = chapters[activeChapterIndex];
  const hereText = here ? (labels.get(here.id) ?? chapterLabel(here.id, here.title)).text : "";
  return (
    <div className="book-footer">
      <button
        className="btn"
        disabled={activeChapterIndex === 0}
        onClick={() => {
          readiness.markNav();
          setActiveChapterIndex((i) => i - 1);
        }}
        aria-label="Previous chapter"
      >
        {/* The visible word is in the name (WCAG 2.5.3), so "click Previous" reaches it by voice. */}
        <span aria-hidden="true">← </span>Previous
      </button>
      {/* Jump straight to any chapter — 111 of them is too many to page through. The native
          select is keyboard- and screen-reader-friendly for free; the label keeps the
          "N of M" context the plain text used to give. */}
      <label
        className="book-nav-jump"
        style={{
          fontSize: "0.8rem",
          color: "var(--text-secondary)",
          display: "flex",
          alignItems: "center",
          gap: "6px",
        }}
      >
        <select
          value={activeChapterIndex}
          onChange={(e) => {
            readiness.markNav();
            setActiveChapterIndex(Number(e.target.value));
          }}
          aria-label={`Jump to chapter (currently ${hereText}, ${activeChapterIndex + 1} of ${chaptersCount})`}
          style={{
            fontSize: "0.8rem",
            padding: "2px 6px",
            background: "var(--bg-panel)",
            color: "var(--text-primary)",
            border: "1px solid var(--border-color)",
            borderRadius: "4px",
          }}
        >
          {nav.map((g) => {
            const options = g.items.map((it) => (
              <option key={it.id} value={it.index}>
                {navOptionText(it.label, markOf(it.id), marking)}
              </option>
            ));
            return g.heading === null ? (
              options
            ) : (
              <optgroup key={g.key} label={g.heading}>
                {options}
              </optgroup>
            );
          })}
        </select>
        <span style={{ whiteSpace: "nowrap" }}>of {chaptersCount}</span>
      </label>
      <button
        className="btn"
        disabled={activeChapterIndex === chaptersCount - 1}
        onClick={() => {
          readiness.markNav();
          setActiveChapterIndex((i) => i + 1);
        }}
        aria-label="Next chapter"
      >
        Next<span aria-hidden="true"> →</span>
      </button>
    </div>
  );
}

/**
 * A chapter past the free sample: where it sits in the course and what its part teaches, in place of its text.
 * The content map stays whole so a learner can see everything the pack holds before deciding to buy it.
 */
/** "In short": the content bank's summary, one paragraph per string (older packs wrote an array). */
export function ChapterSummary({ summary }: { summary?: string | string[] }) {
  const paras = (Array.isArray(summary) ? summary : summary ? [summary] : []).map((p) => p.trim()).filter(Boolean);
  if (paras.length === 0) return null;
  return (
    <AddOn label="In short" qa="chapter-summary">
      {paras.map((p, i) => (
        <p key={i}>{p}</p>
      ))}
    </AddOn>
  );
}

function LockedChapter({ part, summary, contentMap }: { part?: PackPart; summary?: string; contentMap?: ContentMap }) {
  return (
    <div className="book-locked" role="region" aria-label="Part of the full pack">
      <p className="book-locked-mark">{"\u{1F512}"} Part of the full pack</p>
      {part && (
        <p>
          <strong>{part.title}</strong>
          {part.summary ? `: ${part.summary}` : ""}
        </p>
      )}
      {summary && <p>{summary}</p>}
      <p>
        {contentMap?.sampleNote ?? "This pack's free sample ends earlier."} This page and its guided lesson open once
        the pack is activated.
      </p>
      {contentMap?.onUnlock && (
        <button className="btn btn-primary" onClick={contentMap.onUnlock}>
          Unlock the full pack
        </button>
      )}
    </div>
  );
}

function ReaderBookView({
  packNotice,
  currentChapter,
  contentBankEntry,
  activeChapterIndex,
  setActiveChapterIndex,
  chapters,
  chapterStatus,
  contentMap,
  practice,
  headingRef,
}: {
  practice?: React.ReactNode;
  /** The page's title, which a page change made from the keyboard moves focus to. */
  headingRef?: React.Ref<HTMLHeadingElement>;
  contentMap?: ContentMap;
  chapterStatus?: ChapterStatus;
  packNotice: string | null;
  currentChapter?: Chapter;
  contentBankEntry?: ContentBankEntry;
  activeChapterIndex: number;
  setActiveChapterIndex: React.Dispatch<React.SetStateAction<number>>;
  chapters: Chapter[];
}) {
  // Pack corpus HTML is untrusted (content packs are swappable, and a pack may be third-party or malformed).
  // Sanitize before injecting so a pack cannot run script or inject event handlers into the webview and reach the
  // Tauri IPC surface. Once per chapter: sanitizing on every render handed React a fresh object each keystroke in
  // the terminal, React rewrote the chapter's DOM, and a code block scrolled sideways jumped back to the start
  // (found in use).
  const locked = !!currentChapter && (chapterStatus?.locked?.has(currentChapter.id) ?? false);
  const labels = React.useMemo(() => packLabels(chapters, contentMap?.parts), [chapters, contentMap?.parts]);
  const marking = lessonMarking(chapterStatus?.teachable.size ?? 0, chapters.length);
  const part = React.useMemo(
    () => (currentChapter ? partsByChapter(chapters, contentMap?.parts).get(currentChapter.id) : undefined),
    [chapters, contentMap?.parts, currentChapter],
  );
  const chapterContent = locked ? "" : currentChapter?.content || "";
  // Each code block gets a spoken form in the pack's language, as the worked examples have (a11y/readingCode.ts).
  const codeLanguage = useCodeLanguage();
  const chapterHtml = React.useMemo(
    () => ({ __html: withSpokenCode(DOMPurify.sanitize(chapterContent), codeLanguage) }),
    [chapterContent, codeLanguage],
  );
  const badges = currentChapter
    ? [
        marking === "lessons" && chapterStatus?.teachable.has(currentChapter.id) && (
          <span key="lesson" className="book-badge book-badge-lesson">
            Guided lesson
          </span>
        ),
        marking === "readings" && chapterStatus && !chapterStatus.teachable.has(currentChapter.id) && (
          <span key="reading" className="book-badge book-badge-lesson">
            Reading
          </span>
        ),
        chapterStatus?.completed.has(currentChapter.id) && (
          <span key="done" className="book-badge book-badge-done">
            {"\u2713"} Completed
          </span>
        ),
        locked && (
          <span key="locked" className="book-badge book-badge-locked">
            {"\u{1F512}"} Full pack
          </span>
        ),
      ].filter(Boolean)
    : [];
  return (
    <div id="ereader-content-panel" role="tabpanel" aria-labelledby="tab-ereader">
      {packNotice && (
        <div role="status" className="book-content" style={{ padding: "24px" }}>
          <h2 className="book-title">A classroom without a curriculum</h2>
          <p style={{ marginTop: "12px" }}>
            The IDE, terminal, sandbox and practice ledger are all live — but nothing is loaded to teach. {packNotice}
          </p>
          {contentMap?.onOpenLibrary && (
            <button
              type="button"
              className="btn btn-primary"
              style={{ marginTop: "12px" }}
              data-qa="open-library"
              title="Also in the toolbar's More menu, and File > Open Library"
              onClick={contentMap.onOpenLibrary}
            >
              Open the Library
            </button>
          )}
        </div>
      )}
      <div className="book-content">
        {/* The page's title carries the pack's number ("1.1 Whetting Your Appetite"); a "You are here" strip above
            it repeated the title on every page. The badges say what kind of page it is. */}
        <h2 className="book-title" ref={headingRef} tabIndex={-1} data-qa="reading-title">
          {currentChapter &&
            (labels.get(currentChapter.id) ?? chapterLabel(currentChapter.id, currentChapter.title)).text}
        </h2>
        {badges.length > 0 && <div className="book-where">{badges}</div>}
        {locked && currentChapter ? (
          <LockedChapter part={part} summary={contentBankEntry?.summary} contentMap={contentMap} />
        ) : (
          <>
            {/* Copying an interactive example leaves out its prompts and output (copyCode.ts). */}
            <div className="book-section" dangerouslySetInnerHTML={chapterHtml} onCopy={onReadingCopy} />
            {/* Pack-declared concept visualizations for this chapter (the visualizer seam) —
                rendered from DATA the shell validates, beneath the book text they illustrate. */}
            <Visualizer raw={contentBankEntry?.visualizations} />
            {/* The chapter's summary, after the reading and before its questions: an add-on, never part of the text. */}
            <ChapterSummary summary={contentBankEntry?.summary} />
          </>
        )}
      </div>
      {!locked && practice}
      <BookFooter
        activeChapterIndex={activeChapterIndex}
        setActiveChapterIndex={setActiveChapterIndex}
        chaptersCount={chapters.length}
        chapters={chapters}
        chapterStatus={chapterStatus}
        parts={contentMap?.parts}
      />
    </div>
  );
}

/**
 * The page's practice, under its reading: the question set, flashcards and pitfalls, and any concept detours. It
 * lived in the Guided Path tab until the lesson moved above the editor (LessonPanel); the reading and its
 * questions now share the left column.
 */
function PracticeSection({
  lessonNotice,
  currentChapter,
  contentBankEntry,
  onWorkEvent,
  onQuizSetComplete,
  detourSurface,
  progressChapterId,
  restarts,
}: {
  lessonNotice: string | null;
  currentChapter?: Chapter;
  contentBankEntry?: ContentBankEntry;
  onWorkEvent?: (kind: LedgerWorkKind, detail?: string) => void;
  onQuizSetComplete?: () => void;
  detourSurface?: React.ReactNode;
  progressChapterId?: string;
  restarts: number;
}) {
  // The pacing card counts reading time; a slow tick keeps it current. Reading time only grows while someone is
  // present (useChapterTracker's rule), so the tick skips idle stretches rather than re-rendering the practice
  // section every 3 seconds for an empty room (an idle CPU warning, 2026-11-10).
  const [, setTick] = React.useState(0);
  React.useEffect(() => {
    let lastInputAt = Date.now();
    const markActive = () => {
      lastInputAt = Date.now();
    };
    const events = ["keydown", "pointerdown", "pointermove", "wheel", "scroll"] as const;
    for (const e of events) window.addEventListener(e, markActive, { passive: true, capture: true });
    const interval = setInterval(() => {
      if (document.hidden || !document.hasFocus() || Date.now() - lastInputAt >= IDLE_AFTER_MS) return;
      setTick((t) => t + 1);
    }, 3000);
    return () => {
      clearInterval(interval);
      for (const e of events) window.removeEventListener(e, markActive, { capture: true });
    };
  }, []);
  if (!contentBankEntry && !detourSurface && !lessonNotice) return null;
  return (
    <div className="book-practice" data-qa="practice-section">
      {lessonNotice && <p className="book-practice-notice">{lessonNotice}</p>}
      {detourSurface}
      {contentBankEntry ? (
        <ChapterPracticeBank
          key={`${currentChapter?.id ?? ""}:${restarts}`}
          contentBankEntry={contentBankEntry}
          currentChapter={currentChapter}
          progressChapterId={progressChapterId}
          onWorkEvent={onWorkEvent}
          onQuizSetComplete={onQuizSetComplete}
          onAttempt={() => setTick((t) => t + 1)}
        />
      ) : null}
    </div>
  );
}

/** How soon after a key press inside the reader a page change counts as made from the keyboard. */
const KEY_MOVE_MS = 1000;

export function ReaderPanel(props: ReaderPanelProps) {
  const {
    chapters,
    activeChapterIndex,
    setActiveChapterIndex,
    readerTab,
    setReaderTab,
    restarts = 0,
    lessonNotice,
    packNotice,
    contentBank,
    onWorkEvent,
    onQuizSetComplete,
    detourSurface,
    progressChapterId,
    chapterStatus,
    contentMap,
    codeMap,
  } = props;
  const currentChapter = chapters[activeChapterIndex];
  const contentBankEntry = currentChapter ? contentBank?.[currentChapter.id] : undefined;

  // The three tabs share one scrolling column. A new chapter starts at its top, and each tab keeps its own place:
  // Next once opened a chapter near its end, at the old chapter's offset (2026-10-13).
  const scroller = React.useRef<HTMLDivElement>(null);
  const offsets = React.useRef<Partial<Record<ReaderTab, number>>>({});
  const shownTab = React.useRef(readerTab);
  const chapterId = currentChapter?.id;
  React.useLayoutEffect(() => {
    offsets.current = {};
    if (scroller.current) scroller.current.scrollTop = 0;
  }, [chapterId]);
  // A move to another page (the page list, Prev and Next, a link, the palette, Cmd/Ctrl+[ and ]) is announced once, by
  // the new page's title in a polite status. When the move was made from the keyboard inside the reader (or by
  // Cmd/Ctrl+[ and ] while focus was in it, keyboardPageChange.ts), focus goes to the page's
  // title instead, which a screen reader reads as it lands, so the title is not spoken twice. A move made while the
  // learner types in the editor or the terminal leaves focus where it is. The page list keeps focus too: its arrow
  // keys change the page as they move, and taking focus away would end the choice at its first step.
  const [announcement, setAnnouncement] = React.useState("");
  const heading = React.useRef<HTMLHeadingElement>(null);
  const area = React.useRef<HTMLDivElement>(null);
  const lastKeyAt = React.useRef(0);
  const announcedId = React.useRef(chapterId);
  const labels = React.useMemo(() => packLabels(chapters, contentMap?.parts), [chapters, contentMap?.parts]);
  const title = currentChapter
    ? (labels.get(currentChapter.id) ?? chapterLabel(currentChapter.id, currentChapter.title)).text
    : "";
  React.useEffect(() => {
    if (announcedId.current === chapterId) return;
    const first = announcedId.current === undefined;
    announcedId.current = chapterId;
    if (first || !chapterId) return;
    const focused = document.activeElement;
    const inReader = !!focused && (focused === document.body || !!area.current?.contains(focused));
    // A key inside the reader, or a keyboard command that never reached it (Cmd/Ctrl+[ and ] from the native menu).
    const fromKeyboard = Date.now() - Math.max(lastKeyAt.current, keyboardPageChangeAt()) < KEY_MOVE_MS;
    clearKeyboardPageChange();
    if (fromKeyboard && inReader && readerTab === "reader" && focused?.tagName !== "SELECT" && heading.current) {
      setAnnouncement("");
      heading.current.focus();
    } else {
      setAnnouncement(title);
    }
    // Only a change of page announces; the title and the tab are read as they are at that moment.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chapterId]);
  React.useLayoutEffect(() => {
    if (shownTab.current === readerTab) return;
    shownTab.current = readerTab;
    if (scroller.current) scroller.current.scrollTop = offsets.current[readerTab] ?? 0;
  }, [readerTab]);

  return (
    // Laid out as if absent (display: contents), so the tabs and the content stay the column's own children; it only
    // notes whether the last input inside the reader was a key or a pointer.
    <div
      ref={area}
      style={{ display: "contents" }}
      onKeyDownCapture={() => {
        lastKeyAt.current = Date.now();
      }}
      onPointerDownCapture={() => {
        lastKeyAt.current = 0;
        clearKeyboardPageChange();
      }}
    >
      <div className="sr-only" role="status" aria-live="polite" data-qa="page-announcer">
        {announcement}
      </div>
      <ReaderTabs readerTab={readerTab} setReaderTab={setReaderTab} withCodeMap={!!codeMap} />
      <LocalBrowser visible={readerTab === "browser"} />
      {codeMap?.(readerTab === "codemap")}
      <div
        className="panel-content"
        hidden={readerTab === "browser" || readerTab === "codemap"}
        ref={scroller}
        onScroll={(e) => {
          offsets.current[shownTab.current] = e.currentTarget.scrollTop;
        }}
      >
        <ReaderBookView
          packNotice={packNotice}
          currentChapter={currentChapter}
          contentBankEntry={contentBankEntry}
          activeChapterIndex={activeChapterIndex}
          setActiveChapterIndex={setActiveChapterIndex}
          chapters={chapters}
          chapterStatus={chapterStatus}
          contentMap={contentMap}
          headingRef={heading}
          practice={
            <PracticeSection
              lessonNotice={lessonNotice}
              currentChapter={currentChapter}
              contentBankEntry={contentBankEntry}
              onWorkEvent={onWorkEvent}
              onQuizSetComplete={onQuizSetComplete}
              detourSurface={detourSurface}
              progressChapterId={progressChapterId}
              restarts={restarts}
            />
          }
        />
      </div>
    </div>
  );
}
