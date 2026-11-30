import { describe, it, expect } from "vitest";
import { buildFileTree } from "./fileTreeModel";

describe("buildFileTree", () => {
  it("groups nested paths into folders-first, alphabetical order", () => {
    const tree = buildFileTree([
      "src/main.rs",
      "Cargo.toml",
      "src/garden/vegetables.rs",
      "src/garden.rs",
      "poem.txt",
      "tests/integration.rs",
    ]);
    expect(tree.map((n) => n.path)).toEqual(["src", "tests", "Cargo.toml", "poem.txt"]);
    const src = tree[0];
    expect(src.children?.map((n) => n.path)).toEqual(["src/garden", "src/garden.rs", "src/main.rs"]);
    expect(src.children?.[0].children?.[0].path).toBe("src/garden/vegetables.rs");
  });

  it("files and folders are distinguishable by the children field", () => {
    const [folder, file] = buildFileTree(["a/b.rs", "c.rs"]);
    expect(folder.children).toBeDefined();
    expect(file.children).toBeUndefined();
  });

  it("tolerates empty and degenerate input", () => {
    expect(buildFileTree([])).toEqual([]);
    expect(buildFileTree([""])).toEqual([]);
  });

  it("renders an entry ending in / as an empty folder", () => {
    const tree = buildFileTree(["receive/data/"]);
    expect(tree).toHaveLength(1);
    expect(tree[0].name).toBe("receive");
    expect(tree[0].children).toHaveLength(1);
    const subfolder = tree[0].children![0];
    expect(subfolder.name).toBe("data");
    expect(subfolder.path).toBe("receive/data");
    expect(subfolder.children).toEqual([]);
  });

  it("handles a folder with files plus an empty subfolder", () => {
    const tree = buildFileTree(["src/main.rs", "src/empty_sub/"]);
    expect(tree).toHaveLength(1);
    const src = tree[0];
    expect(src.name).toBe("src");
    expect(src.children?.map((c) => c.name)).toEqual(["empty_sub", "main.rs"]);
    expect(src.children?.[0].children).toEqual([]);
    expect(src.children?.[1].children).toBeUndefined();
  });

  it("renders the more-files marker at the end of the listing", () => {
    const tree = buildFileTree(["b.txt", "a.txt", "… more files not shown"]);
    expect(tree.map((n) => n.name)).toEqual(["a.txt", "b.txt", "… more files not shown"]);
  });
});
