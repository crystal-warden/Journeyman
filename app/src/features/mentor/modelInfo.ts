import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import gemmaLicense from "../../../licenses/texts/gemma-4-31b-it-LICENSE.txt?raw";
import olmoLicense from "../../../licenses/texts/olmo-3-7b-instruct-LICENSE.txt?raw";
import qwenLicense from "../../../licenses/texts/qwen3-4b-instruct-2507-LICENSE.txt?raw";

/**
 * The mentor models, as the learner is told about them: what each is, who made it, under what license, where it comes
 * from and how big the download is. Which one a device gets is chosen in Rust (src-tauri/src/mentor/model.rs, by the
 * device's graphics memory); a test holds these descriptions to that file, so the words cannot drift from what is
 * downloaded, and another holds the license texts to licenses/bundled.json, so the terms the window shows are the ones
 * the notices carry. More than one model can be offered on a device (model.rs offered_models_for), so a person with
 * concerns about a model's training data can choose another that passed the mentor evaluation; what each says about its
 * training data, and where its maker documents it, is here too.
 */
export interface MentorModelInfo {
  name: string;
  file: string;
  maker: string;
  license: string;
  /** Where the publisher states the license. */
  licenseUrl: string;
  /** The license text itself, bundled from licenses/texts/ so it reads offline, before anything is downloaded. */
  licenseText: string;
  /** That text's file, as licenses/bundled.json names it. */
  licenseFile: string;
  quantization: string;
  source: string;
  size: string;
  /** What the maker has published about the training data, in one line (model.rs `training_data`). */
  trainingData: string;
  /** The maker's own documentation of it (model.rs `docs_url`). */
  docsUrl: string;
  /** What the link is called. */
  docsLabel: string;
}

export const MENTOR_MODELS: readonly MentorModelInfo[] = [
  {
    name: "Gemma 4 31B",
    file: "gemma-4-31B_q4_0-it.gguf",
    maker: "Google DeepMind",
    license: "Apache-2.0",
    licenseUrl: "https://ai.google.dev/gemma/docs/gemma_4_license",
    licenseText: gemmaLicense,
    licenseFile: "licenses/texts/gemma-4-31b-it-LICENSE.txt",
    quantization: "Q4_0, quantization-aware trained by Google",
    source: "huggingface.co/google/gemma-4-31B-it-qat-q4_0-gguf",
    size: "17.7 GB",
    trainingData:
      "Google's model card describes the data by kind (web documents in over 140 languages, code, mathematics and images, to January 2025) and names no datasets.",
    docsUrl: "https://huggingface.co/google/gemma-4-31B-it",
    docsLabel: "Gemma's model card",
  },
  {
    name: "OLMo 3 7B Instruct",
    file: "Olmo-3-7B-Instruct-Q4_K_M.gguf",
    maker: "the Allen Institute for AI (Ai2)",
    license: "Apache-2.0",
    licenseUrl: "https://huggingface.co/allenai/Olmo-3-7B-Instruct",
    licenseText: olmoLicense,
    licenseFile: "licenses/texts/olmo-3-7b-instruct-LICENSE.txt",
    quantization: "Q4_K_M, converted by LM Studio",
    source: "huggingface.co/lmstudio-community/Olmo-3-7B-Instruct-GGUF",
    size: "4.5 GB",
    trainingData:
      "Fully published. Ai2 releases the data it pretrained on (Dolma 3) and the data it tuned on (Dolci), so anyone can read them.",
    docsUrl: "https://huggingface.co/datasets/allenai/dolma3_mix-6T-1025-7B",
    docsLabel: "OLMo's datasets",
  },
  {
    name: "Qwen3-4B-Instruct-2507",
    file: "Qwen3-4B-Instruct-2507-Q4_K_M.gguf",
    maker: "the Qwen team at Alibaba Cloud",
    license: "Apache-2.0",
    licenseUrl: "https://huggingface.co/Qwen/Qwen3-4B-Instruct-2507/blob/main/LICENSE",
    licenseText: qwenLicense,
    licenseFile: "licenses/texts/qwen3-4b-instruct-2507-LICENSE.txt",
    quantization: "Q4_K_M, quantized by bartowski",
    source: "huggingface.co/bartowski/Qwen_Qwen3-4B-Instruct-2507-GGUF",
    size: "2.5 GB",
    trainingData: "Not published. Alibaba names no datasets, and the model card says nothing about the training data.",
    docsUrl: "https://huggingface.co/Qwen/Qwen3-4B-Instruct-2507",
    docsLabel: "Qwen's model card",
  },
];

/** Until the app answers (and in a browser with no app behind it), the model most devices get. */
const MOST_DEVICES = MENTOR_MODELS[MENTOR_MODELS.length - 1];
let current: MentorModelInfo = MOST_DEVICES;
let asked = false;
const listeners = new Set<() => void>();

function ask() {
  if (asked) return;
  asked = true;
  try {
    invoke<string>("mentor_model_file")
      .then((file) => {
        const found = MENTOR_MODELS.find((m) => m.file === file);
        if (found && found !== current) {
          current = found;
          listeners.forEach((l) => l());
        }
      })
      .catch(() => {});
  } catch {
    /* no app behind this page */
  }
}

/** The model this device downloads, read at the moment of asking (for text built outside a component). */
export function mentorModel(): MentorModelInfo {
  ask();
  return current;
}

/** The model this device downloads, kept current in a component. */
export function useMentorModel(): MentorModelInfo {
  return useSyncExternalStore(
    (onChange) => {
      listeners.add(onChange);
      return () => listeners.delete(onChange);
    },
    mentorModel,
    // A page rendered to a string (the Settings tests) reads the same answer.
    mentorModel,
  );
}

/** Look the device's model up again, after the learner chose another (choose_mentor_model). */
export function refreshMentorModel() {
  asked = false;
  ask();
}

/** The catalogue entry for a model file (the picker's rows). */
export function modelByFile(file: string | null | undefined): MentorModelInfo | undefined {
  return file ? MENTOR_MODELS.find((m) => m.file === file) : undefined;
}

/** The catalogue entry for a served model, named by its file stem (`serving_model`); undefined for a file an earlier
 *  version downloaded or JOURNEYMAN_MODEL_PATH chose. */
export function modelByStem(stem: string | null | undefined): MentorModelInfo | undefined {
  if (!stem) return undefined;
  return MENTOR_MODELS.find((m) => m.file.replace(/\.gguf$/i, "") === stem);
}

/** One sentence of provenance (what, by whom, under what license, from where). */
export function provenanceOf(m: MentorModelInfo): string {
  return (
    `${m.name}, made by ${m.maker} and released under ${m.license}; this copy is ` +
    `${m.quantization}, downloaded from ${m.source} and checked against its published checksum before use.`
  );
}
