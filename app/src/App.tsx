import { useState, useEffect, useRef, useMemo, useCallback } from "react";
import { CodeMapPanel } from "./features/codemap/CodeMapPanel";
import { hasCodeMap } from "./features/codemap/codemap";
import { useBackgroundIndex } from "./features/codemap/backgroundIndex";
import { MapFindings } from "./features/codemap/MapFindings";
import { PostmortemFindings } from "./features/debugger/PostmortemFindings";
import { useCodeMapQuestion, useMapFindings } from "./features/codemap/diagnostics";
import { useLocalPage } from "./features/browser/localPage";
import type { ReaderTab } from "./types";
import { hasPaidPacks, hasUpdater, isStoreBuild, useCapabilities, withPackMentor } from "./hooks/useCapabilities";
import { lockedChapterIds } from "./content/sample";
import { usePackActivation } from "./features/app/usePackActivation";
import { useResizable } from "./hooks/useResizable";
import { useChapterTracker } from "./hooks/useChapterTracker";
import { TopBar } from "./components/TopBar";
import { Divider } from "./components/Divider";
import { FileTree } from "./components/FileTree";
import { FilesDrawer } from "./features/files/FilesDrawer";
import { ReaderPanel } from "./components/ReaderPanel";
import { IdePanel } from "./components/IdePanel";
import { TerminalPanel } from "./components/TerminalPanel";
import { MentorPanel } from "./components/MentorPanel";
import { DebugPanel } from "./components/DebugPanel";
import { BreakpointsPanel } from "./features/debugger/DebugPanel";
import { SkipLinks } from "./a11y/SkipLinks";
import { focusAfterSetupClose, focusPanelAfterRender, openReaderTab } from "./a11y/panelFocus";
import { markKeyboardPageChange } from "./features/reader/keyboardPageChange";
import { WorkspaceSurface } from "./features/app/WorkspaceModeTabs";
import { HelpColumn } from "./features/app/HelpColumn";
import { useHelpFold } from "./features/app/helpFold";
import { failureView, useLastRun, useRunChecking } from "./features/now/lastRun";
import { useFailMarkerFollowsPanel } from "./features/editor/failMarker";
import { FONT_SIZES } from "./features/app/displayPrefs";
import { useUiStore } from "./store/uiStore";
import { readiness } from "./readiness";
import { markQuizSetComplete } from "./flows/quizSetState";
import { completedChapterIds } from "./utils/libraryProgress";
import { debugStopEvents, deliverFirst } from "./flows/observedEvents";
import {
  deliveredLesson,
  displayedLesson,
  furthestPage,
  hadPlace,
  noteReading,
  readingReach,
  setWorkingAnchor,
  workingAnchor,
  workingLesson,
} from "./portfolio/workingLesson";
import { lessonEntries } from "./portfolio/portfolio";
import { ErrorTranslation } from "./components/ErrorTranslation";
import { CommandPalette } from "./components/CommandPalette";
import type { Command as PaletteCommand } from "./a11y/commandPalette";
import { initQaBridge } from "./qaBridge";
import { Library } from "./components/Library";

import { useAppPreferences } from "./features/app/useAppPreferences";
import { useAppPackManager } from "./features/app/useAppPackManager";
import { useAppWorkspaceFiles } from "./features/app/useAppWorkspaceFiles";
import { useAppGuidedFlow } from "./features/app/useAppGuidedFlow";
import { useAppTerminal } from "./features/app/useAppTerminal";
import { useAppDebugger } from "./features/app/useAppDebugger";
import { debugCommandFor, usePythonDebugPanelProps } from "./features/debugger/usePythonDebugger";
import { useAppMentor } from "./features/app/useAppMentor";
import { WelcomeBanner } from "./features/app/WelcomeBanner";
import { useMentorEnabled } from "./features/mentor/useMentorEnabled";
import { SetupScreen } from "./features/setup/SetupScreen";
import { statusLabel, useMentorStatus } from "./features/mentor/mentorStatus";
import { ResumeCard } from "./features/app/ResumeCard";
import { DeleteDataModal } from "./features/app/DeleteDataModal";
import { ModelDownloaderModal } from "./features/app/ModelDownloaderModal";
import { readOnScreen, terminalForMentor, type LearnerContext } from "./features/mentor/learnerContext";
import { useAppMenu } from "./features/app/useAppMenu";
import { MENTOR_ITEMS } from "./features/app/helpActions";
import { SettingsModal } from "./features/app/SettingsModal";
import { PracticeRecordModal } from "./features/practice-record/PracticeRecordModal";
import { ConceptMapModal } from "./features/lesson/ConceptMapModal";
import { conceptMap } from "./features/lesson/conceptMap";
import { getChapterPacing } from "./utils/timeSeriesPacing";
import { progressChapterKey } from "./content/packLoader";
import { lessonPosition } from "./features/now/lessonPosition";
import { LessonPanel } from "./features/now/LessonPanel";
import { StuckPanel } from "./features/help/StuckPanel";
import { stepGateTests } from "./flows/guidedFlow";
import { extractEarlierWork, extractHints } from "./features/help/hints";
import { clearQuizSetComplete } from "./flows/quizSetState";
import { packLabels, chapterLabel } from "./features/reader/chapterNav";
import { useStoryMode } from "./features/lesson/storyMode";
import {
  editorHasFocus,
  indentEditor,
  openEditorSearch,
  toggleBreakpointAtCursor,
} from "./features/editor/editorCommands";
import { downloadProgressBundle } from "./ledger/bundleFile";
import { currentPlatform, type MenuHandlers } from "./menu/menuTable";
import { menuPaletteCommands, menuShortcut, shortcutGroups } from "./menu/shortcuts";
import { KeyboardShortcutsModal } from "./features/app/KeyboardShortcutsModal";
import { ReportProblemModal } from "./features/app/ReportProblemModal";
import { CheckAiTextModal } from "./features/app/CheckAiTextModal";
import { UninstallModal } from "./features/app/UninstallModal";
import { AboutModal } from "./features/app/AboutModal";
import { MentorTestModal } from "./features/app/MentorTestModal";
import type { MentorOverride } from "./features/app/mentorTest";
import { MENTOR_MODELS, useMentorModel } from "./features/mentor/modelInfo";
import { UpdateNotice } from "./features/app/UpdateNotice";
import { CrashReportNotice } from "./features/app/CrashReportNotice";
import { NetworkFiltersNotice } from "./features/app/NetworkFilters";
import type { CrashReportFile } from "./features/app/crashReports";
import { useWorkOffline } from "./features/app/workOffline";
import { Toolbar } from "./features/app/Toolbar";
import { RecordsSaveNotice } from "./features/app/RecordsSaveNotice";
import { WorkspaceSaveNotice } from "./features/app/WorkspaceSaveNotice";
import { RecoveryNotice } from "./features/app/RecoveryNotice";
import { invoke } from "@tauri-apps/api/core";
import { codeLanguageOf } from "./a11y/speakableCode";
import { CodeLanguageContext } from "./a11y/codeLanguageContext";

/** Menu actions the palette lists under its own long-standing entries (panel-reader and the rest). */
const PALETTE_HAS_OWN: ReadonlySet<string> = new Set(["view.reader", "view.guided", "file.record", "run.check"]);

export default function App() {
  const containerRef = useRef<HTMLDivElement>(null);
  const terminalEndRef = useRef<HTMLDivElement>(null);
  const chatEndRef = useRef<HTMLDivElement>(null);

  const workspaceFiles = useUiStore((s) => s.workspaceFiles);

  const prefs = useAppPreferences();
  const packMgr = useAppPackManager();
  const { pack, packState, toolchain, tutorScope, chapters, contentBank } = packMgr;
  // The language read-only code blocks are narrated in, for a screen reader (a11y/speakableCode.ts).
  const codeLanguage = codeLanguageOf(toolchain);

  // An edition can leave the mentor out entirely (manifest `mentor: false`); then nothing on screen is generated, and
  // the capabilities the window reads say so, whatever the device could run (withPackMentor).
  const packHasNoMentor = pack?.manifest.mentor === false;
  // Bumped when the learner chooses a mentor model after a test, or undoes it: the tier is resolved again.
  const [capabilitiesKey, setCapabilitiesKey] = useState(0);
  const deviceCapabilities = useCapabilities(capabilitiesKey);
  const capabilities = useMemo(
    () => withPackMentor(deviceCapabilities, !packHasNoMentor),
    [deviceCapabilities, packHasNoMentor],
  );
  // The Mac App Store build compiles out the debugger, Gumroad activation and the CLT installer button.
  const storeBuild = isStoreBuild(capabilities);
  const updater = hasUpdater(capabilities);
  // The release build has no paid pack code: no activation or purchase UI, and no pack is locked to a sample.
  const paidPacks = hasPaidPacks(capabilities);

  // A pack's free sample: past it, chapters stay in the content map but do not open until the pack is
  // activated (content/sample.ts). A pack that declares no sample is wholly open.
  const activated = usePackActivation(pack?.manifest.id ?? null, storeBuild, paidPacks, packMgr.isLibraryOpen);
  const locked = useMemo(
    () => lockedChapterIds(chapters, pack?.manifest.sample, activated, paidPacks),
    [chapters, pack, activated, paidPacks],
  );

  const gf = useAppGuidedFlow({ pack, packState, chapters, locked });
  const {
    activeChapterIndex,
    setActiveChapterIndex,
    currentChapter,
    lessonChapter,
    onLessonPage,
    packUsesFlowLab,
    workspaceMode,
    setWorkspaceMode,
    guidedFlow,
    guidedNotice,
    packNotice,
    studySession,
    guidedSteps,
    handleWorkEvent,
    detourSurface,
    quizSetChapterKey,
  } = gf;

  // Which reader tab is showing: the Book, the Browser or the Code map. Chapter jumps, the
  // command palette, and the mentor's "open the source" all switch it, so it lives here, above them.
  const [readerTab, setReaderTab] = useState<ReaderTab>("reader");
  const readerTabRef = useRef(readerTab);
  useEffect(() => {
    readerTabRef.current = readerTab;
  }, [readerTab]);
  // A debugger stop asks the Code map about the stopped function, but only while the Code map tab is showing.
  const followStop = useCallback((symbol: string) => {
    if (readerTabRef.current === "codemap") useCodeMapQuestion.getState().ask(symbol);
  }, []);
  // The right column holds the lesson, and the mentor in a tab beside it: one at a time, so the editor keeps the
  // whole middle column. The choice holds
  // for one chapter; a new chapter opens on its lesson.
  const [helpTabFor, setHelpTabFor] = useState<{ chapterId: string | undefined; tab: "lesson" | "mentor" }>({
    chapterId: undefined,
    tab: "lesson",
  });
  const helpTab = helpTabFor.chapterId === currentChapter?.id ? helpTabFor.tab : "lesson";
  // Through a ref, so a memoized caller (the command palette) records the chapter shown now, not the one it was built in.
  const chapterIdRef = useRef(currentChapter?.id);
  useEffect(() => {
    chapterIdRef.current = currentChapter?.id;
  }, [currentChapter?.id]);
  // A device that cannot run the mentor (the floor tier) has no Mentor tab: the lesson's own help needs no model.
  const mentorAvailable = !capabilities.locked.includes("chat_mentor_basic");
  // What the mentor is doing now, live from the app (mentorStatus.ts); null outside the app.
  const mentorStatus = useMentorStatus();
  // The mentor ships off: a reader turns it on in Settings or its panel (useMentorEnabled.ts).
  const mentorOn = useMentorEnabled();
  const deviceModel = useMentorModel();
  // The lesson panel shows in the right column (lessonPanel, below) unless a notice stands in for it.
  // A pack with no lessons_dir is a book to read: every lesson surface (setup, resume note, concept map, palette) steps aside.
  const hasLessons = !pack || !!pack.manifest.files.lessons_dir;
  const showLesson = !guidedNotice && !packNotice && guidedFlow.steps.length > 0 && !!lessonChapter;
  // The right column folds to a rail by hand, and by itself when it would hold only the idle Stuck? note: no mentor,
  // no lesson and no failed run on this page (helpFold.ts). A failed run opens it.
  const lastRun = useLastRun((s) => s.last);
  const stepTests = stepGateTests(guidedFlow.steps);
  useFailMarkerFollowsPanel(lastRun, currentChapter?.id, stepTests);
  const helpFold = useHelpFold({
    mentor: mentorAvailable,
    lesson: showLesson,
    failure: !!pack && failureView(lastRun, currentChapter?.id, false).failure !== null,
  });
  // While the explorer covers the column there is nothing of the help's to fold.
  const helpFolded = helpFold.folded && !prefs.chatCovered;
  // Moving to the lesson or the mentor unfolds the column first, so focus has somewhere to land.
  const showHelpTab = (tab: "lesson" | "mentor") => {
    prefs.setChatCovered(false);
    helpFold.reveal();
    setHelpTabFor({ chapterId: chapterIdRef.current, tab });
  };
  // The model server runs only while the open pack wants a mentor: an edition without one stops it, and switching to a
  // pack with one starts it again. Outside the app (the dev browser) there is no backend to tell.
  const packId = pack?.manifest.id;
  useEffect(() => {
    if (!packId) return;
    invoke("set_mentor_wanted", { wanted: !packHasNoMentor }).catch(() => {});
  }, [packId, packHasNoMentor]);
  const mapFindings = useMapFindings();
  // The lesson lives above the editor now; "show the lesson" focuses it.
  const focusLesson = () => {
    showHelpTab("lesson");
    focusPanelAfterRender("view.guided");
  };

  // The reader's content bar marks pages with a guided lesson and pages the learner has finished. Completion
  // lives in localStorage, so it is re-read when something that could have changed it does (a lesson step, a
  // tab or chapter switch) rather than on every render.
  const chapterStatus = useMemo(
    () => ({
      teachable: new Set(pack?.worklists.teachable ?? []),
      completed: pack
        ? completedChapterIds(pack.manifest.id, undefined, undefined, new Set(pack.worklists.teachable ?? []))
        : new Set<string>(),
      locked,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pack, readerTab, activeChapterIndex, guidedSteps, guidedFlow.isComplete, locked],
  );

  // The lesson whose files the workspace holds: the learner's place, which only completing a lesson or adopting
  // a checkpoint moves. Re-read with completion, plus a bump when an adoption moves the anchor.
  const [anchorBump, setAnchorBump] = useState(0);
  const workingLessonId = useMemo(
    () =>
      pack
        ? workingLesson(
            chapters.map((c) => c.id),
            chapterStatus.teachable,
            chapterStatus.completed,
            workingAnchor(pack.manifest.id),
          )
        : undefined,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pack, chapters, chapterStatus, anchorBump],
  );
  // When the working lesson completes, the anchor moves up to it. A lesson a pack update later inserts behind the
  // learner, or an earlier one it reopens with a new activity, is then theirs to visit, never a reason to pull the
  // workspace back: a new Act II lesson once sent a learner who had finished Act VI back to Act II's tests.
  const lastWorking = useRef<string | null>(null);
  useEffect(() => {
    if (!pack) return;
    const key = workingLessonId ? `${pack.manifest.id}:${workingLessonId}` : null;
    const prev = lastWorking.current;
    lastWorking.current = key;
    if (!prev || prev === key || !prev.startsWith(`${pack.manifest.id}:`)) return;
    const finished = prev.slice(pack.manifest.id.length + 1);
    if (chapterStatus.completed.has(finished)) setWorkingAnchor(pack.manifest.id, finished);
  }, [pack, workingLessonId, chapterStatus]);
  // A lesson's files arrive when every lesson before it is complete AND the learner has reached its page
  // (src/portfolio/workingLesson.ts). Until then the workspace keeps the last lesson finished, so a learner still
  // reading, or back on an earlier page, never meets tests for work they have not reached.
  // This replaced a rule for act boundaries alone.
  const chapterOrder = useMemo(() => chapters.map((c) => c.id), [chapters]);
  // The page on screen counts at once; the record keeps it for the next session.
  const reachedNow = furthestPage(chapterOrder, pack ? readingReach(pack.manifest.id) : null, currentChapter?.id);
  useEffect(() => {
    if (pack && currentChapter) noteReading(pack.manifest.id, currentChapter.id, chapterOrder);
  }, [pack, currentChapter, chapterOrder]);
  const deliveredLessonId = useMemo(
    () => deliveredLesson(chapterOrder, chapterStatus.teachable, workingLessonId, reachedNow),
    [chapterOrder, chapterStatus, workingLessonId, reachedNow],
  );

  // The lesson the panel shows: the working lesson, which only satisfied gates move. A lesson
  // just completed stays on show with its closing until the learner chooses Next, so its "Try it" is not lost; a
  // displayed lesson that is not complete (a pack update, an adopted checkpoint) gives way to the working one at once.
  const [displayedLessonId, setDisplayedLessonId] = useState<string | null>(null);
  const shouldShow = displayedLesson(displayedLessonId, workingLessonId ?? null, chapterStatus.completed);
  if (shouldShow !== displayedLessonId) setDisplayedLessonId(shouldShow);
  const { setLessonChapterId } = gf;
  useEffect(() => {
    setLessonChapterId(displayedLessonId);
  }, [displayedLessonId, setLessonChapterId]);
  // Opening a pack resumes at the learner's place, once per opening: reopening the app used to land on the first
  // chapter, whatever had been finished. Later completions do not move the page.
  const resumedFor = useRef<string | null>(null);
  useEffect(() => {
    const id = pack?.manifest.id ?? null;
    if (!id || resumedFor.current === id || chapters.length === 0) return;
    resumedFor.current = id;
    // The learner's place: the working lesson, or the furthest page reached when that lies before it, so reopening
    // the app never carries the learner past where they stopped reading (which would release the next lesson).
    const working = workingLessonId ? chapters.findIndex((c) => c.id === workingLessonId) : -1;
    const reachedId = readingReach(id);
    const reached = reachedId ? chapters.findIndex((c) => c.id === reachedId) : -1;
    const index = reached >= 0 && reached < working ? reached : working;
    if (index > 0) setActiveChapterIndex(index);
  }, [pack, chapters, workingLessonId, setActiveChapterIndex]);

  // "Pick up where you left off": whether this opening has a place to go back to, read as the pack opens and before
  // the opening records anything, so a first run never shows it. Adjusted during render, React's pattern for state
  // that follows a prop.
  const [openedWith, setOpenedWith] = useState<{ packId: string; resume: boolean; dismissed: boolean } | null>(null);
  if (pack && chapters.length > 0 && openedWith?.packId !== pack.manifest.id) {
    setOpenedWith({
      packId: pack.manifest.id,
      resume: hadPlace(readingReach(pack.manifest.id), chapters[0]?.id, chapterStatus.completed.size),
      dismissed: false,
    });
  }

  const deliveredLessonFiles = useMemo(
    () => new Set(lessonEntries(pack?.portfolio ?? null, deliveredLessonId).map((e) => e.path)),
    [pack, deliveredLessonId],
  );
  const ws = useAppWorkspaceFiles({
    toolchain,
    packId: pack?.manifest.id ?? null,
    emitObserved: gf.emitObserved,
    lessonId: deliveredLessonId,
    lessonFiles: deliveredLessonFiles,
  });

  const nowLabels = useMemo(() => packLabels(chapters, pack?.manifest.parts), [chapters, pack]);
  const term = useAppTerminal({
    capabilities,
    toolchain,
    pack,
    currentChapter,
    activeFile: ws.activeFile,
    guidedFlow,
    studySession,
    refreshWorkspaceFiles: ws.refreshWorkspaceFiles,
    saveActiveFile: ws.saveActiveFile,
    saveDirtyFiles: ws.saveDirtyFiles,
    openFile: ws.openFile,
    handleStartDebug: (pkg, bin) => dbg.handleStartDebug(pkg, bin),
    workspaceReadyFor: ws.workspaceReadyFor,
    // A debugger stop is followed in the Code map only while that tab is showing: it never takes over the reader.
    onFollowStop: followStop,
    // A checkpoint named for an act ("act1") is that act finished: the learner's place moves to the next act's first
    // lesson, as the pack's parts give it (adopting act1 once left the learner on tut-01).
    onAdopted: (id) => {
      const act = /^act(\d+)$/.exec(id);
      const next = act ? pack?.manifest.parts?.[Number(act[1])] : undefined;
      const index = next ? chapters.findIndex((c) => c.id === next.first) : -1;
      if (index >= 0 && pack && next) {
        setWorkingAnchor(pack.manifest.id, next.first);
        setAnchorBump((n) => n + 1);
        setActiveChapterIndex(index);
      }
    },
    workingLessonId: deliveredLessonId,
    // The lesson on the panel has started once its files are delivered, which waits for its page to be opened. A
    // finished lesson kept on show with its closing counts as started.
    lessonStart: lessonChapter
      ? {
          started: deliveredLessonId === lessonChapter.id || chapterStatus.completed.has(lessonChapter.id),
          label: (nowLabels.get(lessonChapter.id) ?? chapterLabel(lessonChapter.id, lessonChapter.title)).text,
        }
      : undefined,
  });
  // A test run that was stopped or never reached its outcome leaves no "Checking the run…" behind.
  const terminalBusy = term.terminal.busy;
  useEffect(() => {
    if (!terminalBusy) useRunChecking.getState().idle();
  }, [terminalBusy]);

  const dbg = useAppDebugger({
    toolchain,
    packId: pack?.manifest.id ?? null,
    storeBuild,
    // A stop at a breakpoint or after a step is an observation a lesson may wait on (`debug_stopped@totals.py`).
    onStopped: (stop) => {
      void deliverFirst(guidedFlow.emit, debugStopEvents(stop)).then((step) => {
        if (step) gf.recordWork("flow_step", step);
      });
    },
    saveActiveFile: ws.saveActiveFile,
    handleSelectLocation: term.handleSelectLocation,
    activeFile: ws.activeFile,
    onFollowStop: followStop,
    launchPythonDebug: (file) => {
      if (term.terminal.programRunning) return false;
      term.terminal.executeTerminalCommand(debugCommandFor(file, term.terminal.cwd));
      return true;
    },
  });

  // The code map re-indexes a short while after Python saves, never while a program, test or debug session runs.
  useBackgroundIndex(toolchain, () => term.terminal.tabs.some((t) => t.programRunning) || dbg.debugSessionActive);

  const pyDebugPanel = usePythonDebugPanelProps(dbg.isPython, !!toolchain && hasCodeMap(toolchain), workspaceFiles);

  // Where the learner is, read by the mentor at the moment of asking (learnerContext.ts): the page, the section and
  // text on screen when the book is showing, and the current lesson step. Through a ref, so asking re-renders nothing.
  const learnerRef = useRef<() => LearnerContext | null>(() => null);
  const mtr = useAppMentor({
    pack,
    tutorScope,
    chapters,
    locked,
    setActiveChapterIndex,
    setReaderTab,
    emitObserved: gf.emitObserved,
    learnerContext: () => learnerRef.current(),
  });

  // Layout resizing hook
  const resizable = useResizable({ containerRef });

  // Readiness instrumentation for acceptance runs: install the typing probe + the Ctrl/Cmd+Alt+R
  // "write profile" shortcut. Observation only — no product behaviour changes.
  useEffect(() => readiness.install(), []);

  // Leave the open pack: stop what runs in it (asking first), save and leave its workspace, reset the panels. False
  // when the learner chose to keep it running.
  const leaveOpenPack = async (question: string) => {
    if (term.terminal.programRunning || dbg.debugSessionActive || term.terminal.pausedCheckpoint !== null) {
      if (!window.confirm(question)) return false;
      if (term.terminal.programRunning) {
        term.terminal.interruptProgram();
        term.terminal.endProgramInput();
      }
      if (dbg.debugSessionActive) void dbg.handleStopDebug();
      if (term.terminal.pausedCheckpoint !== null) term.terminal.stopCheckpoint();
    }
    await ws.leaveWorkspace();
    setActiveChapterIndex(0);
    setReaderTab("reader");
    term.setErrorHelp([]);
    term.setDiagnostics([]);
    term.terminal.clearTerminal([]);
    return true;
  };

  const handleSelectPack = async (newPackId: string) => {
    if (pack && pack.manifest.id === newPackId) {
      packMgr.setIsLibraryOpen(false);
      return;
    }
    if (
      !(await leaveOpenPack(
        "A program is running, a debug session is active, or a checkpoint is paused. Switch content pack and stop active sessions?",
      ))
    )
      return;
    packMgr.setPackOverride(newPackId);
    packMgr.setIsLibraryOpen(false);
  };

  // Removing the open pack closes it first; once removed, the Library stays open with no pack open, to choose from.
  const closePackForRemoval = () =>
    leaveOpenPack(
      "A program is running, a debug session is active, or a checkpoint is paused. Stop them and remove this pack?",
    );
  const handlePackRemoved = (_packId: string, wasOpen: boolean) =>
    wasOpen ? packMgr.closePack() : packMgr.reloadPacks();

  const handleCompileCheck = () => term.handleCompileCheckBtn();
  // Editor shortcuts: ⌘S/Ctrl-S saves the active file (and swallows the browser's save dialog),
  // ⌘↵/Ctrl-↵ runs the compile check. Scoped to when the CodeMirror editor is focused so they never
  // hijack the mentor input or the reader. Handlers are read through a ref so the listener is added
  // once; reading a ref inside an event handler is the sanctioned pattern. Placed after `terminal`
  // so `handleCompileCheckBtn`'s capture resolves without a use-before-declare.
  const editorShortcutsRef = useRef({ save: ws.saveActiveFile, compile: handleCompileCheck });
  useEffect(() => {
    editorShortcutsRef.current = { save: ws.saveActiveFile, compile: handleCompileCheck };
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      const inEditor = !!(document.activeElement as Element | null)?.closest?.(".cm-editor");
      if (!inEditor) return;
      if (e.key === "s" || e.key === "S") {
        e.preventDefault();
        void editorShortcutsRef.current.save();
      } else if (e.key === "Enter") {
        e.preventDefault();
        editorShortcutsRef.current.compile();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // ------------------------------------------------------------------ command palette
  // Before this there was NO keyboard route to chapter 87: the reader had Prev/Next and nothing
  // else. For a switch, head-pointer, voice or screen-reader user, a 111-chapter book with no jump
  // target is closed rather than slow — which is why this is an access feature first.
  const [paletteOpen, setPaletteOpen] = useState(false);
  // The compile action, kept fresh WITHOUT re-creating the whole command list on every render.
  // Assigned in an effect rather than during render: a ref write during render is what React's
  // rules-of-refs lint forbids, and it is forbidden for a real reason — render must stay pure.
  const compileRef = useRef(() => {});
  useEffect(() => {
    compileRef.current = handleCompileCheck;
  });
  const hasCheckCommand = Boolean((toolchain?.commands ?? []).find((c) => c.name === "check"));

  const platform = currentPlatform();
  const chapterCommands: PaletteCommand[] = useMemo(
    () =>
      chapters.map((ch, i) => ({
        id: `chapter-${ch.id}`,
        title: ch.title,
        hint: `Chapter ${i + 1}`,
        kind: "chapter" as const,
        run: () => {
          setActiveChapterIndex(i);
          setReaderTab("reader");
        },
      })),
    [chapters, setActiveChapterIndex, setReaderTab],
  );

  // Ctrl/Cmd+K — the convention learners already have from editors and browsers. Reusing a
  // convention is itself an accessibility property: an unguessable shortcut goes unused. `/` is
  // deliberately not bound, because this app has text inputs everywhere and stealing a printable
  // character turns a shortcut into a bug.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // ------------------------------------------------------------------ menu bar
  // Each menu item calls an action the window already has; the menu adds none of its own.
  // File > Install Pack opens the Library with its install dialog showing; the key remounts an open Library.
  const [libraryInstallKey, setLibraryInstallKey] = useState(0);
  const [installOnOpen, setInstallOnOpen] = useState(false);
  const openLibrary = (install: boolean) => {
    setInstallOnOpen(install);
    if (install) setLibraryInstallKey((k) => k + 1);
    packMgr.setIsLibraryOpen(true);
  };
  const [commitRequest, setCommitRequest] = useState(0);
  // Settings is open (with where focus starts), or closed.
  const [settings, setSettings] = useState<{ focus?: "import" } | null>(null);
  const [conceptMapOpen, setConceptMapOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [recordOpen, setRecordOpen] = useState(false);
  // The crash report the learner chose, from the notice after a crash, to add to Report a Problem.
  const [reportCrash, setReportCrash] = useState<CrashReportFile | null>(null);
  // Work offline: every request the app makes to the network is refused while it is on (offline.rs).
  const offline = useWorkOffline();
  const [checkAiOpen, setCheckAiOpen] = useState(false);
  const [uninstallOpen, setUninstallOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [mentorTestOpen, setMentorTestOpen] = useState(false);
  // The learner's own choice of mentor model (mentor_test.rs), shown in Settings with the way to undo it.
  const [mentorOverride, setMentorOverride] = useState<MentorOverride | null>(null);
  const readMentorOverride = useCallback(() => {
    invoke<MentorOverride | null>("mentor_override")
      .then(setMentorOverride)
      .catch(() => setMentorOverride(null));
  }, []);
  useEffect(() => {
    readMentorOverride();
  }, [readMentorOverride]);
  const [updateRequest, setUpdateRequest] = useState(0);
  const [storyMode, setStoryMode] = useStoryMode();
  const hasToolchainCommand = (name: string) => Boolean((toolchain?.commands ?? []).find((c) => c.name === name));
  const runToolchainCommand = (name: string) => {
    if (toolchain?.binary && hasToolchainCommand(name))
      term.terminal.executeTerminalCommand(`${toolchain.binary} ${name}`);
  };
  // A reader tab chosen from the menu must be visible, so it uncovers the left panel.
  const showReaderTab = (tab: ReaderTab) => {
    prefs.setReaderCovered(false);
    setReaderTab(tab);
  };
  // A page opened anywhere (a lesson's address, the QA bridge) brings the Browser tab forward, and the reader with it.
  // A frame of the last error's path asked about in the Code map brings that tab forward too.
  useEffect(
    () =>
      useCodeMapQuestion.subscribe((s, prev) => {
        if (s.asked !== prev.asked) {
          prefs.setReaderCovered(false);
          setReaderTab("codemap");
        }
      }),
    [prefs],
  );
  useEffect(
    () =>
      useLocalPage.subscribe((s, prev) => {
        if (s.opened !== prev.opened) {
          prefs.setReaderCovered(false);
          setReaderTab("browser");
        }
      }),
    [prefs],
  );
  // ⌘[ and ⌘] page the book, except in the editor, where they are its indent keys.
  const stepSection = (delta: -1 | 1) => {
    if (editorHasFocus()) {
      indentEditor(delta < 0 ? "less" : "more");
      return;
    }
    if (chapters.length === 0) return;
    readiness.markNav();
    // The menu took the key, so the reader saw none: mark the change as a keyboard one, which moves focus to the new
    // page's title when focus was in the reader (features/reader/keyboardPageChange.ts).
    markKeyboardPageChange();
    setActiveChapterIndex((i) => Math.min(chapters.length - 1, Math.max(0, i + delta)));
  };
  // After the render that shows the reader: a timeout, not rAF, which does not fire in a hidden window.
  const focusAfterRender = (selector: string) =>
    setTimeout(() => document.querySelector<HTMLElement>(selector)?.focus(), 0);
  const activeStep = guidedSteps.find((st) => st.status === "active") ?? guidedSteps.find((st) => !st.completed);
  // The learner chose a mentor model or undid the choice: read it, resolve the tier again, and name the model serving
  // once the server has restarted on it.
  const mentorChoiceChanged = () => {
    readMentorOverride();
    setCapabilitiesKey((k) => k + 1);
    setTimeout(() => mtr.refreshServingModel(), 3000);
  };
  const menuHandlers: MenuHandlers = {
    "app.settings": () => setSettings({}),
    "app.workOffline": () => offline.setWorkOffline(!offline.workOffline),
    "file.library": () => openLibrary(false),
    "file.installPack": () => openLibrary(true),
    "file.record": () => setRecordOpen(true),
    "file.commit": () => setCommitRequest((n) => n + 1),
    "file.exportProgress": () => void downloadProgressBundle(),
    // The import is a file the learner picks, so it opens Settings on the button that asks for one: a file
    // picker opened without a click in the window may be refused.
    "file.importProgress": () => setSettings({ focus: "import" }),
    "edit.find": () => void openEditorSearch(),
    // The View shortcuts (Cmd/Ctrl+1, 2) move focus to the panel they open, not only its tab (a11y/panelFocus.ts).
    "view.reader": () => openReaderTab("reader", showReaderTab),
    "view.guided": () => focusLesson(),
    "view.explorerLeft": () => prefs.setReaderCovered((c) => !c),
    "view.explorerRight": () => prefs.setChatCovered((c) => !c),
    // Under the explorer, the help column comes back open; otherwise the column folds or unfolds.
    "view.helpColumn": () => {
      if (prefs.chatCovered) {
        prefs.setChatCovered(false);
        helpFold.reveal();
      } else helpFold.toggle();
    },
    "view.theme.system": () => prefs.setTheme("system"),
    "view.theme.light": () => prefs.setTheme("light"),
    "view.theme.dark": () => prefs.setTheme("dark"),
    "view.theme.highContrast": () => prefs.setTheme("high-contrast"),
    "view.theme.basalt": () => prefs.setTheme("basalt"),
    "view.theme.aurora": () => prefs.setTheme("aurora"),
    "view.theme.nightshade": () => prefs.setTheme("nightshade"),
    "view.theme.pastelPrism": () => prefs.setTheme("pastel-prism"),
    "view.theme.tessera": () => prefs.setTheme("tessera"),
    "view.theme.nishiki": () => prefs.setTheme("nishiki"),
    // Two sizes exist, so Smaller and Actual Size both return to normal.
    "view.text.larger": () =>
      prefs.setFontSize((f) => FONT_SIZES[Math.min(FONT_SIZES.length - 1, FONT_SIZES.indexOf(f) + 1)]),
    "view.text.smaller": () => prefs.setFontSize((f) => FONT_SIZES[Math.max(0, FONT_SIZES.indexOf(f) - 1)]),
    "view.text.actual": () => prefs.setFontSize("normal"),
    "view.dyslexia": () => prefs.setReadingFont((f) => (f === "opendyslexic" ? "inter" : "opendyslexic")),
    "view.reducedMotion": () => prefs.setReducedMotion((m) => !m),
    "view.story.full": () => setStoryMode("full"),
    "view.story.brief": () => setStoryMode("brief"),
    "lesson.prev": () => stepSection(-1),
    "lesson.next": () => stepSection(1),
    "lesson.jump": () => {
      showReaderTab("reader");
      focusAfterRender(".book-nav-jump select");
    },
    "lesson.restart": () => restartLesson(),
    "lesson.conceptMap": () => setConceptMapOpen(true),
    "run.run": () => runToolchainCommand("run"),
    "run.check": () => handleCompileCheck(),
    "run.test": () => runToolchainCommand("test"),
    // Only a pack with a debugger has a Debug action (the toolbar then shows no Debug button at all).
    ...(toolchain?.debugger ? { "run.debug": () => void dbg.handleStartDebug() } : {}),
    "run.toggleBreakpoint": () => {
      toggleBreakpointAtCursor(ws.activeFile);
    },
    "run.stop": () => {
      if (term.terminal.programRunning) {
        term.terminal.interruptProgram();
        term.terminal.endProgramInput();
      } else if (term.terminal.pausedCheckpoint !== null) term.terminal.stopCheckpoint();
      else if (term.terminal.busy) term.terminal.interruptProgram(); // a batch run, the tests
    },
    "run.clear": () => term.terminal.clearTerminal([]),
    "help.shortcuts": () => setShortcutsOpen(true),
    "help.setup": () => prefs.runSetupAgain(),
    "help.reportProblem": () => setReportOpen(true),
    "help.checkAiText": () => setCheckAiOpen(true),
    "help.uninstall": () => setUninstallOpen(true),
    "help.about": () => setAboutOpen(true),
    "app.testMentor": () => setMentorTestOpen(true),
    // Updates only when asked: each choice is one check (UpdateNotice).
    "help.checkUpdates": () => setUpdateRequest((n) => n + 1),
    "help.showLogs": () => void invoke("reveal_log_folder").catch(() => setReportOpen(true)),
    "help.askMentor": () => {
      const about = activeStep
        ? `this step of ${currentChapter?.title ?? "the lesson"}: ${activeStep.title}`
        : `the section ${currentChapter?.title ?? "I am reading"}`;
      showHelpTab("mentor");
      mtr.mentor.setChatInput(`Help me with ${about}.`);
      focusAfterRender(".chat-input");
    },
  };
  // The panel entries carry the View and Run menus' shortcuts as their hint; the menu's own entries for
  // these four are skipped below, so the palette lists each action once. Each panel entry moves focus to the panel it
  // opens, through the same route as the View shortcuts (a11y/panelFocus.ts). Rebuilt each render: the palette is
  // mounted only while open, so its handlers are this render's.
  const panelCommands: PaletteCommand[] = [
    {
      id: "panel-reader",
      title: "Open the eReader",
      hint: menuShortcut("view.reader", platform),
      kind: "panel",
      keywords: ["book", "chapter", "read"],
      run: () => openReaderTab("reader", showReaderTab),
    },
    ...(hasLessons
      ? [
          {
            id: "panel-guided",
            title: "Go to the lesson",
            hint: menuShortcut("view.guided", platform),
            kind: "panel",
            keywords: ["lesson", "steps", "task", "guided"],
            run: focusLesson,
          } as PaletteCommand,
        ]
      : []),
    {
      id: "panel-browser",
      title: "Open the Browser tab",
      kind: "panel",
      keywords: ["page", "server", "localhost", "127.0.0.1", "web"],
      run: () => openReaderTab("browser", showReaderTab),
    },
    {
      id: "panel-record",
      title: "Open the Practice Record",
      hint: menuShortcut("file.record", platform),
      kind: "panel",
      keywords: ["ledger", "export", "verify", "hours", "countersign"],
      run: () => setRecordOpen(true),
    },
    ...(hasCheckCommand
      ? [
          {
            id: "action-compile",
            title: "Run a compile check",
            hint: menuShortcut("run.check", platform),
            kind: "action",
            keywords: ["cargo", "build", "check"],
            run: () => compileRef.current(),
          } as PaletteCommand,
        ]
      : []),
  ];
  const menuEnabled: Record<string, boolean> = {
    "file.commit": pack !== null && ws.openFiles.length > 0,
    "edit.find": ws.openFiles.length > 0,
    // The Lesson tab exists only in a pack with lessons.
    "view.guided": hasLessons,
    "lesson.prev": chapters.length > 0,
    "lesson.next": chapters.length > 0,
    "lesson.jump": chapters.length > 0,
    "lesson.restart": guidedSteps.length > 0,
    "run.run": hasToolchainCommand("run"),
    "run.check": hasCheckCommand,
    "run.test": hasToolchainCommand("test"),
    // The Python debugger runs inside the program, so every build has it; lldb is the direct build's only.
    "run.debug": toolchain?.debugger === "jmdebug/1" || (!storeBuild && toolchain?.debugger === "lldb-dap"),
    "run.toggleBreakpoint": ws.openFiles.length > 0,
    "run.stop": term.terminal.programRunning || term.terminal.busy || term.terminal.pausedCheckpoint !== null,
    "help.askMentor": pack !== null && mentorAvailable,
    // Offered with no pack open, and in any pack with a mentor; an edition without one has no mentor text to check.
    "help.checkAiText": !packHasNoMentor,
    // An edition without a mentor has no model to test: left out of the toolbar, the palette and the menu bar.
    "app.testMentor": !packHasNoMentor,
    // Disabled for a pack with no concept ledger.
    "lesson.conceptMap": hasLessons && (pack?.concepts?.length ?? 0) > 0,
  };
  const menuChecked: Record<string, boolean> = {
    "app.workOffline": !offline.workOffline, // shown as Network Connection, checked while not offline
    "view.explorerLeft": prefs.readerCovered,
    "view.explorerRight": prefs.chatCovered,
    "view.helpColumn": !helpFolded,
    "view.theme.system": prefs.theme === "system",
    "view.theme.light": prefs.theme === "light",
    "view.theme.dark": prefs.theme === "dark",
    "view.theme.highContrast": prefs.theme === "high-contrast",
    "view.theme.basalt": prefs.theme === "basalt",
    "view.theme.aurora": prefs.theme === "aurora",
    "view.theme.nightshade": prefs.theme === "nightshade",
    "view.theme.pastelPrism": prefs.theme === "pastel-prism",
    "view.theme.tessera": prefs.theme === "tessera",
    "view.theme.nishiki": prefs.theme === "nishiki",
    "view.dyslexia": prefs.readingFont === "opendyslexic",
    "view.reducedMotion": prefs.reducedMotion,
    "view.story.full": storyMode === "full",
    "view.story.brief": storyMode === "brief",
  };
  // An edition without a mentor has no mentor items at all: the native menu bar leaves them out, as the toolbar does.
  useAppMenu({
    handlers: menuHandlers,
    enabled: menuEnabled,
    checked: menuChecked,
    omitted: packHasNoMentor ? MENTOR_ITEMS : [],
  });

  useChapterTracker({ activeChapterId: currentChapter ? quizSetChapterKey : undefined, isReaderTabActive: true });

  // When a lesson opens, bring in its files: gate files (always as delivered) and starter files (only
  // if absent). Waits for the pack's workspace to be the active one.
  useEffect(() => {
    if (!ws.workspaceNotice) return;
    const note = ws.workspaceNotice;
    // Deferred a tick: the write and the tree refresh are async work, not render-time state.
    Promise.resolve().then(() => {
      term.terminal.setTerminalLines((prev) => [...prev, note, ""]);
      ws.setWorkspaceNotice(null);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ws.workspaceNotice]);

  // A guided lesson's commands run from the workspace root, so opening one brings the terminal back there and
  // says so. A learner could be left inside Ch 1-02's `hello_world` running `cargo test` on
  // the wrong project, which passed with no tests at all.
  const lessonId = currentChapter?.id;
  const hasGuidedSteps = guidedSteps.length > 0;
  useEffect(() => {
    const was = term.terminal.cwd;
    if (!lessonId || !hasGuidedSteps || !was) return;
    term.terminal.setCwd("");
    term.terminal.setTerminalLines((prev) => [
      ...prev,
      `Back at the workspace root (the terminal was in ~/${was}); this lesson's commands run from here.`,
      "",
    ]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lessonId, hasGuidedSteps]);

  const activeFile = ws.activeFile;
  const isLibraryOpen = packMgr.isLibraryOpen;
  const pausedCheckpoint = term.terminal.pausedCheckpoint;
  const programRunning = term.terminal.programRunning;

  useEffect(() => {
    // The flow's CURRENT step, not the one marked active: a finished lesson's current step is "complete",
    // which is how a test driver knows the lesson is done.
    const activeStep = guidedFlow.steps.find((s) => s.id === guidedFlow.current);
    void initQaBridge(() => ({
      activePackId: pack?.manifest.id ?? null,
      packVersion: pack?.manifest.version ?? null,
      libraryOpen: isLibraryOpen,
      lessonId: lessonChapter?.id ?? null,
      pageId: currentChapter?.id ?? null,
      stepId: activeStep?.id ?? null,
      stepText: activeStep?.body ?? null,
      terminalLines: term.terminal.terminalLines,
      terminalCwd: term.terminal.cwd,
      openTabs: ws.openFiles,
      activeFile,
      activeFileContent: useUiStore.getState().codeBuffers[activeFile] ?? "",
      diagnostics: term.diagnostics ?? [],
      checkpoint: pausedCheckpoint ?? null,
      isTerminalRunning: programRunning,
      executeTerminalCommand: term.terminal.executeTerminalCommand,
      openLibrary: () => packMgr.setIsLibraryOpen(true),
      selectPack: (pId) => handleSelectPack(pId),
      // A file opened through the bridge is opened as a learner opens it from the Files tab, so the step that waits
      // for the entry file to be opened (python_file_opened) sees it.
      openFile: (p) => ws.handleSelectFile(p),
      setBreakpoint: (p, line) => useUiStore.getState().setFileBreakpoints(p, [line]),
      terminalTabs: term.terminal.tabs,
      activeTabIndex: term.terminal.activeTabIndex,
      isTabRunning: term.terminal.isTabRunning,
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the bridge reads ws, guidedFlow and handleSelectPack when called, and they are new objects each render, so listing them would re-register the QA bridge on every render
  }, [
    pack,
    isLibraryOpen,
    currentChapter,
    guidedSteps,
    term.terminal,
    ws.openFiles,
    activeFile,
    term.diagnostics,
    packMgr,
    pausedCheckpoint,
    programRunning,
  ]);

  const col1Style = { flexBasis: `${resizable.col1Width}%`, width: `${resizable.col1Width}%` };
  // A folded help column is a rail of fixed width (index.css, .help-folded), and the middle column takes the rest.
  const col2Width = helpFolded
    ? `calc(${100 - resizable.col1Width}% - 2.25rem)`
    : `${100 - resizable.col1Width - resizable.col3Width}%`;
  const col2Style = { flexBasis: col2Width, width: col2Width };
  const col3Style = helpFolded ? undefined : { flexBasis: `${resizable.col3Width}%`, width: `${resizable.col3Width}%` };
  // Starting a lesson over starts all of it, its question set included (a restarted lesson once completed its
  // question step on its own, from a set answered in an earlier session).
  const [restarts, setRestarts] = useState(0);
  const restartLesson = () => {
    clearQuizSetComplete(quizSetChapterKey);
    setRestarts((n) => n + 1);
    guidedFlow.reset();
  };

  // Fills the mentor's view of where the learner is (learnerRef, declared before useAppMentor).
  useEffect(() => {
    learnerRef.current = () => {
      const step = guidedFlow.steps.find((st) => st.id === guidedFlow.current);
      const onScreen = readerTab === "reader" ? readOnScreen() : {};
      const open = ws.activeFile;
      return {
        chapterId: currentChapter?.id,
        chapterTitle: currentChapter?.title,
        chapterLabel: currentChapter
          ? ((nowLabels.get(currentChapter.id) ?? chapterLabel(currentChapter.id, currentChapter.title)).number ??
            undefined)
          : undefined,
        section: onScreen.section,
        onScreen: onScreen.text,
        stepTitle: step?.title,
        stepText: step?.body,
        // The open file only, and the terminal's latest command: the code the learner is on.
        fileName: open || undefined,
        fileText: open ? useUiStore.getState().codeBuffers[open] : undefined,
        terminal: terminalForMentor(term.terminal.terminalLines),
        // The course number alone ("5.7"); the prompt adds the title itself. A page without a number gives its title.
        labelFor: (id: string) => {
          const c = chapters.find((ch) => ch.id === id);
          return c ? ((nowLabels.get(c.id) ?? chapterLabel(c.id, c.title)).number ?? c.title) : id;
        },
      };
    };
  });
  // The "Stuck?" panel: the last failure explained, book sections, the step's hints, then the mentor (StuckPanel).
  const currentFlowStep = guidedFlow.steps.find((s) => s.current && s.awaiting.length > 0) ?? null;
  const currentEarlier = currentFlowStep ? extractEarlierWork(currentFlowStep.body) : null;
  const currentHints = currentEarlier ? extractHints(currentEarlier.text) : null;
  // The learner's own last working version, when a full test run has passed (src/portfolio/rollback.ts).
  const working = term.workingVersion;
  const workingChapter = working ? chapters.find((c) => c.id === working.lesson) : undefined;
  const rollback = working
    ? {
        when: new Date(working.taken * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }),
        files: working.files.length,
        lesson: workingChapter
          ? (nowLabels.get(workingChapter.id) ?? chapterLabel(workingChapter.id, workingChapter.title)).text
          : working.lesson,
        start: async () => {
          const done = await term.rollBack();
          if (!done) throw new Error("rollback is done in the desktop app");
          const changed = done.report.restored.length + done.report.moved.length > 0;
          return { archive: changed ? done.archive : null };
        },
      }
    : null;
  const stuckPanel = pack ? (
    <StuckPanel
      step={
        currentFlowStep && currentHints
          ? { id: currentFlowStep.id, title: currentFlowStep.title, text: currentHints.text, hints: currentHints.hints }
          : null
      }
      // "Read this" points back, never ahead: pages before this one, which the learner has met and which are open.
      chapters={chapters.slice(0, activeChapterIndex).filter((c) => !locked.has(c.id))}
      currentChapterId={currentChapter?.id}
      labelFor={(c) => (nowLabels.get(c.id) ?? chapterLabel(c.id, c.title)).text}
      explanations={term.errorHelp}
      earlier={(currentEarlier?.work ?? []).flatMap((w) => {
        const chapter = chapters.find((c) => c.id === w.chapterId);
        if (!chapter) return [];
        return [
          {
            path: w.path,
            chapterId: w.chapterId,
            label: (nowLabels.get(chapter.id) ?? chapterLabel(chapter.id, chapter.title)).text,
            done: chapterStatus.completed.has(chapter.id),
          },
        ];
      })}
      onOpenFile={ws.handleSelectFile}
      onReadChapter={mtr.readChapterById}
      rollback={rollback}
      onOpenLine={(file, line) => term.handleSelectLocation(file, line, 1)}
      // The Python pack's debugger runs in every build; lldb is not in the Mac App Store one.
      stepTests={stepTests}
      debuggerAvailable={toolchain?.debugger === "jmdebug/1" || (toolchain?.debugger === "lldb-dap" && !storeBuild)}
      mentorReady={mtr.servingModel !== null}
      onAskMentor={(q) => {
        showHelpTab("mentor");
        mtr.mentor.setChatInput(q);
        focusAfterRender(".chat-input");
      }}
    />
  ) : null;

  // The lesson panel: story, pseudo-code and the requirement checklist above the editor (see LessonPanel).
  // Next, once the lesson is complete: the lesson the learner's gates have opened, and its page.
  const nextLesson =
    workingLessonId && workingLessonId !== lessonChapter?.id
      ? chapters.find((c) => c.id === workingLessonId)
      : undefined;
  const labelOf = (c: { id: string; title: string }) => (nowLabels.get(c.id) ?? chapterLabel(c.id, c.title)).text;
  const goToLessonPage = (id: string) => {
    const index = chapters.findIndex((c) => c.id === id);
    if (index >= 0) setActiveChapterIndex(index);
  };
  // Reading another page: say which lesson this is. Before its page has been opened, the lesson's files are not in
  // the workspace yet (workingLesson.ts), so the way in is its page.
  const lessonAway =
    showLesson && lessonChapter && !onLessonPage && currentChapter
      ? {
          text:
            deliveredLessonId === lessonChapter.id
              ? `You are reading ${labelOf(currentChapter)}. Your lesson is still ${labelOf(lessonChapter)}.`
              : `Your lesson is ${labelOf(lessonChapter)}. It starts when you open its page.`,
          action: deliveredLessonId === lessonChapter.id ? "Back to my lesson" : "Open its page",
          go: () => goToLessonPage(lessonChapter.id),
        }
      : null;
  const lessonPanel = showLesson ? (
    <LessonPanel
      lessonTitle={labelOf(lessonChapter)}
      away={lessonAway}
      steps={guidedFlow.steps}
      awaiting={guidedFlow.awaiting}
      complete={guidedFlow.isComplete}
      toolchain={toolchain}
      programRunning={term.terminal.programRunning}
      onRun={(cmd) => term.terminal.executeTerminalCommand(cmd)}
      onRestart={restartLesson}
      onShowQuestions={() => {
        // The questions are on the lesson's own page.
        if (lessonChapter && !onLessonPage) goToLessonPage(lessonChapter.id);
        setReaderTab("reader");
        // The reader renders on the next frames and restores its own place first; wait for the questions, then go.
        let tries = 0;
        const go = () => {
          const quiz = document.querySelector(".quiz-container");
          if (quiz) quiz.scrollIntoView({ block: "start" });
          else if (tries++ < 30) window.requestAnimationFrame(go);
        };
        window.setTimeout(go, 0);
      }}
      next={
        nextLesson && !locked.has(nextLesson.id)
          ? {
              label: labelOf(nextLesson),
              go: () => {
                setDisplayedLessonId(nextLesson.id);
                goToLessonPage(nextLesson.id);
              },
            }
          : null
      }
    />
  ) : null;

  // The breadcrumb's "Step n of m", counted as the lesson panel counts it.
  const breadcrumb = lessonPosition(guidedFlow.steps, guidedFlow.isComplete);
  // The first-run banner is for a learner who has not finished a lesson yet: once lesson 1, or any lesson (an adopted
  // checkpoint skips lesson 1), is complete, it never shows again, whether or not "Got it" was pressed: it used to show on every launch for a learner who never dismissed it.
  const showWelcome = prefs.showWelcome && chapterStatus.completed.size === 0;
  // The place the resume card names: the working lesson, and its step when that lesson is on screen.
  const resumeChapter = workingLessonId ? chapters.find((c) => c.id === workingLessonId) : undefined;
  const resumeListed = guidedFlow.steps
    .filter((s) => s.main || s.current || s.visited)
    .filter((s) => s.awaiting.length > 0);
  const resumeStep =
    hasLessons && lessonChapter?.id === workingLessonId ? resumeListed.find((s) => s.current) : undefined;
  const resumePlace =
    openedWith?.resume && !openedWith.dismissed && !showWelcome && resumeChapter
      ? {
          lesson: (nowLabels.get(resumeChapter.id) ?? chapterLabel(resumeChapter.id, resumeChapter.title)).text,
          step: resumeStep
            ? { n: resumeListed.indexOf(resumeStep) + 1, of: resumeListed.length, title: resumeStep.title }
            : undefined,
        }
      : null;

  const ideStyle = { flexBasis: `${resizable.ideHeight}%`, height: `${resizable.ideHeight}%` };
  // The file tree is shown in one of three places (either side column when it covers the reading or the chat, and the
  // editor's drawer), always the same.
  const fileTree = (
    <FileTree
      files={workspaceFiles}
      activeFile={ws.activeFile}
      setActiveFile={ws.handleSelectFile}
      isFolderExpanded={ws.isFolderExpanded}
      setIsFolderExpanded={ws.setIsFolderExpanded}
      onCreateFile={ws.createWorkspaceFile}
      onCreateFolder={ws.createWorkspaceDir}
      onRename={ws.renameWorkspaceFile}
      onDelete={ws.deleteWorkspaceFile}
      onRefresh={ws.refreshWorkspaceFiles}
      protectedPaths={term.lessonGatePaths}
    />
  );
  const terminalStyle = { flexBasis: `${100 - resizable.ideHeight}%`, height: `${100 - resizable.ideHeight}%` };

  return (
    <div ref={containerRef} className="app-container">
      <SkipLinks onReveal={helpFold.reveal} />
      {paletteOpen && (
        <CommandPalette
          // The menu bar's actions join the panels and chapters, built from the same table (menu/shortcuts.ts).
          // Mounted only while open, so the handlers are this render's.
          commands={[
            ...panelCommands,
            ...menuPaletteCommands(menuHandlers, platform, {
              storeBuild,
              updater,
              enabled: menuEnabled,
              skip: PALETTE_HAS_OWN,
            }),
            ...chapterCommands,
          ]}
          onClose={() => setPaletteOpen(false)}
        />
      )}
      <TopBar
        device={capabilities.device}
        aiActive={!packHasNoMentor}
        toolbar={
          <Toolbar
            handlers={menuHandlers}
            enabled={menuEnabled}
            checked={menuChecked}
            storeBuild={storeBuild}
            updater={updater}
            platform={platform}
            where={
              pack
                ? {
                    pack: pack.manifest.name,
                    section: lessonChapter?.title ?? currentChapter?.title,
                    step: breadcrumb.of > 0 && !guidedFlow.isComplete ? Math.max(breadcrumb.at, 1) : undefined,
                    steps: breadcrumb.of || undefined,
                  }
                : null
            }
            onWhere={() => menuHandlers["lesson.jump"]?.()}
          />
        }
      />
      {!storeBuild && updater && <UpdateNotice request={updateRequest} />}
      <CrashReportNotice
        onAttach={(report) => {
          setReportCrash(report);
          setReportOpen(true);
        }}
      />
      <RecordsSaveNotice />
      <NetworkFiltersNotice />
      <WorkspaceSaveNotice />
      <RecoveryNotice />
      <WelcomeBanner
        show={showWelcome}
        toolchain={toolchain}
        mentorAvailable={mentorAvailable}
        hasLessons={hasLessons}
        onDismiss={prefs.dismissWelcome}
      />
      {resumePlace && (
        <ResumeCard
          place={resumePlace}
          onGo={() => {
            const index = chapters.findIndex((c) => c.id === workingLessonId);
            if (index >= 0 && index !== activeChapterIndex) setActiveChapterIndex(index);
            setOpenedWith((o) => (o ? { ...o, dismissed: true } : o));
            if (hasLessons) focusLesson();
            else showReaderTab("reader");
          }}
          onDismiss={() => setOpenedWith((o) => (o ? { ...o, dismissed: true } : o))}
        />
      )}
      {(packMgr.isLibraryOpen || (packState.status === "none" && packMgr.installedPacks.length > 0)) && (
        <Library
          key={libraryInstallKey}
          startWithInstall={installOnOpen}
          storeBuild={storeBuild}
          paidPacks={paidPacks}
          installedPacks={packMgr.installedPacks}
          currentPackId={pack?.manifest.id ?? null}
          onSelectPack={handleSelectPack}
          onPacksChanged={packMgr.reloadPacks}
          onCloseOpenPack={closePackForRemoval}
          onPackRemoved={handlePackRemoved}
          canClose={packState.status === "ready"}
          onClose={() => packMgr.setIsLibraryOpen(false)}
        />
      )}
      <main className="main-layout" role="main" tabIndex={-1}>
        {/* Column 1 */}
        <section
          className="panel-column"
          style={col1Style}
          aria-label={prefs.readerCovered ? "Workspace explorer file tree panel" : "Learning materials panel"}
        >
          {prefs.readerCovered ? (
            <div className="panel-content">{fileTree}</div>
          ) : (
            <CodeLanguageContext.Provider value={codeLanguage}>
              <ReaderPanel
                chapterStatus={chapterStatus}
                progressChapterId={quizSetChapterKey}
                contentMap={{
                  parts: pack?.manifest.parts,
                  sampleNote: pack?.manifest.sample?.note,
                  onUnlock: storeBuild || !paidPacks ? undefined : () => openLibrary(true),
                  onOpenLibrary: packState.status === "none" ? () => openLibrary(false) : undefined,
                }}
                chapters={chapters}
                activeChapterIndex={activeChapterIndex}
                setActiveChapterIndex={setActiveChapterIndex}
                readerTab={readerTab}
                setReaderTab={setReaderTab}
                onWorkEvent={handleWorkEvent}
                onQuizSetComplete={() => {
                  markQuizSetComplete(quizSetChapterKey);
                  if (onLessonPage) void gf.emitObserved(["quiz_set_complete"]);
                }}
                restarts={restarts}
                lessonNotice={guidedNotice}
                packNotice={packNotice}
                contentBank={contentBank}
                detourSurface={detourSurface}
                codeMap={
                  toolchain && hasCodeMap(toolchain)
                    ? (visible) => (
                        <CodeMapPanel
                          toolchain={toolchain}
                          visible={visible}
                          onOpen={(file, line) => term.handleSelectLocation(file, line, 1)}
                        />
                      )
                    : undefined
                }
              />
            </CodeLanguageContext.Provider>
          )}
        </section>
        <Divider
          isDragging={resizable.isDragging === "col1"}
          onMouseDown={resizable.startCol1Drag}
          valuenow={resizable.col1Width}
          valuemin={15}
          valuemax={50}
          orientation="vertical"
          label="Divider resizing left panel and center code panel. Press Left or Right arrow to adjust."
          onKeyDown={resizable.handleCol1KeyDown}
        />
        {/* Column 2 */}
        <section className="panel-column middle-column" style={col2Style} aria-label="Workspace column">
          <WorkspaceSurface
            usesFlowLab={packUsesFlowLab}
            mode={workspaceMode}
            setMode={setWorkspaceMode}
            style={ideStyle}
            flowLab={mtr.flowLab}
            editor={
              <>
                <FilesDrawer covered={prefs.readerCovered || prefs.chatCovered} tree={fileTree}>
                  <div style={{ flex: 1, minWidth: 0, height: "100%" }}>
                    <IdePanel
                      activeFile={ws.activeFile}
                      openFiles={ws.openFiles}
                      onSelectFile={ws.handleSelectFile}
                      onFocusEditor={ws.handleEditorFocus}
                      onCloseFile={ws.closeFile}
                      saveState={ws.saveState}
                      onCommitToRecord={term.commitWorkspace}
                      readOnlyPaths={term.lessonGatePaths}
                      theme={prefs.resolvedTheme}
                      style={{ height: "100%" }}
                      diagnostics={term.diagnostics}
                      revealTarget={term.revealTarget}
                      checkpoint={term.terminal.pausedCheckpoint}
                      commitRequest={commitRequest}
                      hasToolchain={!!toolchain}
                    />
                  </div>
                </FilesDrawer>
                {!dbg.debugSessionActive && pyDebugPanel.breakpoints && pyDebugPanel.breakpoints.list.length > 0 && (
                  <div style={{ width: "320px", height: "100%", flexShrink: 0 }}>
                    <BreakpointsPanel breakpoints={pyDebugPanel.breakpoints} />
                  </div>
                )}
                {dbg.debugSessionActive && (
                  <div style={{ width: "320px", height: "100%", flexShrink: 0 }}>
                    <DebugPanel
                      active={dbg.debugSessionActive}
                      onClose={dbg.handleStopDebug}
                      debugStopped={dbg.debugStopped}
                      stackFrames={dbg.stackFrames}
                      scopes={dbg.scopes}
                      variables={dbg.variables}
                      selectedFrameId={dbg.selectedFrameId}
                      onSelectFrame={dbg.handleSelectFrame}
                      onContinue={dbg.handleDebugContinue}
                      onStepOver={dbg.handleDebugStepOver}
                      onStepInto={dbg.handleDebugStepInto}
                      onStepOut={dbg.handleDebugStepOut}
                      onStop={dbg.handleStopDebug}
                      onExpandVariable={dbg.handleExpandVariable}
                      cltMessage={dbg.cltMessage}
                      output={dbg.debugOutput}
                      exitCode={dbg.debugExitCode}
                      {...pyDebugPanel}
                    />
                  </div>
                )}
              </>
            }
          />
          <Divider
            isDragging={resizable.isDragging === "ide"}
            onMouseDown={resizable.startIdeDrag}
            valuenow={resizable.ideHeight}
            valuemin={20}
            valuemax={80}
            orientation="horizontal"
            label="Divider resizing top code editor and bottom terminal. Press Up or Down arrow to adjust."
            onKeyDown={resizable.handleIdeKeyDown}
          />
          <TerminalPanel
            terminalLines={term.terminal.terminalLines}
            terminalInput={term.terminal.terminalInput}
            setTerminalInput={term.terminal.setTerminalInput}
            executeTerminalCommand={term.terminal.executeTerminalCommand}
            clearTerminal={() => term.terminal.clearTerminal([])}
            terminalEndRef={terminalEndRef}
            style={terminalStyle}
            toolchain={toolchain}
            programRunning={term.terminal.programRunning}
            onInterrupt={term.terminal.interruptProgram}
            onEndInput={term.terminal.endProgramInput}
            onSelectLocation={term.handleSelectLocation}
            checkpoint={term.terminal.pausedCheckpoint}
            onContinueCheckpoint={term.terminal.continueCheckpoint}
            onStopCheckpoint={term.terminal.stopCheckpoint}
            cwd={term.terminal.cwd}
            prompt={term.terminal.prompt}
            macReadiness={term.terminal.macReadiness}
            onInstallMacClt={storeBuild ? undefined : term.terminal.installMacClt}
            errorHelp={
              term.errorHelp.length > 0 && (prefs.chatCovered || helpFolded || !stuckPanel) ? (
                <ErrorTranslation
                  translations={term.errorHelp}
                  resolveChapterTitle={mtr.resolveChapterTitle}
                  onReadChapter={mtr.readChapterById}
                  onAskMentor={(t) => {
                    showHelpTab("mentor");
                    mtr.askMentorAboutError(t);
                  }}
                  onDismiss={() => term.setErrorHelp([])}
                />
              ) : null
            }
            tabs={term.terminal.tabs}
            activeTabIndex={term.terminal.activeTabIndex}
            onSelectTab={term.terminal.setActiveTabIndex}
            onAddTab={term.terminal.createTab}
            onCloseTab={term.terminal.closeTab}
            onTabInputChange={term.terminal.onTabInputChange}
            onTabInterrupt={term.terminal.onTabInterrupt}
            onTabEndInput={term.terminal.onTabEndInput}
            onTabHistoryUp={term.terminal.onTabHistoryUp}
            onTabHistoryDown={term.terminal.onTabHistoryDown}
          />
        </section>
        {!helpFolded && (
          <Divider
            isDragging={resizable.isDragging === "col3"}
            onMouseDown={resizable.startCol3Drag}
            valuenow={resizable.col3Width}
            valuemin={15}
            valuemax={50}
            orientation="vertical"
            label="Divider resizing right chat panel and center code panel. Press Left or Right arrow to adjust."
            onKeyDown={resizable.handleCol3KeyDown}
          />
        )}
        {/* Column 3 */}
        <section
          className={`panel-column${helpFolded ? " help-folded" : ""}`}
          style={col3Style}
          aria-label={prefs.chatCovered ? "Workspace explorer file tree panel" : "Help and mentor panel"}
        >
          {prefs.chatCovered ? (
            <div className="panel-content">{fileTree}</div>
          ) : (
            <HelpColumn
              tab={helpTab}
              onTab={showHelpTab}
              folded={helpFolded}
              onToggleFold={helpFold.toggle}
              badge={helpFold.badge}
              shortcut={menuShortcut("view.helpColumn", platform)}
              device={
                mentorAvailable
                  ? !mentorOn.enabled
                    ? "Mentor: off"
                    : mentorStatus
                      ? statusLabel(mentorStatus)
                      : mtr.servingModel
                        ? `Mentor: ${mtr.servingModel}`
                        : "Mentor: not downloaded"
                  : packHasNoMentor
                    ? "No mentor in this edition"
                    : "No mentor on this device"
              }
              onDevice={() => setSettings({})}
              stuck={stuckPanel}
              lesson={
                lessonPanel ? (
                  <>
                    {lessonPanel}
                    <MapFindings
                      findings={mapFindings.findings}
                      frames={mapFindings.frames}
                      sinceGreen={mapFindings.sinceGreen}
                      forChapter={mapFindings.chapterId}
                      chapterId={currentChapter?.id ?? null}
                      onOpen={(file, line) => term.handleSelectLocation(file, line, 1)}
                    />
                    <PostmortemFindings
                      chapterId={currentChapter?.id ?? null}
                      onRun={(command) => term.terminal.executeTerminalCommand(command)}
                      onOpen={(file, line) => term.handleSelectLocation(file, line, 1)}
                    />
                    {stuckPanel}
                  </>
                ) : null
              }
              // No mentor where no model runs (the floor device tier): not even its download offer.
              mentor={
                mentorAvailable ? (
                  <MentorPanel
                    enabled={mentorOn.enabled}
                    onTurnOn={() => mentorOn.setEnabled(true)}
                    servingModel={mtr.servingModel}
                    status={mentorStatus}
                    onRestartMentor={() => void invoke("mentor_restart").catch(() => undefined)}
                    // Navigate to the chapter that grounded an answer. Reuses the same two setters the
                    // command palette uses, so "go to a chapter" has one implementation rather than two
                    // that can drift.
                    onOpenSource={(chId) => {
                      const idx = chapters.findIndex((c) => c.id === chId);
                      if (idx >= 0) {
                        setActiveChapterIndex(idx);
                        setReaderTab("reader");
                      }
                    }}
                    // The in-chat "no model available" offer opens the same downloader the removed startup
                    // popup used — reset to a clean state so a prior dismissed/failed run doesn't reopen
                    // mid-progress.
                    onDownloadModel={() => {
                      mtr.setDownloadModelFile(null);
                      mtr.setDownloadError(null);
                      mtr.setDownloadComplete(false);
                      mtr.setShowDownloaderPrompt(true);
                    }}
                    tutorNoun={pack?.manifest.tutor?.tutorNoun ?? tutorScope?.tutorNoun}
                    chatMessages={mtr.mentor.chatMessages}
                    chatInput={mtr.mentor.chatInput}
                    setChatInput={mtr.mentor.setChatInput}
                    isRagMode={mtr.mentor.isRagMode}
                    setIsRagMode={mtr.mentor.setIsRagMode}
                    chatLoading={mtr.mentor.chatLoading}
                    pendingGrounding={mtr.mentor.pendingGrounding}
                    pendingWords={mtr.mentor.pendingWords}
                    handleChatSend={mtr.mentor.handleChatSend}
                    lockedCapabilities={capabilities.locked}
                    showFullChatTooltip={prefs.showFullChatTooltip}
                    setShowFullChatTooltip={prefs.setShowFullChatTooltip}
                    chatEndRef={chatEndRef}
                  />
                ) : null
              }
            />
          )}
        </section>
      </main>
      {settings && (
        <SettingsModal
          onClose={() => setSettings(null)}
          focus={settings.focus}
          theme={prefs.theme}
          setTheme={prefs.setTheme}
          fontSize={prefs.fontSize}
          setFontSize={prefs.setFontSize}
          readingFont={prefs.readingFont}
          setReadingFont={prefs.setReadingFont}
          codeFont={prefs.codeFont}
          setCodeFont={prefs.setCodeFont}
          textWeight={prefs.textWeight}
          setTextWeight={prefs.setTextWeight}
          reducedMotion={prefs.reducedMotion}
          setReducedMotion={prefs.setReducedMotion}
          storyMode={storyMode}
          setStoryMode={setStoryMode}
          servingModel={mtr.servingModel}
          isRagMode={mtr.mentor.isRagMode}
          setIsRagMode={mtr.mentor.setIsRagMode}
          // The same downloader the mentor panel's offer opens, from a clean state.
          onDownloadModel={() => {
            setSettings(null);
            mtr.setDownloadModelFile(null);
            mtr.setDownloadError(null);
            mtr.setDownloadComplete(false);
            mtr.setShowDownloaderPrompt(true);
          }}
          mentorAvailable={mentorAvailable}
          mentorEnabled={mentorOn.enabled}
          setMentorEnabled={mentorOn.setEnabled}
          packHasNoMentor={packHasNoMentor}
          onDeleteData={() => {
            setSettings(null);
            prefs.setShowDeleteModal(true);
          }}
          workOffline={offline.workOffline}
          setWorkOffline={offline.setWorkOffline}
          workOfflineSaveError={offline.saveError}
          onViewCrashReports={() => {
            setSettings(null);
            setReportOpen(true);
          }}
          mentorOverride={
            mentorOverride
              ? {
                  name:
                    MENTOR_MODELS.find((m) => m.file === mentorOverride.model_file)?.name ?? mentorOverride.model_file,
                  tokensPerSecond: mentorOverride.tokens_per_second,
                }
              : null
          }
          onUndoOverride={() => {
            invoke("clear_mentor_override")
              .then(mentorChoiceChanged)
              .catch(() => undefined);
          }}
        />
      )}
      {prefs.showSetup && (
        <SetupScreen
          theme={prefs.theme}
          setTheme={prefs.setTheme}
          fontSize={prefs.fontSize}
          setFontSize={prefs.setFontSize}
          mentor={packHasNoMentor ? "edition-none" : mentorAvailable ? "available" : "device-none"}
          model={deviceModel}
          status={mentorStatus}
          isDownloading={mtr.isDownloading}
          downloadPercent={mtr.downloadProgress?.percentage ?? null}
          downloadComplete={mtr.downloadComplete}
          downloadError={mtr.downloadError}
          // The same downloader the mentor panel's offer uses, started from a clean state and only by this button.
          onDownload={() => {
            mtr.setDownloadModelFile(null);
            mtr.setDownloadError(null);
            mtr.setDownloadComplete(false);
            mtr.handleStartDownload();
          }}
          hasLessons={hasLessons}
          mentorOn={mentorOn.enabled}
          onTurnOnMentor={() => mentorOn.setEnabled(true)}
          onFinish={(startLesson) => {
            prefs.finishSetup();
            // The lesson heading for "Start the first lesson"; otherwise the control that had focus, or the main region.
            if (startLesson) showHelpTab("lesson");
            focusAfterSetupClose(startLesson);
          }}
        />
      )}
      {recordOpen && <PracticeRecordModal onClose={() => setRecordOpen(false)} hasLessons={hasLessons} />}
      {checkAiOpen && <CheckAiTextModal onClose={() => setCheckAiOpen(false)} />}
      {uninstallOpen && <UninstallModal onClose={() => setUninstallOpen(false)} />}
      {aboutOpen && <AboutModal onClose={() => setAboutOpen(false)} />}
      {mentorTestOpen && (
        <MentorTestModal
          onClose={() => setMentorTestOpen(false)}
          // The model goes through the same downloader as the mentor's own, with its size and the free-disk check.
          onDownload={(file) => {
            mtr.setDownloadModelFile(file);
            mtr.setDownloadError(null);
            mtr.setDownloadComplete(false);
            mtr.setShowDownloaderPrompt(true);
          }}
          downloaderOpen={mtr.showDownloaderPrompt}
          onChoiceChanged={mentorChoiceChanged}
        />
      )}
      {reportOpen && (
        <ReportProblemModal
          context={{ pack: pack?.manifest, chapterId: currentChapter?.id, tier: capabilities.tier, storeBuild }}
          crashReport={reportCrash}
          onClose={() => {
            setReportOpen(false);
            setReportCrash(null);
          }}
        />
      )}
      {shortcutsOpen && (
        <KeyboardShortcutsModal
          groups={shortcutGroups(currentPlatform(), undefined, { storeBuild, updater })}
          onClose={() => setShortcutsOpen(false)}
        />
      )}
      {conceptMapOpen && pack?.concepts && (
        <ConceptMapModal
          // Progress is read as the dialog opens: completion from the lesson and quiz records, reading
          // time from the reader's pacing record, both under the pack-scoped chapter key. The acts come
          // from the pack's parts, the same content map the jump list is grouped by.
          groups={conceptMap(pack.concepts, chapters, pack.manifest.parts, {
            completed: completedChapterIds(
              pack.manifest.id,
              undefined,
              undefined,
              new Set(pack.worklists.teachable ?? []),
            ),
            readSeconds: (id) => getChapterPacing(progressChapterKey(pack, id)).totalActiveSeconds,
          })}
          onOpenLesson={(i) => {
            setConceptMapOpen(false);
            setActiveChapterIndex(i);
            showReaderTab("reader");
          }}
          onClose={() => setConceptMapOpen(false)}
        />
      )}
      <DeleteDataModal
        show={prefs.showDeleteModal}
        onClose={() => prefs.setShowDeleteModal(false)}
        onConfirmPurge={prefs.deleteAllData}
      />
      <ModelDownloaderModal
        show={mtr.showDownloaderPrompt}
        downloadComplete={mtr.downloadComplete}
        isDownloading={mtr.isDownloading}
        downloadProgress={mtr.downloadProgress}
        downloadError={mtr.downloadError}
        onDecline={() => mtr.setShowDownloaderPrompt(false)}
        onStartDownload={mtr.handleStartDownload}
        onCancelDownload={mtr.handleCancelDownload}
        eta={mtr.downloadEta}
        note={mtr.downloadNote}
        testModel={mtr.downloadModelFile ? (MENTOR_MODELS.find((m) => m.file === mtr.downloadModelFile) ?? null) : null}
      />
    </div>
  );
}
