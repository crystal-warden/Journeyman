import type { ShortcutGroup } from "../../menu/shortcuts";
import { useDialogFocus } from "./useDialogFocus";

/**
 * Help > Keyboard Shortcuts. The rows come from the menu table (menu/shortcuts.ts), the same data the
 * native menus are built from, so the list cannot name a key the menu does not use.
 */
export function KeyboardShortcutsModal({ groups, onClose }: { groups: ShortcutGroup[]; onClose: () => void }) {
  const ref = useDialogFocus(onClose);
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="shortcuts-title">
      <div className="modal-content settings-content" ref={ref}>
        <div className="modal-header">
          <h2 id="shortcuts-title" className="settings-title">
            Keyboard Shortcuts
          </h2>
          <button type="button" className="btn btn-icon-only" onClick={onClose} aria-label="Close Keyboard Shortcuts">
            ✕
          </button>
        </div>
        <div className="modal-body settings-body">
          {groups.map((g) => (
            <section
              key={g.title}
              className="settings-section"
              aria-labelledby={`shortcuts-${g.title.replace(/\W+/g, "-")}`}
            >
              <h3 id={`shortcuts-${g.title.replace(/\W+/g, "-")}`}>{g.title}</h3>
              <dl className="shortcut-list">
                {g.rows.map((r) => (
                  <div key={r.label} className="shortcut-row">
                    <dt>{r.label}</dt>
                    <dd>
                      <kbd>{r.keys}</kbd>
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
