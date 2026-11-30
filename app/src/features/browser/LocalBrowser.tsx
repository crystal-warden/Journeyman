import React from "react";
import { framePageUrl, localUrlFrom, useLocalPage } from "./localPage";

/**
 * The Browser tab: an address bar and the page, for the learner's own servers on this computer.
 *
 * The page is a sandboxed iframe of another origin (http://127.0.0.1:<port>), so it cannot reach this window's
 * document or the app's commands; the app's permissions are granted to its own window and origin only. The
 * content-security policy's frame-src admits loopback http and nothing else, so a link out of the machine fails
 * in the webview. The tab stays mounted while another tab is shown: a page that listens (the live board, a
 * server-sent stream) keeps listening, as it would in a browser left open.
 */
export function LocalBrowser({ visible }: { visible: boolean }) {
  const url = useLocalPage((s) => s.url);
  const opened = useLocalPage((s) => s.opened);
  const open = useLocalPage((s) => s.open);
  // What the learner is typing, until the next page opens; then the bar shows that page's address again.
  const [draft, setDraft] = React.useState<{ opened: number; text: string } | null>(null);
  const typed = draft && draft.opened === opened ? draft.text : url;
  const setTyped = (text: string) => setDraft({ opened, text });
  const [refused, setRefused] = React.useState(false);

  const go = (e: React.FormEvent) => {
    e.preventDefault();
    const next = localUrlFrom(typed);
    setRefused(next === null);
    if (next) open(next);
  };

  return (
    <div
      className="local-browser"
      hidden={!visible}
      id="browser-content-panel"
      role="tabpanel"
      aria-labelledby="tab-browser"
    >
      <form className="local-browser-bar" onSubmit={go}>
        <input
          aria-label="Address of a page on this computer"
          data-qa="browser-address"
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          placeholder="http://127.0.0.1:7880/"
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
        />
        <button type="submit" data-qa="browser-open">
          Open
        </button>
        <button type="button" data-qa="browser-reload" disabled={!url} onClick={() => open(url)}>
          Reload
        </button>
      </form>
      {refused && (
        <p className="local-browser-note" role="alert">
          This tab opens pages your own programs serve on this computer: an address that starts with http://127.0.0.1 or
          http://localhost.
        </p>
      )}
      {url ? (
        <iframe
          key={opened}
          className="local-browser-page"
          title={`Page at ${url}`}
          src={framePageUrl(url)}
          sandbox="allow-scripts allow-forms allow-same-origin"
          referrerPolicy="no-referrer"
        />
      ) : (
        <p className="local-browser-note">
          Pages your programs serve on this computer open here. Start a server in the terminal, then click its
          http://127.0.0.1 address in the book, or type it above.
        </p>
      )}
    </div>
  );
}
