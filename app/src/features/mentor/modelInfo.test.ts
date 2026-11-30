import { describe, expect, it } from "vitest";
import modelRs from "../../../src-tauri/src/mentor/model.rs?raw";
import bundled from "../../../licenses/bundled.json";
import { MENTOR_MODELS, modelByFile, modelByStem } from "./modelInfo";

describe("what the learner is told about the mentor models", () => {
  it("describes exactly the files the app downloads, from the sources it downloads them from", () => {
    const files = [...modelRs.matchAll(/file: "([^"]+)"/g)].map((m) => m[1]);
    expect(MENTOR_MODELS.map((m) => m.file)).toEqual(files);
    for (const m of MENTOR_MODELS) expect(modelRs).toContain(m.source);
  });

  it("says what the catalogue says about each model: its name, maker, license, training data and where the maker documents it", () => {
    const grab = (field: string) =>
      [...modelRs.matchAll(new RegExp(`^\\s+${field}: "([^"]+)"`, "gm"))].map((m) => m[1]);
    const rust = (field: string) => grab(field);
    expect(MENTOR_MODELS.map((m) => m.name)).toEqual(rust("name"));
    expect(MENTOR_MODELS.map((m) => m.license)).toEqual(rust("license"));
    expect(MENTOR_MODELS.map((m) => m.trainingData)).toEqual(rust("training_data"));
    expect(MENTOR_MODELS.map((m) => m.docsUrl)).toEqual(rust("docs_url"));
    // The maker is written the way the window says it, so the catalogue spells it the same (a leading "the" is the window's).
    expect(MENTOR_MODELS.map((m) => m.maker)).toEqual(rust("maker"));
    for (const m of MENTOR_MODELS) {
      expect(m.docsUrl, m.name).toMatch(/^https:\/\/huggingface\.co\//);
      expect(m.docsLabel, m.name).not.toBe("");
      expect(m.trainingData.length, m.name).toBeGreaterThan(40);
    }
  });

  it("lists the three models that passed the mentor evaluation and none that failed it", () => {
    expect(MENTOR_MODELS.map((m) => m.name)).toEqual(["Gemma 4 31B", "OLMo 3 7B Instruct", "Qwen3-4B-Instruct-2507"]);
    for (const m of MENTOR_MODELS) expect(`${m.name} ${m.file} ${m.source}`).not.toMatch(/ministral|smollm/i);
    expect(modelByFile("Olmo-3-7B-Instruct-Q4_K_M.gguf")?.docsLabel).toBe("OLMo's datasets");
    expect(modelByFile("nothing.gguf")).toBeUndefined();
  });

  it("shows each model's license as the text the third-party notices carry, under the license the notices name", () => {
    for (const m of MENTOR_MODELS) {
      const entry = bundled.bundled.find((b) => b.license_texts?.includes(m.licenseFile));
      expect(entry, m.name).toBeDefined();
      expect(entry?.license).toBe(m.license);
      expect(m.licenseText).toContain("Apache License");
      expect(m.licenseText).toContain("TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION");
      expect(m.licenseUrl).toMatch(/^https:\/\//);
    }
  });

  it("finds the served model by its file stem, and none for a file the catalogue does not describe", () => {
    expect(modelByStem("gemma-4-31B_q4_0-it")?.name).toBe("Gemma 4 31B");
    expect(modelByStem("Qwen3-4B-Instruct-2507-Q4_K_M")?.name).toBe("Qwen3-4B-Instruct-2507");
    expect(modelByStem("Olmo-3-7B-Instruct-Q4_K_M")?.name).toBe("OLMo 3 7B Instruct");
    expect(modelByStem("model")).toBeUndefined();
    expect(modelByStem(null)).toBeUndefined();
  });
});
