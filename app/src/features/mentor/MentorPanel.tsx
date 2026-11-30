import React from "react";
import type { ChatMessage } from "../../types";
import { LockChip } from "../app/LockChip";
import { useMentorModel } from "./modelInfo";
import { aiAttributes, copyMarked } from "./aiMarking";
import { MentorText } from "./MentorText";
import { mentorShownText } from "./mentorMarks";
import { stoppedNotice, type MentorStatus } from "./mentorStatus";

interface MentorPanelProps {
  chatMessages: ChatMessage[];
  chatInput: string;
  setChatInput: (val: string) => void;
  isRagMode: boolean;
  setIsRagMode: (val: boolean) => void;
  chatLoading: boolean;
  /** While the mentor generates, the chapter + passage its answer is being grounded on (RAG on),
   *  shown in the "thinking" indicator so the learner has something to read during the wait. */
  pendingGrounding?: { title: string; section?: string; excerpt?: string } | null;
  /** Words the model has written so far, while it works: progress only, the text shows after the guard. */
  pendingWords?: number | null;
  handleChatSend: () => void;
  showFullChatTooltip: boolean;
  setShowFullChatTooltip: React.Dispatch<React.SetStateAction<boolean>>;
  chatEndRef: React.RefObject<HTMLDivElement | null>;
  /**
   * The RESOLVER's locked set for this device. The lock chips render only for capabilities the
   * probe actually locked — they were hardcoded before, telling a capable machine its features
   * were unavailable while `resolve_capabilities` reported everything ON.
   */
  lockedCapabilities: string[];
  /** Open the chapter that grounded an answer. Absent means citations render as plain text. */
  onOpenSource?: (chapterId: string) => void;
  /**
   * Open the local-model downloader. Wired to a mentor message that carries
   * `action: "download-model"` — the in-chat replacement for the old startup nag, shown only after a
   * real mentor request found nothing serving. Absent means the offer renders as plain text.
   */
  onDownloadModel?: () => void;
  /** Start the mentor's server again: "Try again" on a stopped mentor, whose model is on disk. */
  onRestartMentor?: () => void;
  /** What the app says the mentor is doing now (mentorStatus.ts); null outside the app. */
  status?: MentorStatus | null;
  tutorNoun?: string;
  /** The model file currently loaded (name minus .gguf), or null in model-less fallback. Shown as a
   *  small caption so the learner can see what is answering — transparency, not a selection control. */
  servingModel?: string | null;
  /** Whether the reader has turned the mentor on. It ships off, and then the panel offers to turn it on and nothing else. */
  enabled?: boolean;
  /** Turn the mentor on. */
  onTurnOn?: () => void;
}

function MentorPanelHeader({ servingModel }: { servingModel?: string | null }) {
  return (
    <div className="panel-header">
      <h2 className="panel-header-title">
        <span aria-hidden="true">💬 </span>AI Mentor
        {servingModel && (
          <span
            title={`Served locally by ${servingModel}`}
            style={{
              marginLeft: 8,
              fontSize: "0.66rem",
              fontWeight: "var(--text-weight, 400)",
              color: "var(--text-secondary)",
              verticalAlign: "middle",
            }}
          >
            · {servingModel}
          </span>
        )}
      </h2>
    </div>
  );
}

function MentorPanelToolbar({
  isRagMode,
  setIsRagMode,
  advancedChatLocked,
  showFullChatTooltip,
  setShowFullChatTooltip,
}: {
  isRagMode: boolean;
  setIsRagMode: (val: boolean) => void;
  advancedChatLocked: boolean;
  showFullChatTooltip: boolean;
  setShowFullChatTooltip: React.Dispatch<React.SetStateAction<boolean>>;
}) {
  return (
    <div
      style={{
        display: "flex",
        borderBottom: "1px solid var(--border-color)",
        padding: "6px 12px",
        alignItems: "center",
        justifyContent: "space-between",
        backgroundColor: "var(--bg-main)",
      }}
    >
      <label
        htmlFor="mentor-rag-mode"
        style={{
          fontSize: "0.75rem",
          display: "flex",
          alignItems: "center",
          gap: "4px",
          cursor: "pointer",
        }}
      >
        <input
          type="checkbox"
          id="mentor-rag-mode"
          checked={isRagMode}
          onChange={(e) => setIsRagMode(e.target.checked)}
        />
        <span>Answer from the course reading</span>
      </label>

      {advancedChatLocked && (
        <LockChip
          label="Advanced Chat"
          why="The full mentor needs more graphics memory than this device has."
          show={showFullChatTooltip}
          setShow={setShowFullChatTooltip}
          size="0.72rem"
        />
      )}
    </div>
  );
}

/**
 * Says so, above the chat, when the mentor's model is on disk and its server is not running (mentorStatus.ts). The
 * region stays mounted and only its content changes, so a screen reader announces the change (it is a live region and not
 * a status role, which the chat's own announcer is). It never offers the
 * download: the model is here.
 */
function MentorStoppedNotice({
  status,
  onRestartMentor,
}: {
  status: MentorStatus | null;
  onRestartMentor?: () => void;
}) {
  return (
    <div aria-live="polite" data-qa="mentor-stopped-notice">
      {status?.state === "stopped" && (
        <div
          className="mentor-stopped-notice"
          style={{ padding: "8px 12px", fontSize: "0.8rem", borderBottom: "1px solid var(--border-color)" }}
        >
          <p style={{ margin: "0 0 6px" }}>{stoppedNotice(status)}</p>
          {onRestartMentor && (
            <button type="button" className="btn btn-primary" style={{ fontSize: "0.8rem" }} onClick={onRestartMentor}>
              Try again
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function MentorMessageItem({
  msg,
  onOpenSource,
  onDownloadModel,
  onRestartMentor,
}: {
  msg: ChatMessage;
  onOpenSource?: (chapterId: string) => void;
  onDownloadModel?: () => void;
  onRestartMentor?: () => void;
}) {
  const model = useMentorModel();
  // Copying from a marked answer puts an HTML flavour marked as AI-generated, with the signed provenance, beside the
  // plain text, which stays exactly what was selected (aiMarking.ts).
  const onCopy = (e: React.ClipboardEvent<HTMLDivElement>) => copyMarked(e, msg.provenance, mentorShownText(msg.text));
  return (
    <div
      className={`chat-message ${msg.sender}${msg.id.startsWith("m-reminder") ? " chat-notice" : ""}`}
      {...aiAttributes(msg.provenance)}
      onCopy={onCopy}
    >
      <div className="chat-message-header">
        <span>{msg.sender === "user" ? "You" : "Mentor AI"}</span>
        {msg.sender === "mentor" && (
          <span className="badge badge-ai" style={{ fontSize: "0.62rem", padding: "1px 5px" }}>
            AI-generated
          </span>
        )}
      </div>
      {msg.sender === "mentor" ? (
        <MentorText text={msg.text} />
      ) : (
        <div style={{ whiteSpace: "pre-wrap" }}>{msg.text}</div>
      )}
      {/*
        The in-chat model-download offer. It replaces a startup popup that fired off a
        filesystem heuristic (app_data_dir only) and so nagged users whose model was served
        from a custom path or an already-running sidecar. Here the button appears only on a
        message the mentor emitted BECAUSE a real request found nothing serving — the offer now
        tracks actual availability, and clicking opens the same downloader the popup used.
      */}
      {msg.action === "download-model" && onDownloadModel && (
        <div className="chat-message-action" style={{ marginTop: "8px" }}>
          <button type="button" className="btn btn-primary" style={{ fontSize: "0.8rem" }} onClick={onDownloadModel}>
            <span aria-hidden="true">⬇️ </span>Download the local model ({model.size})
          </button>
        </div>
      )}
      {msg.action === "restart-mentor" && onRestartMentor && (
        <div className="chat-message-action" style={{ marginTop: "8px" }}>
          <button type="button" className="btn btn-primary" style={{ fontSize: "0.8rem" }} onClick={onRestartMentor}>
            Try again
          </button>
        </div>
      )}
      {/* A POLICY citation — the rule that refused an exchange, not a book reference. */}
      {msg.citation && <div className="chat-message-citation">📚 Citation: {msg.citation}</div>}

      {/*
        THE BOOK CITATION, and it is a BUTTON.
        A grounded answer is only trustworthy if the learner can go and check it, and a chapter
        title rendered as text leaves them hunting through 40 000 characters. This opens the
        exact chapter that grounded the answer, and shows the passage the semantic tier matched
        so they can see which text the answer rests on.
        This also matters because the mentor is FAITHFUL to the supplied text: a validation run
        proved it will repeat an error in the content pack (a chapter edited to claim clone()
        is shallow produced exactly that answer). Being able to read the source is the
        learner's only defence against that, so the link is a correctness feature, not a
        convenience.
      */}
      {msg.source && (
        <div className="chat-message-source">
          {onOpenSource ? (
            <button type="button" className="chat-source-link" onClick={() => onOpenSource(msg.source!.chapterId)}>
              📖 Read the source: {msg.source.section ?? msg.source.title}
            </button>
          ) : (
            <span className="chat-source-static">📖 Source: {msg.source.section ?? msg.source.title}</span>
          )}
          {msg.source.excerpt && (
            <details className="chat-source-excerpt">
              <summary>Show the passage this answer used</summary>
              <blockquote>{msg.source.excerpt}</blockquote>
            </details>
          )}
        </div>
      )}
    </div>
  );
}

function MentorThinkingIndicator({
  pendingGrounding,
  pendingWords,
}: {
  pendingGrounding?: { title: string; section?: string; excerpt?: string } | null;
  /** Words the model has written so far, while it works: progress only, the text shows after the guard. */
  pendingWords?: number | null;
}) {
  return (
    <div className="chat-message mentor" style={{ opacity: 0.7 }}>
      <div className="chat-message-header">
        <span>Mentor AI</span>
        <span className="badge badge-ai" style={{ fontSize: "0.62rem", padding: "1px 5px" }}>
          AI-generated
        </span>
      </div>
      <div style={{ fontStyle: "italic", color: "var(--text-muted)" }}>
        {pendingWords
          ? `Writing… ${pendingWords} ${pendingWords === 1 ? "word" : "words"} so far`
          : pendingGrounding
            ? `Reading ${pendingGrounding.section ?? pendingGrounding.title}…`
            : "Mentor is thinking..."}
      </div>
      {/* The exact passage the answer is being grounded on — something to read during the
          batched wait. It matches the source citation that lands with the finished answer. */}
      {pendingGrounding?.excerpt && (
        <details className="chat-source-excerpt" style={{ marginTop: "6px" }}>
          <summary>📖 Grounding in {pendingGrounding.title}</summary>
          <blockquote>{pendingGrounding.excerpt}</blockquote>
        </details>
      )}
    </div>
  );
}

function MentorMessageList({
  chatMessages,
  chatLoading,
  pendingGrounding,
  pendingWords,
  chatEndRef,
  onOpenSource,
  onDownloadModel,
  onRestartMentor,
}: {
  chatMessages: ChatMessage[];
  chatLoading: boolean;
  pendingGrounding?: { title: string; section?: string; excerpt?: string } | null;
  /** Words the model has written so far, while it works: progress only, the text shows after the guard. */
  pendingWords?: number | null;
  chatEndRef: React.RefObject<HTMLDivElement | null>;
  onOpenSource?: (chapterId: string) => void;
  onDownloadModel?: () => void;
  onRestartMentor?: () => void;
}) {
  // The list is not live: the thinking line counts words as the model writes, and announcing every
  // count would bury the answer. This status node changes twice per exchange (thinking, then the
  // finished answer), so a screen reader hears each once.
  const last = chatMessages[chatMessages.length - 1];
  // The hourly AI reminder lands just before its answer, so it is read first, as it is shown.
  const before = chatMessages[chatMessages.length - 2];
  const reminder = before?.id.startsWith("m-reminder") ? `${before.text} ` : "";
  const announcement = chatLoading
    ? "Mentor is thinking"
    : last?.sender === "mentor"
      ? `${reminder}Mentor answered. ${last.text}`
      : "";
  // A new message scrolls the learner's latest question to the top of the list, so a long answer starts under its own
  // question instead of leaving the question cut off above the pane (2026-11-10).
  const listRef = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const questions = listRef.current?.querySelectorAll(".chat-message.user");
    const question = questions?.[questions.length - 1];
    if (question && typeof question.scrollIntoView === "function") question.scrollIntoView({ block: "start" });
  }, [chatMessages.length]);
  return (
    <>
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {announcement}
      </div>
      <div ref={listRef} className="chat-messages" role="log" aria-live="off" aria-label="Mentor conversation">
        {chatMessages.map((msg) => (
          <MentorMessageItem
            key={msg.id}
            msg={msg}
            onOpenSource={onOpenSource}
            onDownloadModel={onDownloadModel}
            onRestartMentor={onRestartMentor}
          />
        ))}
        {chatLoading && <MentorThinkingIndicator pendingGrounding={pendingGrounding} pendingWords={pendingWords} />}
        <div ref={chatEndRef} />
      </div>
    </>
  );
}

function MentorInputBar({
  chatInput,
  setChatInput,
  handleChatSend,
  noun,
}: {
  chatInput: string;
  setChatInput: (val: string) => void;
  handleChatSend: () => void;
  noun: string;
}) {
  return (
    <div className="chat-input-bar">
      <input
        type="text"
        className="chat-input"
        value={chatInput}
        onChange={(e) => setChatInput(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && handleChatSend()}
        placeholder={`Ask ${noun} a question...`}
        aria-label="AI mentor chat input prompt"
      />
      <button className="btn btn-primary" onClick={handleChatSend} aria-label="Send query to AI mentor">
        Send
      </button>
    </div>
  );
}

export function MentorPanel(props: MentorPanelProps) {
  const {
    onOpenSource,
    onDownloadModel,
    onRestartMentor,
    status,
    tutorNoun,
    chatMessages,
    chatInput,
    setChatInput,
    isRagMode,
    setIsRagMode,
    chatLoading,
    pendingGrounding,
    pendingWords,
    handleChatSend,
    showFullChatTooltip,
    setShowFullChatTooltip,
    chatEndRef,
    lockedCapabilities,
    servingModel,
    enabled = true,
    onTurnOn,
  } = props;
  if (!enabled) {
    return (
      <div className="chat-container">
        <MentorPanelHeader servingModel={null} />
        <div className="stuck-rung" data-qa="mentor-off">
          <p className="stuck-note">
            The mentor is off. Everything else works without it. If you turn it on, an AI answers your questions on this
            computer, and nothing you type leaves it. The first time, it asks before it downloads the model.
          </p>
          {onTurnOn && (
            <button type="button" className="btn btn-primary" data-qa="mentor-turn-on" onClick={onTurnOn}>
              Turn the mentor on
            </button>
          )}
        </div>
      </div>
    );
  }
  const noun = tutorNoun ?? "a tutor";
  const advancedChatLocked = lockedCapabilities.includes("chat_mentor_full");
  return (
    <div className="chat-container">
      <MentorPanelHeader servingModel={servingModel} />
      <MentorPanelToolbar
        isRagMode={isRagMode}
        setIsRagMode={setIsRagMode}
        advancedChatLocked={advancedChatLocked}
        showFullChatTooltip={showFullChatTooltip}
        setShowFullChatTooltip={setShowFullChatTooltip}
      />
      <MentorStoppedNotice status={status ?? null} onRestartMentor={onRestartMentor} />
      <MentorMessageList
        chatMessages={chatMessages}
        chatLoading={chatLoading}
        pendingGrounding={pendingGrounding}
        pendingWords={pendingWords}
        chatEndRef={chatEndRef}
        onOpenSource={onOpenSource}
        onDownloadModel={onDownloadModel}
        onRestartMentor={onRestartMentor}
      />
      <MentorInputBar chatInput={chatInput} setChatInput={setChatInput} handleChatSend={handleChatSend} noun={noun} />
    </div>
  );
}
