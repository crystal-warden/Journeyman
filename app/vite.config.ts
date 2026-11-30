// `vitest/config` rather than `vite`: the same defineConfig, but its type knows the `test` key.
import { defineConfig, configDefaults } from "vitest/config";
import react from "@vitejs/plugin-react";
import { execSync } from "node:child_process";
// @ts-expect-error -- plain .mjs helper, typed only where consumed
import { stripCheckpoints } from "./scripts/lib/stripCheckpoints.mjs";

// The commit a build came from, so the QA bridge's probe can say which code each platform's app runs.
const commit = (() => {
  try {
    // The full hash: git's short form grows with each repository's object count (8 characters on the Mac, 7 here), and a
    // different string makes a different bundle.
    return execSync("git rev-parse HEAD", { stdio: ["ignore", "pipe", "ignore"] })
      .toString()
      .trim();
  } catch {
    return "unknown";
  }
})();

// A release build ships no checkpoint (the course's finished code); a QA build keeps them for `portfolio adopt`.
const checkpointsOut = {
  name: "journeyman-strip-checkpoints",
  apply: "build" as const,
  closeBundle() {
    if (process.env.JOURNEYMAN_QA_CHECKPOINTS === "1") return;
    const changed = stripCheckpoints("dist");
    if (changed.length > 0) console.log(`[checkpoints] left out of the build: ${changed.join(", ")}`);
  },
};

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), checkpointsOut],
  define: { __JM_COMMIT__: JSON.stringify(commit) },
  server: {
    // The About dialog reads the repository's LICENSE, one level above this app.
    fs: { allow: [".."] },
    watch: {
      // src-tauri holds the Rust build tree, the bundled toolchain, and 210 vendored crates —
      // hundreds of thousands of files the frontend never imports. Watching them exhausts the
      // OS inotify limit (ENOSPC) and kills the dev server the moment the vendor dir exists.
      ignored: ["**/src-tauri/**"],
    },
  },
  test: {
    // The stylesheet is an ARTIFACT UNDER TEST (`src/a11y/contrast.ts` grades the theme tokens in
    // it), and vitest replaces CSS imports with empty stubs by default — which made the contrast
    // gate pass vacuously on an empty string. Processing CSS keeps `?raw` honest, and keeps the
    // test in the app's own type boundary instead of reaching for node:fs.
    css: true,
    // src-tauri holds the Rust tree AND the pack's mirrored toolchain (which ships its own
    // `*.test.mjs` files); those are not vitest suites, so keep discovery to the frontend and out
    // of the vendored toolchain, else "no test suite found" fails the run spuriously.
    exclude: [...configDefaults.exclude, "**/src-tauri/**"],
  },
});
