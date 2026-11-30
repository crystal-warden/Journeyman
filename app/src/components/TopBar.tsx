import type React from "react";
import type { DeviceInfo } from "../hooks/useCapabilities";

/** The AI disclosure's full wording: the chip's name and its tooltip. */
const AI_DISCLOSURE = "AI-Disclosure Active";

/**
 * The window's header: the app's name and the AI-disclosure chip, which stays in view rather than moving into a
 * menu (it is a required notice), then the toolbar. The display toggles, the panel covers and Delete My Data that
 * used to sit here moved to the menu bar and Settings: they are rarely used, and deleting the
 * learner's data was one click away. The Library button moved too, into the toolbar's More menu (it is not needed often enough to sit on screen); File > Open Library and Cmd/Ctrl+L still open it.
 */
interface TopBarProps {
  /** The probed device, when the backend has answered. Shown in dev builds only. */
  device?: DeviceInfo;
  /** False when nothing in the open pack is generated (an edition without a mentor): there is no AI to disclose. */
  aiActive?: boolean;
}

function TopBarLeft({ device, aiActive = true }: { device?: DeviceInfo; aiActive?: boolean }) {
  return (
    <div className="top-bar-left">
      {/* The window's one h1 (margin reset in index.css, so it looks as the span did). */}
      <h1 className="app-title">Journeyman</h1>
      {/* Dev-only diagnostic. The old badge hardcoded "Floor Tier (8GB CPU)" on every machine —
          the same lie, in the UI, that the capability resolver used to tell in code. If it shows
          at all it shows what the probe measured, and it never ships: the first hands-on test
          called it out as dev clutter. */}
      {import.meta.env.DEV && device && (
        <span
          className="badge badge-device"
          aria-label="Probed hardware (dev builds only)"
          title={`RAM source: ${device.ram_source}${device.unified ? " · unified memory" : ""}`}
        >
          {device.ram_gb} GB · {device.cpu_cores} cores
        </span>
      )}
      {/* A compact chip reading "AI", with the full wording as its name and tooltip. An image
          role gives a role-less span a name that screen readers read; its visible text is presentational. */}
      {aiActive && (
        <span
          className="badge badge-ai"
          role="img"
          aria-label={AI_DISCLOSURE}
          title={AI_DISCLOSURE}
          data-qa="ai-disclosure"
        >
          AI
        </span>
      )}
    </div>
  );
}

export function TopBar(props: TopBarProps & { toolbar?: React.ReactNode }) {
  return (
    <header className="top-bar" role="banner">
      <TopBarLeft device={props.device} aiActive={props.aiActive} />
      {props.toolbar}
    </header>
  );
}
