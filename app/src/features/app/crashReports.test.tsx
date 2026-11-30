// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { mount, violations } from "../../a11y/axeRender";
import { invoke } from "@tauri-apps/api/core";
import { CrashReportNotice } from "./CrashReportNotice";
import { ReportProblemModal } from "./ReportProblemModal";
import { DeleteDataDialog } from "./DeleteDataModal";
import { describeThrown, installWindowCrashReporting, reportTime, type CrashReportFile } from "./crashReports";
import fsRs from "../../../src-tauri/src/workspace/fs.rs?raw";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: vi.fn(async () => "0.9.0") }));

const REPORT: CrashReportFile = {
  name: "crash-20261029-224107-123.txt",
  text: "Journeyman crash report\nWritten: 2026-10-29 22:41:07 UTC\n\nMessage:\nindex out of bounds\n",
};
const OLDER: CrashReportFile = { name: "crash-20261020-080000-001.txt", text: "Journeyman crash report\nolder\n" };

/** The backend as these tests need it: one report offered after a crash, and the two on disk. */
function backend(offer: CrashReportFile | null) {
  vi.mocked(invoke).mockImplementation(async (cmd) => {
    if (cmd === "crash_report_offer") return offer;
    if (cmd === "crash_reports_list") return [REPORT, OLDER];
    return null;
  });
}

const flush = () => act(async () => {});

beforeEach(() => backend(REPORT));
afterEach(() => {
  vi.mocked(invoke).mockReset();
  document.body.innerHTML = "";
});

describe("the offer after a crash", () => {
  it("is a status notice that says nothing was sent, with two labelled answers", async () => {
    const { container, unmount } = await mount(<CrashReportNotice onAttach={() => {}} />);
    await flush();
    const notice = container.querySelector('[data-qa="crash-report-notice"]')!;
    expect(notice.getAttribute("role")).toBe("status");
    expect(notice.textContent).toContain("wrote a crash report on this computer. Nothing was sent.");
    expect([...notice.querySelectorAll("button")].map((b) => b.textContent)).toEqual([
      "Add to Report a Problem",
      "Not now",
    ]);
    expect(await violations(container)).toEqual([]);
    await unmount();
  });

  it("not now: is answered and gone, and the report is not attached or deleted", async () => {
    const onAttach = vi.fn();
    const { container, unmount } = await mount(<CrashReportNotice onAttach={onAttach} />);
    await flush();
    await act(async () => [...container.querySelectorAll("button")].find((b) => b.textContent === "Not now")!.click());
    expect(container.querySelector('[data-qa="crash-report-notice"]')).toBeNull();
    expect(invoke).toHaveBeenCalledWith("crash_report_answered");
    expect(invoke).not.toHaveBeenCalledWith("crash_reports_delete", expect.anything());
    expect(onAttach).not.toHaveBeenCalled();
    await unmount();
  });

  it("yes: hands the report to Report a Problem", async () => {
    const onAttach = vi.fn();
    const { container, unmount } = await mount(<CrashReportNotice onAttach={onAttach} />);
    await flush();
    await act(async () =>
      [...container.querySelectorAll("button")].find((b) => b.textContent === "Add to Report a Problem")!.click(),
    );
    expect(onAttach).toHaveBeenCalledWith(REPORT);
    expect(invoke).toHaveBeenCalledWith("crash_report_answered");
    await unmount();
  });

  it("is not shown when no new report was left", async () => {
    backend(null);
    const { container, unmount } = await mount(<CrashReportNotice onAttach={() => {}} />);
    await flush();
    expect(container.innerHTML).toBe("");
    await unmount();
  });
});

describe("crash reports in Report a Problem", () => {
  it("shows the added report in full, to read before sending, and lists every report", async () => {
    const { container, unmount } = await mount(
      <ReportProblemModal context={{}} onClose={() => {}} crashReport={REPORT} />,
    );
    await flush();
    const added = container.querySelector('[data-qa="report-crash"]')!;
    expect(added.textContent).toBe(REPORT.text);
    expect(added.getAttribute("aria-label")).toBe("Crash report from 2026-10-29 22:41:07 UTC");
    expect(container.querySelector(".report-steps")!.textContent).toContain(REPORT.name);
    const list = container.querySelector('[data-qa="report-crashes"]')!;
    expect(list.querySelectorAll("li")).toHaveLength(2);
    expect(list.textContent).toContain("(added to this report)");
    expect(
      list.querySelector('button[aria-label="Add the crash report from 2026-10-20 08:00:00 UTC to this report"]'),
    ).not.toBeNull();
    expect(container.textContent).toContain("Journeyman sends nothing on its own");
    expect(container.textContent).toContain("With Network connection unchecked");
    expect(await violations(container)).toEqual([]);
    await unmount();
  });

  it("deletes one report, and focus goes to the list's heading", async () => {
    const { container, unmount } = await mount(<ReportProblemModal context={{}} onClose={() => {}} />);
    await flush();
    const del = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Delete the crash report from 2026-10-20 08:00:00 UTC"]',
    )!;
    await act(async () => del.click());
    expect(invoke).toHaveBeenCalledWith("crash_reports_delete", { name: OLDER.name });
    expect(container.querySelectorAll('[data-qa="report-crashes"] li')).toHaveLength(1);
    expect(document.activeElement?.id).toBe("report-crashes-heading");
    await act(async () =>
      [...container.querySelectorAll("button")].find((b) => b.textContent === "Delete all crash reports")!.click(),
    );
    expect(invoke).toHaveBeenCalledWith("crash_reports_delete", { name: null });
    expect(container.querySelector('[data-qa="report-crashes"]')!.textContent).toContain("There are none.");
    await unmount();
  });
});

describe("the window's unhandled errors", () => {
  it("are handed to Rust to write, and only inside the desktop app", () => {
    const target = new EventTarget();
    installWindowCrashReporting(target as unknown as Window);
    target.dispatchEvent(Object.assign(new Event("error"), { error: new TypeError("x is undefined") }));
    expect(invoke).not.toHaveBeenCalledWith("record_window_crash", expect.anything());
    (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
    try {
      target.dispatchEvent(Object.assign(new Event("error"), { error: new TypeError("x is undefined") }));
      target.dispatchEvent(Object.assign(new Event("unhandledrejection"), { reason: "no answer" }));
      expect(invoke).toHaveBeenCalledWith(
        "record_window_crash",
        expect.objectContaining({ kind: "error", message: "TypeError: x is undefined" }),
      );
      expect(invoke).toHaveBeenCalledWith("record_window_crash", {
        kind: "rejection",
        message: "no answer",
        stack: null,
      });
    } finally {
      delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    }
  });

  it("are described by name, message and stack, whatever was thrown", () => {
    const e = new RangeError("too far");
    expect(describeThrown(e)).toEqual({ message: "RangeError: too far", stack: e.stack });
    expect(describeThrown({ code: 1 })).toEqual({ message: "[object Object]", stack: null });
    expect(reportTime("crash-20261029-224107-123.txt")).toBe("2026-10-29 22:41:07 UTC");
  });
});

describe("Delete My Data", () => {
  it("says it deletes the crash reports, and the Rust delete path removes their folder", () => {
    const html = renderToStaticMarkup(
      <DeleteDataDialog show onClose={() => {}} onConfirmPurge={() => {}} dataFolder={null} />,
    );
    expect(html).toContain("the crash reports");
    expect(fsRs).toMatch(/fn remove_learner_data[\s\S]*crate::crash::DIR/);
  });
});
