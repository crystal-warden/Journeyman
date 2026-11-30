import { Component, type ErrorInfo, type ReactNode } from "react";
import { reportWindowCrash } from "../features/app/crashReports";

/**
 * The last line of defence for a render error: whatever throws while drawing the app, the learner sees what happened
 * and a way back, never a blank window. Their files are on disk and the record is in the backend, so a reload loses
 * nothing that was saved.
 */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[app] render error:", error, info.componentStack);
    // Written as a crash report on this computer, offered at the next launch; never sent (crash.rs).
    reportWindowCrash("render", error);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div role="alert" className="app-error-boundary" style={{ padding: "32px", maxWidth: "640px", margin: "0 auto" }}>
        <h1>Journeyman stopped drawing this window</h1>
        <p>
          Your files and your practice record are kept. Reload to carry on, and if it happens again, Help then Report a
          Problem says what to send.
        </p>
        <pre style={{ whiteSpace: "pre-wrap", fontSize: "0.85rem" }}>
          {String(this.state.error.message || this.state.error)}
        </pre>
        <button type="button" className="btn btn-primary" onClick={() => window.location.reload()}>
          Reload
        </button>
      </div>
    );
  }
}
