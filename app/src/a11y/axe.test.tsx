// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { createRef } from "react";
import { mount, violations } from "./axeRender";
import { SettingsModal } from "../features/app/SettingsModal";
import { Library } from "../features/library/Library";
import { PackInstallModal } from "../features/library/PackInstallModal";
import { ModelDownloaderModal } from "../features/app/ModelDownloaderModal";
import { DeleteDataModal } from "../features/app/DeleteDataModal";
import { UninstallModal } from "../features/app/UninstallModal";
import { AboutModal } from "../features/app/AboutModal";
import { FileDeleteDialog } from "../features/files/FileDeleteDialog";
import { CommandPalette } from "../components/CommandPalette";
import { MentorPanel } from "../features/mentor/MentorPanel";
import { TerminalPanel } from "../features/terminal/TerminalPanel";
import { CodeMapPanel } from "../features/codemap/CodeMapPanel";
import { WelcomeBanner } from "../features/app/WelcomeBanner";
import { TopBar } from "../components/TopBar";
import { PracticeRecordModal } from "../features/practice-record/PracticeRecordModal";
import { LocalBrowser } from "../features/browser/LocalBrowser";
import { useLocalPage } from "../features/browser/localPage";
import { DebugPanel } from "../features/debugger/DebugPanel";
import { FlowLab } from "../features/lesson/FlowLab";
import { Visualizer } from "../components/Visualizer";
import { StuckPanel } from "../features/help/StuckPanel";
import { useLastRun } from "../features/now/lastRun";
import { LessonPanel } from "../features/now/LessonPanel";
import { stepsFor } from "../flows/guidedFlow";
import type { KernelGraph } from "../flows/kernelClient";
import { appendSession } from "../ledger/chain";
import { analyzeFlow } from "../flows/flowRunner";
import { act, type ReactElement } from "react";
import { invoke } from "@tauri-apps/api/core";
import { PackVersions } from "../features/library/PackVersions";
import { CRISIS_REFERRAL } from "../features/mentor/topicGate";
import { aiReminder } from "../features/mentor/useMentor";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
// The routing kernel is WebAssembly the test environment does not load; Flow Lab's run result is supplied instead.
vi.mock("../flows/flowRunner", () => ({ analyzeFlow: vi.fn(async () => null) }));

/** Rendered components, checked by axe-core for the WCAG 2.2 A and AA rules it can judge without layout. */
async function expectClean(element: Parameters<typeof mount>[0], shows: string[] = []) {
  const { container, unmount } = await mount(element);
  // The text that proves the realistic props rendered the parts under test, not an empty state.
  for (const text of shows) expect(container.textContent).toContain(text);
  expect(await violations(container)).toEqual([]);
  await unmount();
}

const noop = () => {};

describe("axe-core on rendered components", () => {
  it("SettingsModal", async () => {
    await expectClean(
      <SettingsModal
        onClose={noop}
        theme="dark"
        setTheme={noop}
        fontSize="normal"
        setFontSize={noop}
        readingFont="inter"
        setReadingFont={noop}
        codeFont="jetbrains-mono"
        setCodeFont={noop}
        textWeight="theme"
        setTextWeight={noop}
        reducedMotion={false}
        setReducedMotion={noop}
        storyMode="full"
        setStoryMode={noop}
        servingModel={null}
        isRagMode={false}
        setIsRagMode={noop}
        onDownloadModel={noop}
        onDeleteData={noop}
      />,
    );
  });

  it("Library", async () => {
    await expectClean(
      <Library
        installedPacks={[
          { id: "python", name: "Python", version: "1.0.0", description: "Learn Python.", lessons: 3, chapters: 1 },
        ]}
        currentPackId="python"
        onSelectPack={noop}
        onClose={noop}
      />,
    );
  });

  it("PackInstallModal", async () => {
    await expectClean(<PackInstallModal isOpen onClose={noop} onInstalled={noop} />);
  });

  it("ModelDownloaderModal", async () => {
    await expectClean(
      <ModelDownloaderModal
        show
        downloadComplete={false}
        isDownloading={false}
        downloadProgress={null}
        downloadError={null}
        onDecline={noop}
        onStartDownload={noop}
      />,
    );
  });

  it("DeleteDataModal", async () => {
    await expectClean(<DeleteDataModal show onClose={noop} onConfirmPurge={noop} />);
  });

  it("UninstallModal", async () => {
    await expectClean(<UninstallModal onClose={noop} os="mac" />, [
      "Uninstalling Journeyman",
      "Delete the application data",
    ]);
  });

  it("AboutModal", async () => {
    await expectClean(<AboutModal onClose={noop} />, ["About Journeyman", "Read the privacy notice"]);
  });

  it("FileDeleteDialog", async () => {
    await expectClean(
      <FileDeleteDialog
        deletingNode={{ path: "main.py", isFolder: false }}
        deleteError={null}
        cancelDeleteRef={createRef()}
        onCancel={noop}
        onConfirmDelete={async () => {}}
      />,
    );
  });

  it("CommandPalette", async () => {
    await expectClean(
      <CommandPalette commands={[{ id: "a", title: "Open settings", run: noop }] as never} onClose={noop} />,
    );
  });

  it("MentorPanel", async () => {
    await expectClean(
      <MentorPanel
        chatMessages={[
          { id: "1", sender: "user", text: "What is a list?", timestamp: "10:00" },
          { id: "2", sender: "mentor", text: "A list holds items in order.", timestamp: "10:01" },
        ]}
        chatInput=""
        setChatInput={noop}
        isRagMode={false}
        setIsRagMode={noop}
        chatLoading={false}
        handleChatSend={noop}
        showFullChatTooltip={false}
        setShowFullChatTooltip={noop}
        chatEndRef={createRef()}
        lockedCapabilities={[]}
      />,
    );
  });

  it("TerminalPanel", async () => {
    await expectClean(<TerminalPanel terminalLines={["$ python main.py", "hello", "3 passed"]} />);
  });

  it("WelcomeBanner", async () => {
    await expectClean(
      <WelcomeBanner show toolchain={{ kind: "python", binary: "python3" }} mentorAvailable onDismiss={noop} />,
    );
  });

  it("TopBar", async () => {
    await expectClean(<TopBar aiActive />);
  });

  it("CodeMapPanel", async () => {
    await expectClean(<CodeMapPanel toolchain={{ commands: [{ name: "codemap" }] } as never} visible onOpen={noop} />);
  });
});

/** Lets the panel's own async loading (the ledger's hashes, a store update) land before axe looks. */
async function settle() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 30));
  });
}

async function expectSettledClean(element: ReactElement, shows: string[] = []) {
  const { container, unmount } = await mount(element);
  await settle();
  for (const text of shows) expect(container.textContent).toContain(text);
  expect(await violations(container)).toEqual([]);
  await unmount();
}

/** The reader's tab list, so a tab panel's aria-labelledby names a tab that is there, as in the window. */
function ReaderTabs({ selected, children }: { selected: "browser"; children: ReactElement }) {
  return (
    <>
      <div role="tablist" aria-label="Reader">
        <button
          role="tab"
          id="tab-browser"
          aria-selected={selected === "browser"}
          aria-controls="browser-content-panel"
        >
          Browser
        </button>
      </div>
      {children}
    </>
  );
}

const python = {
  kind: "python",
  binary: "python3",
  commands: [{ name: "run", program: "python3", aliases: ["python"] }],
} as never;

const on = (target: string, eventName: string) => ({
  target,
  condition: `on event ${eventName}`,
  isEvent: true,
  eventName,
  isError: false,
  isDeterministic: false,
});
const lessonGraph: KernelGraph = {
  name: "lesson",
  start: "brief",
  nodes: {
    brief: {
      instruction: [
        "**Total the week**",
        "",
        "Dana's desk counts defect units per night, and the weekly report needs one number.",
        "",
        "```pseudo",
        "total = 0",
        "for each night: add its units",
        "```",
        "",
        "Write `total(week)` in `qdesk/totals.py`, then run `python -m unittest gates.test_week`.",
      ].join("\n"),
      edges: [on("complete", "python_test_passed@test_week"), on("read_error", "python_test_failed")],
    },
    read_error: {
      instruction: "**Read the failure**\n\nThe test names the line it stopped on.",
      edges: [on("brief", "python_test_rerun")],
    },
    complete: { instruction: "Done. Try `python desk.py` to see the report.", edges: [] },
  },
};

describe("axe-core on the panels around the lesson and the reader", () => {
  it("Practice Record, with a recorded session", async () => {
    localStorage.clear();
    await appendSession({
      started: Date.parse("2026-10-25T09:00:00Z"),
      ended: Date.parse("2026-10-25T09:40:00Z"),
      chapterId: "tut-04",
      flowHash: "a".repeat(64),
      events: [
        { kind: "compile_ok", t: Date.parse("2026-10-25T09:10:00Z"), chapterId: "tut-04" },
        { kind: "quiz_graded", t: Date.parse("2026-10-25T09:30:00Z"), chapterId: "tut-04", detail: "4/5" },
      ],
    });
    await expectSettledClean(<PracticeRecordModal onClose={() => {}} />, [
      "Recorded so far",
      "compile ok",
      "quiz graded",
    ]);
    localStorage.clear();
  });

  it("Browser tab, before and after a page opens", async () => {
    await expectClean(
      <ReaderTabs selected="browser">
        <LocalBrowser visible />
      </ReaderTabs>,
      ["Pages your programs serve on this computer open here."],
    );
    useLocalPage.getState().open("http://127.0.0.1:7880/");
    await expectClean(
      <ReaderTabs selected="browser">
        <LocalBrowser visible />
      </ReaderTabs>,
    );
  });

  it("Debugger panel, paused at a breakpoint", async () => {
    await expectClean(
      <DebugPanel
        active
        debugStopped={{ thread_id: 1, reason: "breakpoint", file: "qdesk/report.py", line: 4 }}
        stackFrames={[
          { id: 1, name: "tally", file: "qdesk/report.py", line: 4 },
          { id: 2, name: "<module>", file: "desk.py", line: 9 },
        ]}
        scopes={[]}
        variables={[
          { name: "units", value: "[2, 3]", type: "list", variables_reference: 5 },
          { name: "n", value: "2", type: "int", variables_reference: 0 },
        ]}
        selectedFrameId={1}
        onSelectFrame={noop}
        onContinue={noop}
        onStepOver={noop}
        onStepInto={noop}
        onStepOut={noop}
        onStop={noop}
        onExpandVariable={async () => []}
        onMapFrame={noop}
      />,
      ["Call Stack", "tally", "units"],
    );
  });

  it("Flow Lab, before and after a run, which it announces", async () => {
    await expectClean(<FlowLab onEvent={noop} />, ["Run flow"]);
    vi.mocked(analyzeFlow).mockResolvedValueOnce({
      valid: true,
      nodeCount: 3,
      portable: true,
      path: ["greet", "triage", "done"],
    } as never);
    const { container, unmount } = await mount(<FlowLab onEvent={noop} />);
    await act(async () => {
      [...container.querySelectorAll("button")].find((b) => b.textContent?.includes("Run flow"))!.click();
    });
    expect(container.querySelector('[role="status"]')?.textContent).toContain("Valid — 3 steps");
    expect(await violations(container)).toEqual([]);
    await unmount();
  });

  it("concept visualizations: an ownership timeline and a flow graph", async () => {
    await expectClean(
      <Visualizer
        raw={[
          {
            kind: "ownership_timeline",
            title: "A move",
            code: ["fn main() {", '  let s1 = String::from("h");', "  let s2 = s1;", "}"],
            bindings: [
              { name: "s1", role: "owner", from: 2, lastUse: 3, scopeEnd: 3, moved: 3 },
              { name: "s2", role: "owner", from: 3, lastUse: 3, scopeEnd: 4 },
            ],
            error: { line: 3, message: "borrow of moved value: `s1`" },
            caption: "s1 gives its string to s2.",
          },
          {
            kind: "flow_graph",
            title: "Defect disposition",
            nodes: [
              { id: "intake", label: "Intake", role: "start" },
              { id: "inspect", label: "Inspect" },
              { id: "return", label: "Return to vendor", role: "terminal" },
              { id: "accept", label: "Accept", role: "terminal" },
            ],
            edges: [
              { from: "intake", to: "inspect", tier: "deterministic" },
              { from: "inspect", to: "return", condition: "when defect rate > 2%", tier: "deterministic" },
              { from: "inspect", to: "accept", condition: "otherwise", tier: "semantic" },
            ],
            caption: "Each lot is inspected, then returned or accepted.",
          },
        ]}
      />,
      ["A move", "Defect disposition", "Return to vendor"],
    );
  });

  it("Stuck? panel, after a failed run, with hints, an explanation and earlier work", async () => {
    useLastRun.getState().record({
      chapterId: "tut-04",
      command: "python -m unittest gates.test_week",
      success: false,
      advanced: [],
      failure: {
        failedTests: ["test_week"],
        errorLine: "TypeError: unsupported operand type(s) for +: 'int' and 'str'",
        excerpt: [
          "Traceback (most recent call last):",
          '  File "qdesk/totals.py", line 12, in total',
          "TypeError: unsupported operand type(s) for +: 'int' and 'str'",
        ],
      },
      blame: { file: "qdesk/totals.py", line: 12 },
    });
    await expectClean(
      <StuckPanel
        step={{
          id: "write",
          title: "Total the week",
          text: "Add up the week's units.",
          hints: ["Each night has a units field.", "sum() takes a generator."],
        }}
        chapters={[
          {
            id: "tut-04",
            title: "Lists and loops",
            content: "<h1>Lists and loops</h1><p>A for loop adds up units, one night at a time.</p>",
          },
        ]}
        currentChapterId="tut-04"
        labelFor={(c) => `4 ${c.title}`}
        explanations={[
          {
            code: "TypeError",
            title: "Mixed types",
            plain: "Python cannot add a number and text.",
            fix: "Turn the text into a number with int().",
            chapterId: "tut-04",
            at: 0,
          },
        ]}
        onReadChapter={noop}
        earlier={[{ path: "qdesk/nights.py", label: "3.2 Nights", done: true, chapterId: "tut-03" }]}
        onOpenFile={noop}
        rollback={{
          when: "25 Oct 2026, 10:15",
          lesson: "3.4 Totals",
          files: 3,
          start: async () => ({ archive: null }),
        }}
        onOpenLine={noop}
        debuggerAvailable
        mentorReady
        onAskMentor={noop}
      />,
      ["TypeError", "Mixed types", "Roll back to your last working version"],
    );
  });

  it("lesson panel, on a step and once complete", async () => {
    const props = {
      lessonTitle: "4.1 Totals",
      awaiting: ["python_test_passed@test_week"],
      toolchain: python,
      programRunning: false,
      onRun: noop,
      onShowQuestions: noop,
      onRestart: noop,
    };
    await expectClean(
      <LessonPanel {...props} steps={stepsFor(lessonGraph, "brief", ["brief"])} complete={false} next={null} />,
      ["Total the week", "python -m unittest gates.test_week"],
    );
    await expectClean(
      <LessonPanel
        {...props}
        steps={stepsFor(lessonGraph, "complete", ["brief", "complete"])}
        complete
        next={{ label: "4.2 Averages", go: noop }}
      />,
      ["Lesson complete.", "python desk.py", "Next: 4.2 Averages"],
    );
  });

  it("a pack's update and go-back controls, asked and then confirming", async () => {
    vi.mocked(invoke).mockImplementation(async (cmd) => (cmd === "previous_pack_version" ? "0.9.0" : null));
    const { container, unmount } = await mount(
      <PackVersions pack={{ id: "python", name: "Python", version: "1.0.0" }} onChanged={noop} />,
    );
    expect(container.textContent).toContain("Go back to version 0.9.0");
    expect(await violations(container)).toEqual([]);
    await act(async () => container.querySelector<HTMLButtonElement>('[data-qa="rollback-python"]')!.click());
    expect(container.querySelector('[role="group"]')?.getAttribute("aria-label")).toBe("Go back to version 0.9.0");
    expect(await violations(container)).toEqual([]);
    await unmount();
    vi.mocked(invoke).mockImplementation(async () => null);
  });

  it("the mentor panel with the hourly reminder and the crisis referral in the conversation", async () => {
    await expectClean(
      <MentorPanel
        chatMessages={[
          { id: "1", sender: "user", text: "I want to talk about something hard", timestamp: "10:00" },
          {
            id: "m-2",
            sender: "mentor",
            text: CRISIS_REFERRAL,
            citation: "ob.safety_guardrail",
            refused: true,
            timestamp: "10:01",
          },
          aiReminder(Date.now()),
          { id: "m-3", sender: "mentor", text: "A list holds items in order.", timestamp: "10:02" },
        ]}
        chatInput=""
        setChatInput={noop}
        isRagMode
        setIsRagMode={noop}
        chatLoading={false}
        handleChatSend={noop}
        showFullChatTooltip={false}
        setShowFullChatTooltip={noop}
        chatEndRef={createRef()}
        lockedCapabilities={[]}
      />,
      ["988", "Reminder: I am an AI"],
    );
  });
});
