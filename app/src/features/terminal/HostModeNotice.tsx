import { HOST_MODE_NOTICE } from "../../flows/toolchain";

/**
 * The persistent notice for a pack whose programs run without the sandbox: a note, not an alert, so a screen reader
 * finds it in the page's reading order (and once, on arrival) without being interrupted by it.
 */
export function HostModeNotice({ className = "host-mode-notice" }: { className?: string }) {
  return (
    <p className={className} role="note" data-qa="host-mode-notice">
      {HOST_MODE_NOTICE}
    </p>
  );
}
