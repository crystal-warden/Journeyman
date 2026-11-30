import { parseVisualizations } from "../content/visualization";
import { OwnershipTimeline } from "./OwnershipTimeline";
import { FlowGraph } from "./FlowGraph";

/**
 * The visualizer SLOT — the shell's one doorway for pack-declared visualizations. It takes the
 * chapter's raw `visualizations` bank data, VALIDATES it (the pack is untrusted data), and renders
 * each well-formed spec with the built-in renderer for its kind. Malformed specs are dropped, not
 * thrown; a chapter with none renders nothing. New kinds are added by extending the switch — the
 * pack ships data, the shell owns the rendering.
 */
export function Visualizer({ raw }: { raw: unknown }) {
  const specs = parseVisualizations(raw);
  if (specs.length === 0) return null;
  return (
    <section className="visualizer" aria-label="Concept visualizations">
      {specs.map((spec, i) => {
        switch (spec.kind) {
          case "ownership_timeline":
            return <OwnershipTimeline key={i} spec={spec} />;
          case "flow_graph":
            return <FlowGraph key={i} spec={spec} />;
          default:
            return null;
        }
      })}
    </section>
  );
}
