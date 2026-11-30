import { useState, useEffect, useMemo, useRef, createElement } from "react";
import { etaSeconds, formatEta, trimSamples, type ProgressSample } from "./downloadEta";
import { useMentor } from "../../hooks/useMentor";
import { FlowLab } from "../../components/FlowLab";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import type { LoadedPack } from "../../content/packLoader";
import type { TutorScope } from "../../safety/mentorScope";
import type { LearnerContext } from "../mentor/learnerContext";
import type { Chapter, ChatMessage } from "../../types";
import type { ErrorTranslation as ErrorTranslationT } from "../../content/errorTranslation";
import { mentorModel } from "../mentor/modelInfo";

const isTauri =
  typeof window !== "undefined" &&
  (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ !== undefined;

interface DownloadProgressPayload {
  downloaded: number;
  total: number;
  percentage: number;
}

/**
 * The mentor's first message, in the panel before the learner types anything: it says first that this is an AI, so the
 * notice comes before the first interaction rather than as a reply to it (EU AI Act Art. 50(1) and (5)). The "AI-generated" badge on every answer and the header's
 * AI-disclosure badge keep it in view after that. No persona: the mentor is a tool for the course, not a companion.
 */
export function mentorWelcome(tutorNoun: string): string {
  return (
    `I am an AI, not a person: a language model running on this computer, acting as ${tutorNoun} for this course. ` +
    "I can be wrong, so check what I say against the course text and against what your code actually does. " +
    "I answer with hints and questions rather than finished answers, and nothing you type here leaves your computer."
  );
}

/**
 * The one-time offer when the mentor serves a model an earlier version downloaded (model.rs model_upgrade): the
 * mentor's checks are measured on the current models, so every computer should run the one it gets now.
 */
export function upgradeNotice(oldFile: string): ChatMessage {
  const model = mentorModel();
  return {
    id: "m-init-upgrade",
    sender: "mentor",
    text:
      `This computer's mentor still runs an older model, ${oldFile.replace(/\.gguf$/i, "")}, which an earlier version of Journeyman downloaded. ` +
      `Journeyman's mentor is now built and checked on ${model.name}, so download it (${model.size}) to have the same mentor as every other computer like this one. ` +
      "The older model keeps answering until the download finishes.",
    action: "download-model",
    timestamp: "",
  };
}

export function useAppMentor({
  pack,
  tutorScope,
  chapters,
  locked,
  setActiveChapterIndex,
  setReaderTab,
  emitObserved,
  learnerContext,
}: {
  pack: LoadedPack | null;
  tutorScope: TutorScope | null;
  chapters: Chapter[];
  /** Chapters past the pack's free sample while it is not activated (content/sample.ts). */
  locked?: ReadonlySet<string>;
  setActiveChapterIndex: (idx: number) => void;
  setReaderTab: (tab: "reader") => void;
  emitObserved: (events: readonly string[]) => Promise<void>;
  /** Where the learner is, read when they ask the mentor (learnerContext.ts). */
  learnerContext?: () => LearnerContext | null;
}) {
  // Which model is actually answering — surfaced in the mentor header for transparency. Null in the
  // model-less fallback (the download offer covers that). Read at load and again when a download has put a new model
  // in service (model.rs restart_mentor).
  const [servingModel, setServingModel] = useState<string | null>(null);
  // An outdated model being served (model.rs model_upgrade); null when the right one is served.
  const [upgradeFrom, setUpgradeFrom] = useState<string | null>(null);
  useEffect(() => {
    if (!isTauri) return;
    invoke<string | null>("serving_model")
      .then(setServingModel)
      .catch(() => setServingModel(null));
    invoke<string | null>("model_upgrade")
      .then(setUpgradeFrom)
      .catch(() => undefined);
  }, []);

  // Downloader states
  const [showDownloaderPrompt, setShowDownloaderPrompt] = useState(false);
  // A catalogue model fetched for Test This Computer for the Mentor (model.rs start_model_download), or null for this
  // device's own model.
  const [downloadModelFile, setDownloadModelFile] = useState<string | null>(null);
  const [downloadProgress, setDownloadProgress] = useState<{
    downloaded: number;
    total: number;
    percentage: number;
  } | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [downloadComplete, setDownloadComplete] = useState(false);
  const [isDownloading, setIsDownloading] = useState(false);
  // Recent progress reports, for the time-left estimate (downloadEta.ts), and a note after a cancel.
  const etaSamples = useRef<ProgressSample[]>([]);
  const [downloadEta, setDownloadEta] = useState("");
  const [downloadNote, setDownloadNote] = useState<string | null>(null);

  useEffect(() => {
    if (!isTauri) return;
    // A listener that resolves after cleanup is removed at once (StrictMode runs this effect twice).
    let cancelled = false;
    const offs: (() => void)[] = [];
    const on = <T>(name: string, handler: (e: { payload: T }) => void) =>
      listen<T>(name, handler).then((off) => (cancelled ? off() : offs.push(off)));
    void on<DownloadProgressPayload>("download-progress", (event) => {
      setDownloadProgress(event.payload);
      etaSamples.current = trimSamples([
        ...etaSamples.current,
        { at: Date.now(), downloaded: event.payload.downloaded },
      ]);
      setDownloadEta(formatEta(etaSeconds(etaSamples.current, event.payload.total)));
    });
    void on<void>("download-cancelled", () => {
      setIsDownloading(false);
      setDownloadProgress(null);
      setDownloadEta("");
      etaSamples.current = [];
      setDownloadNote("The download was cancelled and its partial file removed. You can start it again at any time.");
    });
    void on<string>("download-error", (event) => {
      setDownloadError(event.payload);
      setIsDownloading(false);
    });
    void on<void>("download-complete", () => {
      setDownloadComplete(true);
      setIsDownloading(false);
      // The new model is serving now: name it, and take back the offer to replace the old one.
      invoke<string | null>("serving_model")
        .then(setServingModel)
        .catch(() => undefined);
      invoke<string | null>("model_upgrade")
        .then(setUpgradeFrom)
        .catch(() => undefined);
      setTimeout(() => {
        setShowDownloaderPrompt(false);
      }, 3000);
    });
    return () => {
      cancelled = true;
      offs.forEach((off) => off());
    };
  }, []);

  // Outside the desktop app the download is simulated (the browser preview); Cancel stops that simulation the same way.
  const simulated = useRef<ReturnType<typeof setInterval> | null>(null);
  const handleCancelDownload = () => {
    if (isTauri) {
      void invoke("cancel_model_download").catch(() => undefined);
      return;
    }
    if (simulated.current) clearInterval(simulated.current);
    simulated.current = null;
    setIsDownloading(false);
    setDownloadProgress(null);
    setDownloadEta("");
    setDownloadNote("The download was cancelled and its partial file removed. You can start it again at any time.");
  };

  const handleStartDownload = () => {
    setIsDownloading(true);
    setDownloadError(null);
    setDownloadNote(null);
    setDownloadEta("");
    etaSamples.current = [];
    if (isTauri) {
      invoke("start_model_download", { modelFile: downloadModelFile }).catch((err: unknown) => {
        setDownloadError(String(err));
        setIsDownloading(false);
      });
    } else {
      let progress = 0;
      const interval = setInterval(() => {
        progress += 10;
        setDownloadProgress({ downloaded: progress * 190000, total: 1900000 * 10, percentage: progress });
        etaSamples.current = trimSamples([...etaSamples.current, { at: Date.now(), downloaded: progress * 190000 }]);
        setDownloadEta(formatEta(etaSeconds(etaSamples.current, 1900000 * 10)));
        if (progress >= 100) {
          clearInterval(interval);
          simulated.current = null;
          setDownloadComplete(true);
          setIsDownloading(false);
          setTimeout(() => {
            setShowDownloaderPrompt(false);
          }, 3000);
        }
      }, 500);
      simulated.current = interval;
    }
  };

  const initialChatMessages = useMemo<ChatMessage[]>(() => {
    const tutorNoun = pack?.manifest.tutor?.tutorNoun ?? tutorScope?.tutorNoun ?? "a tutor";
    const welcome: ChatMessage = { id: "m-init-1", sender: "mentor", text: mentorWelcome(tutorNoun), timestamp: "" };
    return upgradeFrom ? [welcome, upgradeNotice(upgradeFrom)] : [welcome];
  }, [pack, tutorScope, upgradeFrom]);

  // The mentor's availability is discovered when the mentor is actually used (a chat call either
  // reaches a serving model or it doesn't) — not guessed at startup from the filesystem. A startup
  // probe of `check_model_present` produced false "download me" nags: it only knows about a bundled
  // GGUF in app_data_dir, so a model served from a custom path, an already-running sidecar, or an
  // external endpoint all read as "missing" while the mentor answers fine. The download offer now
  // lives inside the chat window (see useMentor's `modelUnavailable`), surfaced only when a real
  // mentor request finds nothing serving.
  // The mentor searches only the chapters the learner may open: a locked chapter's text stays out of its answers.
  const retrievable = useMemo(
    () => (locked?.size ? chapters.filter((c) => !locked.has(c.id)) : chapters),
    [chapters, locked],
  );
  const mentor = useMentor({
    initialMessages: initialChatMessages,
    chapters: retrievable,
    tutorScope,
    onMentorReplied: () => void emitObserved(["mentor_replied"]),
    learnerContext,
  });

  // Shared error-card actions — read the cited chapter, or hand the error to the mentor. Used by
  // BOTH surfaces the error translator serves: the terminal (compiler errors) and the Flow Lab
  // (PrismPath validation errors). The same seam, two places.
  const resolveChapterTitle = (id: string) => chapters.find((c) => c.id === id)?.title;
  const readChapterById = (id: string) => {
    const idx = chapters.findIndex((c) => c.id === id);
    if (idx >= 0) {
      setActiveChapterIndex(idx);
      setReaderTab("reader");
    }
  };
  const askMentorAboutError = (t: ErrorTranslationT) =>
    mentor.setChatInput(`Explain this error and how to fix it: ${t.code} — ${t.title}.`);

  // The Flow Lab capstone: PrismPath's kernel is native to the shell, so a pack can teach
  // flow-authoring hands-on with no toolchain. A failed flow's validation error runs through the
  // SAME error-translator seam as a compiler error, using the pack's error map. NOT gated by pack
  // id — it's created here and shown only on a chapter whose content bank declares `flow_lab`
  // (the environment-aware model), so any pack could use it. React mounts it only when rendered.
  const flowLab = createElement(FlowLab, {
    onEvent: (e: string) => void emitObserved([e]),
    errorMap: pack?.errorMap,
    resolveChapterTitle,
    onReadChapter: readChapterById,
    onAskMentor: askMentorAboutError,
  });

  // The model answering, read again after the learner's choice of model changed it (mentor_test.rs).
  const refreshServingModel = () => {
    if (!isTauri) return;
    invoke<string | null>("serving_model")
      .then(setServingModel)
      .catch(() => undefined);
  };

  return {
    servingModel,
    refreshServingModel,
    downloadModelFile,
    setDownloadModelFile,
    showDownloaderPrompt,
    setShowDownloaderPrompt,
    downloadProgress,
    downloadError,
    setDownloadError,
    downloadComplete,
    setDownloadComplete,
    isDownloading,
    handleStartDownload,
    handleCancelDownload,
    downloadEta,
    downloadNote,
    mentor,
    resolveChapterTitle,
    readChapterById,
    askMentorAboutError,
    flowLab,
  };
}
