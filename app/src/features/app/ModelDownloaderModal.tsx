import { useState } from "react";
import { useDialogFocus } from "./useDialogFocus";
import { offlineReason } from "./workOffline";
import { provenanceOf, useMentorModel, type MentorModelInfo } from "../mentor/modelInfo";
import { ModelProvenance } from "../mentor/ModelProvenance";
import { MentorModelChoice } from "../mentor/MentorModelChoice";

interface DownloadProgressStats {
  downloaded: number;
  total: number;
  percentage: number;
}

const mb = (bytes: number) => (bytes / (1024 * 1024)).toFixed(0);

/** What the mentor's model is, and that nothing leaves the computer: shown before the download, folded away during it. */
function ModelDetails({ model }: { model: MentorModelInfo }) {
  return (
    <div className="dl-details">
      <p>
        The mentor answers on this computer, offline, once its model is downloaded ({model.size}). The model is{" "}
        {provenanceOf(model)} Nothing you type leaves your computer.
      </p>
      <ModelProvenance model={model} />
    </div>
  );
}

/**
 * The offer to download the mentor's model, then its progress. While it downloads the card shows only what matters
 * (the bar, how far, the time left, Cancel), with the details a click away; the status is plain text, never a button
 * that looks clickable and is not.
 */
// Mounted only while shown, so the focus hook runs once per opening.
export function ModelDownloaderModal(props: React.ComponentProps<typeof DownloaderDialog>) {
  return props.show ? <DownloaderDialog {...props} /> : null;
}

function DownloaderDialog({
  downloadComplete,
  isDownloading,
  downloadProgress,
  downloadError,
  eta = "",
  note = null,
  onDecline,
  onStartDownload,
  onCancelDownload,
  testModel = null,
}: {
  show: boolean;
  downloadComplete: boolean;
  isDownloading: boolean;
  downloadProgress: DownloadProgressStats | null;
  downloadError: string | null;
  eta?: string;
  note?: string | null;
  onDecline: () => void;
  onStartDownload: () => void;
  onCancelDownload?: () => void;
  /** A model fetched for Test This Computer for the Mentor rather than this device's own; it is not served on arrival. */
  testModel?: MentorModelInfo | null;
}) {
  const [showDetails, setShowDetails] = useState(false);
  const deviceModel = useMentorModel();
  const model = testModel ?? deviceModel;
  // Escape declines the offer, but never abandons a download in progress.
  const ref = useDialogFocus(() => {
    if (!isDownloading) onDecline();
  });

  return (
    <div ref={ref} className="downloader-overlay" role="dialog" aria-modal="true" aria-labelledby="dl-title">
      <div className="downloader-card">
        <h3 id="dl-title">
          {testModel
            ? downloadComplete
              ? `${model.name} is downloaded`
              : isDownloading
                ? `Downloading ${model.name} to test it`
                : `Download ${model.name} to test it?`
            : downloadComplete
              ? "The mentor's model is downloaded"
              : isDownloading
                ? "Downloading the mentor's model"
                : "Download the mentor's model?"}
        </h3>

        {downloadComplete && testModel && (
          <p>
            {model.name} is downloaded. Close this to go back to the test. The mentor goes on as it was until you choose
            otherwise.
          </p>
        )}
        {downloadComplete && !testModel && (
          <p>
            {model.name} is downloaded and the mentor is starting. Ask your question in the chat; the first answer comes
            once the model has loaded, in a few seconds.
          </p>
        )}

        {/* The model for this computer, chosen among the ones that passed the mentor test; not for a model fetched to test it. */}
        {!downloadComplete && !isDownloading && !testModel && <MentorModelChoice idPrefix="dl-mentor-model" />}
        {!downloadComplete && !isDownloading && <ModelDetails model={model} />}

        {isDownloading && (
          <div className="dl-progress-container">
            <div
              className="dl-progress-bar"
              role="progressbar"
              aria-label="Model download"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(downloadProgress?.percentage ?? 0)}
            >
              <div className="dl-progress-fill" style={{ width: `${downloadProgress?.percentage ?? 0}%` }} />
            </div>
            <div className="dl-progress-stats" role="status">
              <span>
                {downloadProgress
                  ? `${downloadProgress.percentage.toFixed(1)}% · ${mb(downloadProgress.downloaded)} of ${mb(downloadProgress.total)} MB`
                  : "Starting…"}
              </span>
              <span>{eta}</span>
            </div>
            <button
              type="button"
              className="dl-details-toggle"
              aria-expanded={showDetails}
              onClick={() => setShowDetails((open) => !open)}
            >
              {showDetails ? "Hide details" : "Details"}
            </button>
            {showDetails && <ModelDetails model={model} />}
          </div>
        )}

        {/* Both regions stay mounted and only their text changes, so a screen reader announces the note and the error. */}
        <div role="status" aria-live="polite">
          {note && !isDownloading && <p className="dl-note">{note}</p>}
        </div>
        <div role="alert">
          {downloadError && (
            <div className="dl-error-message">{offlineReason(downloadError) ?? `⚠️ Error: ${downloadError}`}</div>
          )}
        </div>

        <div className="dl-actions">
          {downloadComplete ? (
            <button className="btn btn-primary" onClick={onDecline}>
              Close
            </button>
          ) : isDownloading ? (
            <button className="btn" onClick={onCancelDownload} disabled={!onCancelDownload}>
              Cancel download
            </button>
          ) : (
            <>
              <button className="btn" onClick={onDecline}>
                Not now
              </button>
              <button className="btn btn-primary" onClick={onStartDownload}>
                Download ({model.size})
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
