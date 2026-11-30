// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { act, createRef } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { mount } from "./axeRender";
import { DeleteDataModal } from "../features/app/DeleteDataModal";
import { FileDeleteDialog } from "../features/files/FileDeleteDialog";
import { MentorPanel } from "../features/mentor/MentorPanel";
import { WelcomeBanner } from "../features/app/WelcomeBanner";
import { PackInstallModal } from "../features/library/PackInstallModal";
import { TerminalPanel } from "../features/terminal/TerminalPanel";
import { ModelDownloaderModal } from "../features/app/ModelDownloaderModal";
import { TopBar } from "../components/TopBar";
import { Library } from "../features/library/Library";
import { LessonPanel } from "../features/now/LessonPanel";
import { stepsFor } from "../flows/guidedFlow";
import type { KernelGraph } from "../flows/kernelClient";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));

const noop = () => {};

/**
 * The accessible name a screen reader computes for a control, for the cases these components use:
 * `aria-label` when present, else the control's text without anything hidden from assistive
 * technology, else (for a form control) the text of its label.
 */
function accessibleName(el: Element): string {
  const label = el.getAttribute("aria-label");
  if (label !== null) return label.trim();
  if (el instanceof HTMLInputElement) {
    const viaFor = el.id ? el.ownerDocument.querySelector(`label[for="${el.id}"]`) : null;
    const wrapping = el.closest("label");
    return ((viaFor ?? wrapping)?.textContent ?? "").replace(/\s+/g, " ").trim();
  }
  const copy = el.cloneNode(true) as Element;
  copy.querySelectorAll('[aria-hidden="true"]').forEach((n) => n.remove());
  return (copy.textContent ?? "").replace(/\s+/g, " ").trim();
}

function visibleText(el: Element): string {
  return (el.textContent ?? "").replace(/\s+/g, " ").trim();
}

function buttonByText(root: HTMLElement, text: string): HTMLElement {
  const found = [...root.querySelectorAll("button")].find((b) => visibleText(b) === text);
  expect(found, `a button showing "${text}"`).toBeTruthy();
  return found!;
}

/** WCAG 2.5.3: the name contains the visible label, and starts with it, so a voice user can say what they see. */
function expectLabelInName(el: Element, visible: string) {
  expect(accessibleName(el).toLowerCase().startsWith(visible.toLowerCase())).toBe(true);
}

describe("each control's accessible name starts with its visible label (WCAG 2.5.3)", () => {
  it("names the purge button by what it says", async () => {
    const { container, unmount } = await mount(<DeleteDataModal show onClose={noop} onConfirmPurge={noop} />);
    expectLabelInName(buttonByText(container, "Delete My Data"), "Delete My Data");
    await unmount();
  });

  it("names the file Delete button Delete, then the file", async () => {
    const { container, unmount } = await mount(
      <FileDeleteDialog
        deletingNode={{ path: "src/main.py", isFolder: false }}
        deleteError={null}
        cancelDeleteRef={createRef()}
        onCancel={noop}
        onConfirmDelete={async () => {}}
      />,
    );
    const del = buttonByText(container, "Delete");
    expectLabelInName(del, "Delete");
    expect(accessibleName(del)).toBe("Delete src/main.py");
    await unmount();
  });

  it("names the RAG checkbox by its label", async () => {
    const { container, unmount } = await mount(
      <MentorPanel
        chatMessages={[]}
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
    const box = container.querySelector('input[type="checkbox"]')!;
    expect(box).toBeTruthy();
    expect(accessibleName(box)).toBe("Answer from the course reading");
    await unmount();
  });

  it("names Got it by what it says, then what it dismisses", async () => {
    const { container, unmount } = await mount(<WelcomeBanner show toolchain={null} onDismiss={noop} />);
    const got = buttonByText(container, "Got it");
    expectLabelInName(got, "Got it");
    expect(accessibleName(got)).toBe("Got it, dismiss the getting-started note");
    await unmount();
  });

  it("names the pack file chooser and Clear logs by what they say", async () => {
    const install = await mount(<PackInstallModal isOpen onClose={noop} onInstalled={noop} />);
    expect(accessibleName(buttonByText(install.container, "Choose a pack file…"))).toBe("Choose a pack file…");
    await install.unmount();
    const term = await mount(<TerminalPanel terminalLines={["$ python main.py"]} />);
    expect(accessibleName(buttonByText(term.container, "Clear logs"))).toBe("Clear logs");
    await term.unmount();
  });
});

describe("messages are announced, through regions present before the text arrives", () => {
  it("Install Pack's error goes into an alert and its progress into a polite status", async () => {
    const { container, unmount } = await mount(<PackInstallModal isOpen onClose={noop} onInstalled={noop} />);
    const alert = container.querySelector('[role="alert"]')!;
    const status = container.querySelector('[role="status"]')!;
    expect(alert, "the alert region is mounted while empty").toBeTruthy();
    expect(status, "the status region is mounted while empty").toBeTruthy();
    expect(status.getAttribute("aria-live")).toBe("polite");
    expect(visibleText(alert)).toBe("");
    // Install with no file chosen: the error appears inside the region that was already there.
    await act(async () => buttonByText(container, "Verify & Install Pack").click());
    expect(container.querySelector('[role="alert"]')).toBe(alert);
    expect(visibleText(alert)).toBe("Please select or specify a .jmpack file path.");
    await unmount();
  });

  it("the model download's error goes into an alert that was mounted before it", async () => {
    const props = {
      show: true,
      downloadComplete: false,
      isDownloading: false,
      downloadProgress: null,
      onDecline: noop,
      onStartDownload: noop,
    };
    const { container, rerender, unmount } = await mount(<ModelDownloaderModal {...props} downloadError={null} />);
    const alert = container.querySelector('[role="alert"]')!;
    expect(alert).toBeTruthy();
    expect(visibleText(alert)).toBe("");
    await rerender(<ModelDownloaderModal {...props} downloadError="disk full" />);
    expect(container.querySelector('[role="alert"]')).toBe(alert);
    expect(visibleText(alert)).toContain("disk full");
    // The note, likewise, lands in a polite status region that is always there.
    const status = [...container.querySelectorAll('[role="status"]')].find(
      (n) => n.getAttribute("aria-live") === "polite",
    );
    expect(status).toBeTruthy();
    await unmount();
  });
});

describe("the model download dialog is modal like the others", () => {
  it("declares aria-modal and takes focus through the shared dialog hook", async () => {
    const { container, unmount } = await mount(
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
    const dialog = container.querySelector('[role="dialog"]')!;
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(dialog.contains(document.activeElement)).toBe(true);
    await unmount();
  });
});

describe("the AI-disclosure chip is read as the full disclosure", () => {
  it("shows AI, and carries the full wording as its name on an image role (never an aria-label on a role-less span)", () => {
    const html = renderToStaticMarkup(<TopBar />);
    const badge = html.match(/<span class="badge badge-ai"[^>]*>([^<]*)<\/span>/);
    expect(badge, "the chip renders").not.toBeNull();
    expect(badge![0]).toContain('role="img"');
    expect(badge![0]).toContain('aria-label="AI-Disclosure Active"');
    expect(badge![0]).toContain('title="AI-Disclosure Active"');
    expect(badge![1].trim()).toBe("AI");
  });
});

describe("a run chip is named by its command", () => {
  const on = (target: string, eventName: string) => ({
    target,
    condition: `on event ${eventName}`,
    isEvent: true,
    eventName,
    isError: false,
    isDeterministic: false,
  });
  const graph: KernelGraph = {
    name: "lesson",
    start: "brief",
    nodes: {
      brief: {
        instruction: "**Run it**\n\nRun `python3 triage.py` in the terminal.",
        edges: [on("complete", "python_run_succeeded")],
      },
      complete: { instruction: "Done.", edges: [] },
    },
  };

  it("hides the ▶ glyph from assistive technology", async () => {
    const { container, unmount } = await mount(
      <LessonPanel
        lessonTitle="1.1 Nights"
        steps={stepsFor(graph, "brief", ["brief"])}
        awaiting={[]}
        complete={false}
        toolchain={{ kind: "python", binary: "python3" }}
        programRunning={false}
        onRun={noop}
        onShowQuestions={noop}
        onRestart={noop}
        next={null}
      />,
    );
    const chip = container.querySelector('[data-qa="now-run"]')!;
    expect(chip, "the step's command renders as a run chip").toBeTruthy();
    expect(visibleText(chip)).toContain("▶");
    expect(accessibleName(chip)).toBe("python3 triage.py");
    await unmount();
  });
});

describe("headings give the window an outline", () => {
  it("the top bar holds the window's one h1", () => {
    const html = renderToStaticMarkup(<TopBar />);
    expect(html.match(/<h1\b/g)).toHaveLength(1);
    expect(html).toMatch(/<h1 class="app-title">Journeyman<\/h1>/);
  });

  it("the Library is titled by an h2 above its pack cards' h3", async () => {
    const { container, unmount } = await mount(
      <Library
        installedPacks={[
          { id: "python", name: "Python", version: "1.0.0", description: "Learn Python.", lessons: 3, chapters: 1 },
        ]}
        currentPackId="python"
        onSelectPack={noop}
        onClose={noop}
      />,
    );
    const headings = [...container.querySelectorAll("h1, h2, h3, h4, h5, h6")].map(
      (h) => `${h.tagName}:${visibleText(h)}`,
    );
    expect(headings.indexOf("H2:Library")).toBeGreaterThanOrEqual(0);
    expect(headings.indexOf("H2:Library")).toBeLessThan(headings.indexOf("H3:Python"));
    await unmount();
  });

  it("the lesson title is a heading holding its toggle, not a heading inside a button", async () => {
    const { container, unmount } = await mount(
      <LessonPanel
        lessonTitle="1.1 Nights"
        steps={[]}
        awaiting={[]}
        complete={false}
        toolchain={null}
        programRunning={false}
        onRun={noop}
        onShowQuestions={noop}
        onRestart={noop}
        next={null}
      />,
    );
    const toggle = container.querySelector('[data-qa="lesson-toggle"]')!;
    expect(toggle.parentElement?.tagName).toBe("H2");
    expect(visibleText(toggle.parentElement!)).toContain("1.1 Nights");
    expect(container.querySelector("button h1, button h2, button h3, button h4, button h5, button h6")).toBeNull();
    await unmount();
  });
});
