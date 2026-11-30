// The honest, non-blocking toolchain-version check (#34, host-mode posture).
//
// A pack declares the floor its lessons actually need (`manifest.toolchain.min_version` — Rust
// edition-2024 ⇒ "1.85.0"). When the toolchain resolves to the HOST (the content-only SKU, or a
// bundled toolchain that failed to place) we may be handed a cargo older than that floor, which
// would otherwise surface as a baffling compile error. So we WARN, plainly, and never block — the
// learner may still try, and a real error is still theirs to see. A bundled toolchain is the pinned
// version and always clears its own floor, so this is silent there.

/** Pull a bare "1.96.0" out of a `cargo`/`rustc --version` line ("cargo 1.96.0 (hash date)"). */
export function parseToolVersion(line: string): string | null {
  const m = line.match(/\b(\d+)\.(\d+)\.(\d+)\b/);
  return m ? `${m[1]}.${m[2]}.${m[3]}` : null;
}

/** -1 / 0 / 1 comparing dotted numeric versions (major.minor.patch); missing parts count as 0. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map((n) => parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

export interface VersionAdequacy {
  /** True when the resolved toolchain meets the floor — or when we couldn't parse it (no crying wolf). */
  adequate: boolean;
  /** The parsed resolved version, or null if the `--version` line was unparseable/absent. */
  resolved: string | null;
  /** The declared floor. */
  min: string;
}

/**
 * Is the resolved toolchain new enough for the pack's floor? An unparseable/absent version is treated
 * as adequate deliberately: an unexpected `--version` format must not manufacture a scary warning.
 */
export function versionAdequacy(versionLine: string | null | undefined, min: string): VersionAdequacy {
  const resolved = versionLine ? parseToolVersion(versionLine) : null;
  const adequate = !resolved || compareVersions(resolved, min) >= 0;
  return { adequate, resolved, min };
}

/** The honest, non-blocking notice shown when the resolved toolchain is below the floor. Any pack's toolchain can reach it, so it names no language, edition or tool of its own. */
export function versionWarning(a: VersionAdequacy, opts: { binary?: string; sourceUrl?: string } = {}): string {
  const bin = opts.binary ?? "toolchain";
  const where = opts.sourceUrl ? ` Install a newer toolchain from ${opts.sourceUrl}.` : "";
  return (
    `Note: your ${bin} is ${a.resolved}, but this pack's lessons target ${a.min} or newer ` +
    `(they may use features older versions lack). You can still try — some lessons may fail to run.${where}`
  );
}
