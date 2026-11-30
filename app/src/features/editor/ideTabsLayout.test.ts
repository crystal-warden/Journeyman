import { describe, it, expect } from "vitest";
import css from "../../index.css?raw";

const declarations = (selector: string): string => {
  const at = css.indexOf(`\n${selector} {`);
  expect(at, `${selector} rule`).toBeGreaterThan(-1);
  return css.slice(at, css.indexOf("}", at));
};

// With many tabs open the tab list used to overflow its shrunken box and paint over "Close others".
describe("the editor tab strip with many tabs open", () => {
  it("scrolls the tab list inside its own box and keeps the Close others button out of it", () => {
    expect(declarations(".ide-tablist")).toMatch(/min-width:\s*0/);
    expect(declarations(".ide-tablist")).toMatch(/overflow-x:\s*auto/);
    expect(declarations(".ide-tabs")).toMatch(/overflow:\s*hidden/);
    expect(declarations(".ide-tab-close-others")).toMatch(/flex-shrink:\s*0/);
  });
});
