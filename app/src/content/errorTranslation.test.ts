import { describe, it, expect } from "vitest";
import { parseErrorMap, translateErrors } from "./errorTranslation";

const RAW = {
  E0382: {
    title: "Value used after move",
    plain: "You used a value after it moved.",
    fix: "Borrow or clone it.",
    chapterId: "ch04-01-what-is-ownership",
  },
  E0502: {
    title: "Mutable while borrowed immutable",
    plain: "One &mut xor many &.",
    fix: "Finish the shared borrow first.",
    chapterId: "ch04-02-references-and-borrowing",
  },
};

describe("parseErrorMap — the shell validates the pack's error map", () => {
  it("keeps well-formed entries and injects the code", () => {
    const map = parseErrorMap(RAW);
    expect(Object.keys(map)).toEqual(["E0382", "E0502"]);
    expect(map.E0382.code).toBe("E0382");
    expect(map.E0382.chapterId).toBe("ch04-01-what-is-ownership");
  });

  it("drops malformed entries (missing fields, wrong types) and junk input", () => {
    const map = parseErrorMap({
      E0001: { title: "x" }, // missing plain/fix
      E0002: { title: "t", plain: "p", fix: "f" }, // ok
      E0003: "nope",
    });
    expect(Object.keys(map)).toEqual(["E0002"]);
    expect(parseErrorMap(null)).toEqual({});
    expect(parseErrorMap("x")).toEqual({});
  });
});

describe("translateErrors — find the pack's known errors in a toolchain's stderr", () => {
  const map = parseErrorMap(RAW);

  it("matches by code and returns the explanation", () => {
    const stderr = "error[E0382]: borrow of moved value: `s1`\n --> src/main.rs:4:20";
    const out = translateErrors(stderr, map);
    expect(out).toHaveLength(1);
    expect(out[0].code).toBe("E0382");
    expect(out[0].title).toBe("Value used after move");
  });

  it("orders multiple hits by first appearance and caps at the limit", () => {
    const stderr = "error[E0502]: cannot borrow ...\nlater also error[E0382]: moved ...";
    const out = translateErrors(stderr, map, 2);
    expect(out.map((t) => t.code)).toEqual(["E0502", "E0382"]);
    expect(translateErrors(stderr, map, 1)).toHaveLength(1);
  });

  it("returns nothing for a clean or unknown-error stderr", () => {
    expect(translateErrors("", map)).toEqual([]);
    expect(translateErrors("error[E9999]: mystery", map)).toEqual([]);
  });

  it("can match a `match` substring for a codeless diagnostic", () => {
    const m = parseErrorMap({
      LINK: { title: "Linker failed", plain: "p", fix: "f", match: "error: linking with" },
    });
    expect(translateErrors("error: linking with `cc` failed", m)[0].code).toBe("LINK");
  });
});
