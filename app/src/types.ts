/**
 * Where a grounded mentor answer came from — enough to LET THE LEARNER GO AND CHECK.
 *
 * Kept separate from `ChatMessage.citation`, which carries a *policy* citation when the safety guard
 * refuses something. Those are different kinds of reference and must not be conflated: one points at
 * a chapter the learner can read, the other at a rule that stopped an exchange.
 */
export interface CitedSource {
  /** Chapter id, so the reader can navigate to exactly the chapter that grounded the answer. */
  chapterId: string;
  title: string;
  /** The "Chapter > Section" path of the matched chunk — section-grained attribution, so a learner
   *  (and a defect report) can see WHICH part of the chapter the answer rests on. */
  section?: string;
  /** The retrieved passage, when the semantic tier supplied one — shown so the learner can see
   *  precisely which text the answer rests on, not just which chapter. */
  excerpt?: string;
}

export interface ChatMessage {
  id: string;
  sender: "user" | "mentor";
  text: string;
  /** A POLICY citation, set when the safety guard refuses. Not a book reference. */
  citation?: string;
  /** The book passage that grounded this answer, when RAG mode was on. */
  source?: CitedSource;
  /**
   * A follow-up action this message offers the learner. `"download-model"` renders a button that
   * opens the local-model downloader — surfaced only when a mentor request found nothing serving, so
   * the offer is driven by real unavailability (the call failed to connect) rather than a startup
   * filesystem guess that a model at a custom path or an already-running sidecar would fool.
   * `"restart-mentor"` renders "Try again", offered when the model is on disk and its server stopped.
   */
  action?: "download-model" | "restart-mentor";
  timestamp: string;
  /** The app refused the question this answers (the guard or the topic gate): the exchange never goes to the model. */
  refused?: boolean;
  /** When the message joined the chat, in epoch milliseconds (recentTurns leaves out older exchanges). */
  sentAt?: number;
  /** A mentor answer's signed provenance: its machine-readable AI marking (features/mentor/aiMarking.ts). */
  provenance?: import("./features/mentor/aiMarking").AiProvenance;
}

export interface GuidedStep {
  id: string;
  title: string;
  desc: string;
  completed: boolean;
  /** Where the learner is relative to this step. Drives the badge. */
  status?: "done" | "active" | "todo";
}

export interface Chapter {
  id: string;
  title: string;
  content: string;
}

export interface QuizQuestion {
  question: string;
  correct: string;
  distractors: string[];
  difficulty?: string;
  /** Why the correct answer is right, shown once the learner has answered. Optional. */
  explain?: string;
  /** One line per distractor, aligned with `distractors`: why that option is wrong, shown when it was the one chosen. */
  distractor_why?: string[];
  domain_tags?: string[];
}

export interface ExerciseItem {
  prompt: string;
  expected_outcome: string;
  reference_solution: string;
  domain_tags?: string[];
}

export interface FlashcardItem {
  term?: string;
  definition?: string;
  front?: string;
  back?: string;
  facet_type?: string;
  domain_tags?: string[];
}

export interface PitfallItem {
  mistake?: string;
  common_mistake?: string;
  why?: string;
  why_it_happens?: string;
  fix?: string;
  how_to_fix?: string;
  domain_tags?: string[];
}

export interface WorkedExampleItem {
  title?: string;
  scenario?: string;
  code?: string;
  code_snippet?: string;
  explanation?: string;
  domain_tags?: string[];
}

export interface ContentBankEntry {
  title?: string;
  /**
   * The chapter's curriculum kind, set by the pack: "Concept" (you completed the concept questions),
   * "Lab" (you authored or ran the real thing), or "Verification" (you ran a checking command). The
   * wording is deliberately observation-based — Journeyman records what happened, not mastery. Shown as
   * a reader badge so a completion sets the right expectation: completing a quiz about anchoring is not
   * the same as having anchored evidence. Any string; the shell renders it verbatim.
   */
  label?: string;
  quizzes?: QuizQuestion[];
  exercises?: ExerciseItem[];
  hints?: string[];
  flashcards?: FlashcardItem[];
  pitfalls?: PitfallItem[];
  worked_examples?: WorkedExampleItem[];
  /** A short prose summary of the chapter. Every shipped pack writes one string. */
  summary?: string;
  /**
   * Pack-declared visualizations for this chapter (the visualizer seam). Kept `unknown` on purpose:
   * it is untrusted pack DATA, validated by `parseVisualizations` (content/visualization.ts) at
   * render time rather than trusted to match a type. See components/Visualizer.tsx.
   */
  visualizations?: unknown;
  /**
   * A chapter's content-bank entry IS its declared "environment" — the interactive components the
   * shell surfaces for it. Most are presence-based (quizzes/flashcards/pitfalls/worked_examples/
   * visualizations render iff the chapter ships them). `flow_lab` is the boolean form: the chapter
   * opts into the hands-on Flow Lab (PrismPath's kernel, native to the shell). This is why the shell
   * needs no hardcoded pack id — a chapter, of ANY pack, declares the components it uses.
   */
  flow_lab?: boolean;
}

export type ReaderTab = "reader" | "browser" | "codemap";
/** The theme the learner chose: System follows the system's light or dark setting (a11y/systemTheme.ts). */
export type Theme =
  | "system"
  | "dark"
  | "light"
  | "high-contrast"
  | "basalt"
  | "aurora"
  | "nightshade"
  | "pastel-prism"
  | "tessera"
  | "nishiki";
/** The palette on screen. */
export type ResolvedTheme =
  "dark" | "light" | "high-contrast" | "basalt" | "aurora" | "nightshade" | "pastel-prism" | "tessera" | "nishiki";
/** Text size: actual, then about 112%, 150% and 200% (WCAG 1.4.4 asks for 200%). */
export type FontSize = "normal" | "large" | "larger" | "largest";
export type DragDirection = "col1" | "col3" | "ide" | null;

/** Work kinds the app can OBSERVE and report to the practice ledger. */
export type LedgerWorkKind =
  "compile_ok" | "compile_failed" | "quiz_graded" | "exercise_passed" | "flow_step" | "workspace_commit";
