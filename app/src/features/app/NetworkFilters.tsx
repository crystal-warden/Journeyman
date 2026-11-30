import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

/**
 * The Windows cage's network filters (sandbox/net_filters.rs, wincage/src/wfp.rs). Without them Journeyman still runs
 * a learner's programs, and Windows already stops their traffic; the filters also refuse the calls that open a port or
 * send UDP, and adding them takes one administrator approval. This file holds the two places the learner hears about
 * it: a notice shown once per install, and a row in Settings that stays until the filters are in place. While the
 * filters are not offered (NETWORK_FILTERS_OFFERED in net_filters.rs) the backend answers "not_offered" and no notice,
 * so neither place appears.
 */

export type FiltersStatus = "in_place" | "missing" | "unknown" | "not_applicable" | "not_offered";

export const FILTERS_EXPLAINED =
  "Journeyman runs your programs in a locked-down space on this computer, and Windows already keeps them off the " +
  "network. One extra protection, a set of network filters, is not installed, because adding it needs administrator " +
  "approval once. With it your programs also cannot open network ports or send UDP messages.";

export const FILTERS_LATER =
  "An administrator can also add them by running wincage.exe --install-filters from the Journeyman folder.";

/** Ask for the administrator approval and add the filters. Resolves to a sentence for the learner either way. */
async function addFilters(): Promise<{ ok: boolean; text: string }> {
  try {
    const text = await invoke<string>("install_network_filters");
    return { ok: true, text };
  } catch (e) {
    return { ok: false, text: typeof e === "string" ? e : "The network filters were not installed." };
  }
}

/** The one-time notice. A status, not an alert: it waits for the learner and does not take focus. */
export function NetworkFiltersNotice() {
  const [shown, setShown] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    invoke<string | null>("network_filters_notice")
      .then((s) => live && setShown(typeof s === "string"))
      .catch(() => undefined); // outside the Windows desktop app there is nothing to say
    return () => {
      live = false;
    };
  }, []);
  if (!shown) return null;
  const done = () => {
    document.querySelector<HTMLElement>('[data-toolbar-item][tabindex="0"]')?.focus();
    setShown(false);
    invoke("network_filters_notice_answered").catch(() => undefined);
  };
  const add = async () => {
    const r = await addFilters();
    if (r.ok) done();
    else setMessage(r.text);
  };
  return (
    <div className="update-notice network-filters-notice" role="status" data-qa="network-filters-notice">
      <span>
        {FILTERS_EXPLAINED} You can add them now, or later in Settings. {FILTERS_LATER}
        {message && <> {message}</>}
      </span>
      <span className="update-actions">
        <button type="button" className="btn btn-primary" onClick={add}>
          Add the filters
        </button>
        <button type="button" className="btn" onClick={done}>
          Not now
        </button>
      </span>
    </div>
  );
}

/** A Settings section that exists only while the filters are missing or unreadable on a Windows computer. */
export function NetworkFiltersSettings() {
  const [status, setStatus] = useState<FiltersStatus>("not_applicable");
  const [message, setMessage] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    invoke<FiltersStatus>("network_filters_status")
      .then((s) => live && setStatus(s ?? "not_applicable"))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  if (status !== "missing" && status !== "unknown") return null;
  const add = async () => {
    const r = await addFilters();
    setMessage(r.text);
    if (r.ok) setStatus("in_place");
  };
  return (
    <section className="settings-section" aria-labelledby="settings-network-heading">
      <h3 id="settings-network-heading">Network protection</h3>
      <p className="settings-hint">
        {status === "unknown" ? "Journeyman could not tell whether the network filters are installed. " : ""}
        {FILTERS_EXPLAINED} {FILTERS_LATER}
      </p>
      <button type="button" className="btn" onClick={add}>
        Add the network filters
      </button>
      {message && (
        <p role="status" className="settings-hint">
          {message}
        </p>
      )}
    </section>
  );
}
