import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import "./highContrast.css";
import App from "./App.tsx";
import { SealOverlay } from "./components/SealOverlay.tsx";
import { ErrorBoundary } from "./components/ErrorBoundary.tsx";
import { initLedger } from "./ledger/chain";
import { initRecords } from "./records/store";
import { migrateSnapshots } from "./ledger/snapshot";
import { installWindowCrashReporting } from "./features/app/crashReports";
import { loadRecoveryNotices } from "./features/app/recoveryNotices";

// An error nothing handled is written as a crash report on this computer (crash.rs), from before the first render.
installWindowCrashReporting();

// The practice ledger lives in the backend; its read cache is filled before the first render, so
// every reader sees the record and no session is appended before the chain head is known. The
// learner's other record documents (progress, telemetry, trails) are loaded the same way.
void Promise.allSettled([initLedger(), initRecords()]).then(async () => {
  await loadRecoveryNotices(); // a damaged file set aside or restored while those two read: said once, after the first render
  void migrateSnapshots(); // once, in the background: the first render does not wait for old snapshots
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <ErrorBoundary>
        <App />
        <SealOverlay />
      </ErrorBoundary>
    </StrictMode>,
  );
});
