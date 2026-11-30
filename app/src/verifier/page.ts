/**
 * The verifier page (verify-practice-record.html), which is also the readable report a learner sends.
 *
 * Opened empty, it waits for a record to be dropped on it. Opened as a report (a record embedded by the app's
 * export, embed.ts), it checks that record at once and shows the verdict above the report. Built by
 * scripts/build_verifier.mjs into one HTML file with this script inlined: it opens from disk in any modern
 * browser, makes no network request, and holds no key.
 */
import { checkPracticeRecord, type RecordCheck } from "./checkRecord";
import { buildReport } from "./report";

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  text?: string,
  className?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function listSection(title: string, items: string[]): HTMLElement {
  const sec = el("section");
  sec.append(el("h3", title));
  const list = el("ul");
  for (const d of items) list.append(el("li", d));
  sec.append(list);
  return sec;
}

function saveRecord(check: RecordCheck): void {
  const blob = new Blob([JSON.stringify(check.record, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "journeyman-practice-record.json";
  a.click();
  URL.revokeObjectURL(url);
}

/** The readable report of a record that verified: totals, work by who saw it, chapters, and the chain head. */
function reportSections(check: RecordCheck): HTMLElement[] {
  const r = buildReport(check.record!);
  const out: HTMLElement[] = [];

  const totals = el("section", undefined, "report");
  totals.append(el("h2", "Practice record"));
  totals.append(el("p", `${r.sessions} session(s), ${r.hours} h of recorded practice. Exported ${r.generatedAt}.`));
  totals.append(el("p", r.statement));
  out.push(totals);

  if (r.work.length) {
    const work = el("section");
    work.append(el("h3", "Work recorded"));
    for (const g of r.work) {
      work.append(el("p", g.title, "group"));
      const list = el("ul");
      for (const it of g.items) list.append(el("li", `${it.count} ${it.label}`));
      work.append(list);
    }
    out.push(work);
  }

  if (r.chapters.length) {
    const ch = el("section");
    ch.append(el("h3", "Time by chapter"));
    const table = el("table");
    const head = el("tr");
    const shows = r.chapters.some((c) => c.shows);
    for (const h of ["Chapter", ...(shows ? ["What it shows"] : []), "Hours", "Sessions"]) head.append(el("th", h));
    table.append(head);
    for (const c of r.chapters) {
      const row = el("tr");
      row.append(el("td", c.id));
      if (shows) row.append(el("td", c.shows ?? ""));
      row.append(el("td", c.hours), el("td", String(c.sessions)));
      table.append(row);
    }
    ch.append(table, el("p", r.chapterNote, "note"));
    out.push(ch);
  }

  if (r.countersignatures?.length) {
    out.push(
      listSection(
        "Countersigned by",
        r.countersignatures.map(
          (c) =>
            `${c.signer}, ${c.signedAt.slice(0, 10)}, over the first ${c.count} session(s) of one device's record: "${c.statement}"`,
        ),
      ),
    );
  }

  const end = el("section");
  end.append(el("h3", "About this copy"));
  end.append(el("p", r.disclosure));
  if (r.leftOut)
    end.append(el("p", `The learner left out ${r.leftOut} session(s). This file counts them and does not show them.`));
  if (r.chainHead) end.append(el("p", `Chain head: ${r.chainHead}`, "mono"));
  for (const d of r.devices ?? []) {
    end.append(
      el(
        "p",
        `Device record ${d.lineageId.slice(0, 8)}: ${d.shared} of ${d.total} session(s) shown, root ${d.root}`,
        "mono",
      ),
    );
  }
  out.push(end);
  return out;
}

function render(name: string, check: RecordCheck): void {
  const out = document.getElementById("result")!;
  out.replaceChildren();
  const verdict = el("section", undefined, check.valid ? "verdict ok" : "verdict bad");
  verdict.append(
    el("h2", check.valid ? "This record verifies" : "This record does not verify"),
    el("p", check.verdict),
  );
  verdict.append(el("p", `File: ${name}`, "file"));
  if (check.embedded) {
    // The page that checked the record came with it, so its verdict is only as trustworthy as the page.
    verdict.append(
      el(
        "p",
        "This page checked the record it carries. Whoever made this file could also have changed the page, so for an " +
          "independent check, save the record below and check it with a verifier you obtained yourself " +
          "(verify-practice-record.html or verify_practice_record.mjs from Journeyman).",
        "note",
      ),
    );
  }
  out.append(verdict);
  if (check.valid && check.record) {
    const actions = el("div", undefined, "actions");
    const print = el("button", "Print or save as PDF");
    print.addEventListener("click", () => window.print());
    const save = el("button", "Save the record file (.json)");
    save.addEventListener("click", () => saveRecord(check));
    actions.append(print, save);
    out.append(actions, ...reportSections(check));
  }
  if (check.limits.length) out.append(listSection("What this check does not establish", check.limits));
}

async function take(file: File | undefined): Promise<void> {
  if (!file) return;
  render(file.name, await checkPracticeRecord(await file.text()));
}

function main(): void {
  const input = document.getElementById("file") as HTMLInputElement;
  const drop = document.getElementById("drop")!;
  input.addEventListener("change", () => void take(input.files?.[0]));
  drop.addEventListener("dragover", (e) => {
    e.preventDefault();
    drop.classList.add("over");
  });
  drop.addEventListener("dragleave", () => drop.classList.remove("over"));
  drop.addEventListener("drop", (e) => {
    e.preventDefault();
    drop.classList.remove("over");
    void take(e.dataTransfer?.files?.[0]);
  });
  // A report page: check the record it carries as soon as it opens.
  const carried = document.getElementById("embedded-record")?.textContent?.trim();
  if (carried) {
    document.body.classList.add("has-record");
    // A report reads as the learner's record first; the drop zone below still checks another file.
    document.title = "Practice Record";
    const heading = document.querySelector("h1");
    if (heading) heading.textContent = "Practice Record";
    void checkPracticeRecord(carried).then((check) => render("this page", { ...check, embedded: true }));
  }
}

main();
