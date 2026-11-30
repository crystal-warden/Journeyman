/** The preference-class contract must exist in the stylesheet it targets.
 *
 * This is the gate the first hands-on MVP test showed was missing: React wrote preference state
 * into class names no stylesheet declared, every control was a silent no-op, and the suite stayed
 * green. A class name is a cross-file contract — so test it like one: every class
 * `applyPreferenceClasses` writes must appear as a selector in `index.css`, on the element the
 * module puts it on.
 */
import { describe, expect, test } from "vitest";
import css from "../index.css?raw";
import {
  ROOT_CLASSES,
  BODY_CLASSES,
  READING_FONT_CLASSES,
  CODE_FONT_CLASSES,
  CODE_FONTS,
  applyPreferenceClasses,
} from "./prefClasses";

// The stylesheet must not be empty — a vitest pipeline that returns "" for ?raw imports would make
// every check below vacuously fail-safe-in-the-wrong-direction. This suite already burned once on
// a vacuous gate; assert the precondition.
test("the stylesheet is actually loaded", () => {
  expect(css.length).toBeGreaterThan(1000);
});

describe("every class the app writes exists as a selector in index.css", () => {
  test.each(Object.entries(ROOT_CLASSES))("root class %s -> .%s", (_key, cls) => {
    // Targeted at :root/html or usable as a plain class selector.
    expect(css).toMatch(new RegExp(`(:root|html)?\\.${cls}[\\s{,:.\\[]`));
  });

  test.each(Object.entries(BODY_CLASSES))("body class %s -> body.%s", (_key, cls) => {
    expect(css).toMatch(new RegExp(`body\\.${cls}[\\s{,:.]`));
  });

  test.each(
    [
      ...Object.entries(READING_FONT_CLASSES).map(([k, c]) => [k, c, "--font-sans"]),
      ...Object.entries(CODE_FONT_CLASSES).map(([k, c]) => [k, c, "--font-mono"]),
    ].filter(([, c]) => c),
  )("font choice %s -> body.%s sets %s", (_key, cls, variable) => {
    expect(css).toMatch(new RegExp(`body\\.${cls}\\s*\\{[^}]*${variable}:`));
  });

  test("the gate can fail: a class nobody declares is rejected", () => {
    // Sabotage check — if this "passes", the regexes above prove nothing.
    expect(css).not.toMatch(/\.this-class-does-not-exist[\s{,]/);
  });

  test("font scaling reaches :root — rem-sized text scales from there, not from body", () => {
    // The generic root regex above would also accept a body-scoped selector; this pin would have
    // caught the original defect (scale declared where no rem unit could see it).
    expect(css).toMatch(/:root\.font-scale-large\s*\{[^}]*font-size/);
  });

  test("text scales to 150% and 200% (WCAG 1.4.4), from :root", () => {
    expect(css).toMatch(/:root\.font-scale-larger\s*\{[^}]*font-size:\s*24px/);
    expect(css).toMatch(/:root\.font-scale-largest\s*\{[^}]*font-size:\s*32px/);
  });
});

describe("applyPreferenceClasses writes to the elements the CSS targets", () => {
  /** A classList double: tracks what a real classList.toggle(cls, force) would leave applied. */
  const fakeTarget = () => {
    const on = new Set<string>();
    return {
      on,
      classList: {
        toggle: (cls: string, force: boolean) => (force ? on.add(cls) : on.delete(cls)),
      },
    };
  };

  test("light theme + large font + dyslexia + reduced motion", () => {
    const root = fakeTarget();
    const body = fakeTarget();
    applyPreferenceClasses(
      {
        theme: "light",
        fontSize: "large",
        readingFont: "opendyslexic",
        codeFont: "atkinson-mono",
        textWeight: "theme",
        reducedMotion: true,
      },
      root,
      body,
    );
    expect(root.on.has("light-mode")).toBe(true);
    expect(root.on.has("reduced-motion-active")).toBe(true);
    expect(root.on.has("font-scale-large")).toBe(true);
    expect(body.on.has("reading-font-opendyslexic")).toBe(true);
    expect(body.on.has("code-font-atkinson-mono")).toBe(true);
    expect(body.on.has("font-scale-large")).toBe(true);
    expect(body.on.has("font-scale-normal")).toBe(false);
  });

  test("dark theme + normal font clears the toggles", () => {
    const root = fakeTarget();
    const body = fakeTarget();
    // Start from the opposite state so the clears are observable, not vacuous.
    applyPreferenceClasses(
      {
        theme: "light",
        fontSize: "large",
        readingFont: "opendyslexic",
        codeFont: "atkinson-mono",
        textWeight: "theme",
        reducedMotion: true,
      },
      root,
      body,
    );
    applyPreferenceClasses(
      {
        theme: "dark",
        fontSize: "normal",
        readingFont: "inter",
        codeFont: "jetbrains-mono",
        textWeight: "theme",
        reducedMotion: false,
      },
      root,
      body,
    );
    expect(root.on.has("light-mode")).toBe(false);
    expect(root.on.has("reduced-motion-active")).toBe(false);
    expect(root.on.has("font-scale-large")).toBe(false);
    expect(body.on.has("reading-font-opendyslexic")).toBe(false);
    expect(body.on.has("code-font-atkinson-mono")).toBe(false);
    expect(body.on.has("font-scale-normal")).toBe(true);
    expect(body.on.has("font-scale-large")).toBe(false);
  });

  test("one reading font and one code font at a time; the defaults add no class", () => {
    const body = fakeTarget();
    const base = { theme: "dark", fontSize: "normal", textWeight: "theme", reducedMotion: false } as const;
    applyPreferenceClasses({ ...base, readingFont: "lexend", codeFont: "jetbrains-mono" }, fakeTarget(), body);
    expect([...body.on].filter((c) => c.startsWith("reading-font-"))).toEqual(["reading-font-lexend"]);
    applyPreferenceClasses({ ...base, readingFont: "source-serif", codeFont: "jetbrains-mono" }, fakeTarget(), body);
    expect([...body.on].filter((c) => c.startsWith("reading-font-"))).toEqual(["reading-font-source-serif"]);
    applyPreferenceClasses({ ...base, readingFont: "inter", codeFont: "jetbrains-mono" }, fakeTarget(), body);
    expect([...body.on].filter((c) => /font-(?!scale)/.test(c) && /^(reading|code)-font/.test(c))).toEqual([]);
  });

  test("each code font sets its own body class and the next choice replaces it", () => {
    const body = fakeTarget();
    const base = {
      theme: "dark",
      fontSize: "normal",
      readingFont: "inter",
      textWeight: "theme",
      reducedMotion: false,
    } as const;
    for (const f of ["atkinson-mono", "ibm-plex-mono", "cascadia-mono", "source-code-pro"] as const) {
      applyPreferenceClasses({ ...base, codeFont: f }, fakeTarget(), body);
      expect([...body.on].filter((c) => c.startsWith("code-font-"))).toEqual([`code-font-${f}`]);
    }
    expect(CODE_FONTS).toEqual([
      "jetbrains-mono",
      "atkinson-mono",
      "ibm-plex-mono",
      "cascadia-mono",
      "source-code-pro",
    ]);
  });
});
