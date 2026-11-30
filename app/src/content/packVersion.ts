/**
 * Pack versions and the app version a pack requires; the same rules as `pack/version.rs`, so the loader and the
 * installer agree on which copy of a pack is newest.
 *
 * A pack's version is semver with optional build metadata: `0.9.0-alpha+20261017.c7171ba`. Builds of equal semver
 * precedence are ordered by the metadata's leading date, the form the pack build writes, so the later build of one
 * release is the newer pack. A version that does not parse is never newer.
 */

/** The largest number a version may hold. Past it a JavaScript number is no longer exact, so both sides refuse it. */
const MAX_NUMBER = Number.MAX_SAFE_INTEGER;

/** A run of ASCII digits no larger than MAX_NUMBER as a number, else null (a sign, a space or a huge value is not a number here). */
function num(text: string): number | null {
  if (!/^\d+$/.test(text)) return null;
  const n = Number(text);
  return n <= MAX_NUMBER ? n : null;
}

interface Parsed {
  core: [number, number, number];
  pre: string[];
  buildDate: number;
}

function parse(v: string | undefined): Parsed | null {
  if (typeof v !== "string") return null;
  const text = v.trim().replace(/^v+/, "");
  const plus = text.indexOf("+");
  const rest = plus < 0 ? text : text.slice(0, plus);
  const build = plus < 0 ? "" : text.slice(plus + 1);
  const dash = rest.indexOf("-");
  const core = dash < 0 ? rest : rest.slice(0, dash);
  const pre = dash < 0 ? [] : rest.slice(dash + 1).split(".");
  const parts = core.split(".");
  const nums = parts.map(num);
  if (parts.length > 3 || nums.some((n) => n === null)) return null;
  return { core: [nums[0]!, nums[1] ?? 0, nums[2] ?? 0], pre, buildDate: num(build.split(".")[0] ?? "") ?? 0 };
}

function cmp(a: number, b: number): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function comparePre(a: string[], b: string[]): number {
  if (!a.length || !b.length) return a.length === b.length ? 0 : a.length ? -1 : 1;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const [x, y] = [a[i], b[i]];
    const [xn, yn] = [num(x), num(y)];
    const o =
      xn !== null && yn !== null ? cmp(xn, yn) : xn !== null ? -1 : yn !== null ? 1 : x === y ? 0 : x < y ? -1 : 1;
    if (o) return o;
  }
  return cmp(a.length, b.length);
}

/** Order two pack versions: negative, zero or positive; null when either does not parse. */
export function compareVersions(a: string | undefined, b: string | undefined): number | null {
  const [pa, pb] = [parse(a), parse(b)];
  if (!pa || !pb) return null;
  for (let i = 0; i < 3; i++) {
    const o = cmp(pa.core[i], pb.core[i]);
    if (o) return o;
  }
  return comparePre(pa.pre, pb.pre) || cmp(pa.buildDate, pb.buildDate);
}

/** True when `candidate` is a newer pack than `current`. */
export function isNewerVersion(candidate: string | undefined, current: string | undefined): boolean {
  return (compareVersions(candidate, current) ?? 0) > 0;
}

/** Whether this app satisfies a pack's `requires_app` minimum; a requirement that does not parse is not satisfied. */
export function appSatisfies(requiresApp: string | undefined, appVersion: string): boolean {
  const req = requiresApp?.trim();
  if (!req) return true;
  return (compareVersions(appVersion, req) ?? -1) >= 0;
}

/** The sentence a learner reads when their app is too old for a pack (`pack/version.rs` says the same). */
export function tooOldMessage(packName: string, requiresApp: string, appVersion: string): string {
  return `${packName} needs Journeyman ${requiresApp} or newer, and this is ${appVersion}. Update Journeyman, then open the pack again.`;
}
