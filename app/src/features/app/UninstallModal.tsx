import { useDialogFocus } from "./useDialogFocus";
import { REMOVE_ONE_PACK, orderedGuide, uninstallOs, type UninstallOs } from "./uninstallGuide";

/**
 * Help > Uninstalling Journeyman. Removing the app leaves the packs, toolchains and model it downloaded, which are
 * gigabytes, so this says where everything is and how to remove it, this system's section first. The text is the
 * table in uninstallGuide.ts, the same facts as the maintainers' uninstall notes, which a test keeps in step where
 * present.
 */
export function UninstallModal({ onClose, os = uninstallOs() }: { onClose: () => void; os?: UninstallOs | null }) {
  const ref = useDialogFocus(onClose);
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="uninstall-title">
      <div className="modal-content settings-content" ref={ref}>
        <div className="modal-header">
          <h2 id="uninstall-title" className="settings-title">
            Uninstalling Journeyman
          </h2>
          <button
            type="button"
            className="btn btn-icon-only"
            onClick={onClose}
            aria-label="Close Uninstalling Journeyman"
          >
            ✕
          </button>
        </div>
        <div className="modal-body settings-body">
          <p>
            Removing the app does not always remove what it downloaded and what you made with it. Delete My Data in
            Settings deletes your work and keeps the packs, toolchains and mentor model. To remove everything, follow
            the steps for your computer.
          </p>
          <p>{REMOVE_ONE_PACK}</p>
          {orderedGuide(os).map((s) => (
            <section key={s.os} className="settings-section" aria-labelledby={`uninstall-${s.os}`}>
              <h3 id={`uninstall-${s.os}`}>{s.title}</h3>
              <ol>
                {s.steps.map((step) => (
                  <li key={step}>{step}</li>
                ))}
              </ol>
              <h4>What Journeyman writes</h4>
              <ul>
                {s.folders.map((f) => (
                  <li key={f.path}>
                    <code style={{ wordBreak: "break-all" }}>{f.path}</code>, {f.holds}
                  </li>
                ))}
              </ul>
              <h4>Remove it all from {s.command.shell}</h4>
              <pre style={{ whiteSpace: "pre-wrap", wordBreak: "break-all" }}>
                <code>{s.command.code}</code>
              </pre>
              {s.notes.map((n) => (
                <p key={n}>{n}</p>
              ))}
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
