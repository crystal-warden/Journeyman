/**
 * The component sources, as text, for the markup gate in `markup.test.ts`.
 *
 * `import.meta.glob` with `query: "?raw"` and `eager: true` gives Vite's own view of the files, so
 * the gate reads exactly what the bundler compiles — no path arithmetic, no `node:fs` (the app's
 * tsconfig deliberately excludes node types, and a test that breaks that boundary to read app files
 * is a test that will one day read something else).
 *
 * Keys are basenames so a failure names `GuidedPath.tsx` rather than a long relative path.
 */
const modules = import.meta.glob<string>(["../components/*.tsx", "../features/**/*.tsx"], {
  query: "?raw",
  import: "default",
  eager: true,
});

const sources: Record<string, string> = {};
for (const [path, src] of Object.entries(modules)) {
  const filename = path.split("/").pop()!;
  if (!sources[filename] || src.length > sources[filename].length) {
    sources[filename] = src;
  }
}

export default sources;
