// A release build carries no checkpoint: a pack's checkpoints are the course's own finished code (portfolio/reference),
// which only a QA build's `portfolio adopt` hands over (2026-10-25, the whole Act III reference sat in the
// installed pack). `vite build` calls this on dist/ unless JOURNEYMAN_QA_CHECKPOINTS=1; the release gate checks it.
import fs from "node:fs";
import path from "node:path";

/** A portfolio index with no checkpoints listed, everything else as it was. */
export function withoutCheckpoints(index) {
  return { ...index, checkpoints: {} };
}

/** True when a portfolio index lists any checkpoint. */
export function listsCheckpoints(index) {
  return Boolean(index && index.checkpoints && Object.keys(index.checkpoints).length > 0);
}

/** Remove every placed pack's checkpoint files from `distDir` and empty its checkpoint list. Returns the packs changed. */
export function stripCheckpoints(distDir) {
  const packs = path.join(distDir, "packs");
  const changed = [];
  if (!fs.existsSync(packs)) return changed;
  for (const id of fs.readdirSync(packs)) {
    const portfolio = path.join(packs, id, "portfolio");
    const indexPath = path.join(portfolio, "index.json");
    if (!fs.existsSync(indexPath)) continue;
    const index = JSON.parse(fs.readFileSync(indexPath, "utf8"));
    const hadFiles = fs.existsSync(path.join(portfolio, "reference"));
    const hadList = listsCheckpoints(index);
    if (!hadFiles && !hadList) continue;
    fs.rmSync(path.join(portfolio, "reference"), { recursive: true, force: true });
    fs.writeFileSync(indexPath, JSON.stringify(withoutCheckpoints(index), null, 1) + "\n");
    changed.push(id);
  }
  return changed;
}

/** Problems with a release dist/: checkpoint files or listed checkpoints still present. */
export function checkpointProblems(distDir) {
  const packs = path.join(distDir, "packs");
  const problems = [];
  if (!fs.existsSync(packs)) return problems;
  for (const id of fs.readdirSync(packs)) {
    const portfolio = path.join(packs, id, "portfolio");
    if (fs.existsSync(path.join(portfolio, "reference"))) problems.push(`${id}: portfolio/reference is present`);
    const indexPath = path.join(portfolio, "index.json");
    if (fs.existsSync(indexPath)) {
      const index = JSON.parse(fs.readFileSync(indexPath, "utf8"));
      if (listsCheckpoints(index)) problems.push(`${id}: checkpoints are listed`);
    }
  }
  return problems;
}
