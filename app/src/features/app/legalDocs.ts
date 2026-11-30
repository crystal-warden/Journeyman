import licenseText from "../../../../LICENSE?raw";
import privacyNotice from "../../content/legal/privacy.md?raw";
import aiNotice from "../../content/legal/ai.md?raw";

/** The company, named as its notices name it. */
export const PUBLISHER = "Crystal Warden Supply Chain Labs LLC, doing business as Crystal Warden Labs";

/** The third-party notices, generated at build time and bundled as a resource. Read only when the learner opens them. */
const loadThirdPartyNotices = async (): Promise<string> =>
  (await import("../../../src-tauri/THIRD_PARTY_NOTICES.txt?raw")).default;

export type Doc = {
  id: string;
  title: string;
  summary: string;
  body: () => Promise<{ text: string; markdown: boolean }>;
};

export const DOCS: readonly Doc[] = [
  {
    id: "licence",
    title: "Licence",
    summary:
      "The terms Journeyman itself is under. The content packs and the third-party components below are licensed separately.",
    body: async () => ({ text: licenseText, markdown: false }),
  },
  {
    id: "third-party",
    title: "Third-party notices",
    summary:
      "Every third-party component Journeyman ships, with its licence text: the libraries it is built from, the programs it bundles and the models it can download.",
    body: async () => ({ text: await loadThirdPartyNotices(), markdown: false }),
  },
  {
    id: "privacy",
    title: "Privacy notice",
    summary: "What stays on your computer and the few times the app goes online.",
    body: async () => ({ text: privacyNotice, markdown: true }),
  },
  {
    id: "ai",
    title: "AI notice",
    summary: "What the mentor is, what it must not be used for and how its text is marked.",
    body: async () => ({ text: aiNotice, markdown: true }),
  },
];
