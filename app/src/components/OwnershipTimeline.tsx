import type { OwnershipTimeline as Spec, BindingRole } from "../content/visualization";
import { describeBinding } from "../content/visualization";

/**
 * The borrow checker made visible: a Rust snippet beside a lifetime diagram whose rows ALIGN to the
 * code lines. Each binding is a column; its live range (non-lexical lifetime) is a solid bar, the
 * in-scope-but-dead tail is dashed, a move is an ✕, and the borrow-check error line is flagged. It
 * renders pure pack DATA — no pack code — and is the built-in renderer for the `ownership_timeline`
 * visualization kind.
 */

const ROLE_LABEL: Record<BindingRole, string> = {
  owner: "owns",
  shared_borrow: "&shared",
  mut_borrow: "&mut",
};

export function OwnershipTimeline({ spec }: { spec: Spec }) {
  const errorLine = spec.error?.line;

  return (
    <figure className="viz-ownership" style={{ ["--viz-cols" as string]: spec.bindings.length }}>
      <figcaption className="viz-title">
        <span className="viz-badge" aria-hidden="true">
          ▧
        </span>{" "}
        {spec.title}
      </figcaption>

      <div className="viz-grid" role="img" aria-label={vizAria(spec)}>
        {/* Column headers: the binding names + their role. */}
        <div className="viz-corner" aria-hidden="true" />
        {spec.bindings.map((b) => (
          <div key={`h-${b.name}`} className={`viz-colhead viz-role-${b.role}`}>
            <span className="viz-name">{b.name}</span>
            <span className="viz-rolebadge">{ROLE_LABEL[b.role]}</span>
          </div>
        ))}

        {/* One row per code line: the line on the left, lane cells on the right. */}
        {spec.code.map((text, i) => {
          const line = i + 1;
          const isErr = line === errorLine;
          return (
            <div key={`row-${line}`} className="viz-row" style={{ display: "contents" }}>
              <pre className={`viz-code${isErr ? " viz-code-err" : ""}`}>
                <span className="viz-lineno">{line}</span>
                <code>{text || " "}</code>
              </pre>
              {spec.bindings.map((b) => (
                <div key={`c-${b.name}-${line}`} className={`viz-cell${isErr ? " viz-cell-err" : ""}`}>
                  {laneSegment(b, line)}
                </div>
              ))}
            </div>
          );
        })}
      </div>

      {spec.error && (
        <p className="viz-error" role="note">
          <strong>Borrow checker (line {spec.error.line}):</strong> {spec.error.message}
        </p>
      )}

      {/* Text alternative — the diagram's meaning without the picture (a11y + no-image fallback). */}
      <ul className="viz-legend">
        {spec.bindings.map((b) => (
          <li key={`d-${b.name}`}>
            <span className={`viz-swatch viz-role-${b.role}`} aria-hidden="true" />
            {describeBinding(b)}
          </li>
        ))}
      </ul>

      {spec.caption && <p className="viz-caption">{spec.caption}</p>}
    </figure>
  );
}

/** The bar segment to draw in one binding's cell on one line, or nothing. */
function laneSegment(
  b: {
    role: BindingRole;
    from: number;
    lastUse: number;
    scopeEnd: number;
    moved?: number;
  },
  line: number,
) {
  if (line < b.from || line > b.scopeEnd) return null;
  const live = line >= b.from && line <= b.lastUse;
  const moved = b.moved === line;
  const start = line === b.from;
  const end = live ? line === b.lastUse : line === b.scopeEnd;
  const cls = [
    "viz-bar",
    `viz-role-${b.role}`,
    live ? "viz-live" : "viz-dead",
    start ? "viz-start" : "",
    end ? "viz-end" : "",
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <div className={cls}>
      {moved && (
        <span className="viz-move" title="value moved here">
          ✕
        </span>
      )}
    </div>
  );
}

function vizAria(spec: Spec): string {
  const parts = spec.bindings.map((b) => describeBinding(b));
  const err = spec.error
    ? ` The borrow checker reports an error on line ${spec.error.line}: ${spec.error.message}`
    : "";
  return `Ownership timeline for ${spec.title}. ${parts.join(" ")}${err}`;
}
