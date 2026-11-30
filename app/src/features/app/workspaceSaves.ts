/**
 * Word that a workspace file was written from the editor (a save, an auto-save, a dirty buffer written before a
 * command). The editor's save path says only that it saved; whoever cares (the code map's background index) listens
 * here, so the editor knows nothing about them.
 */
type Listener = (path: string) => void;

const listeners = new Set<Listener>();

/** Listen for saves; the returned function stops listening. */
export function onWorkspaceSaved(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** A workspace file was just written to disk. A listener that throws never stops the save or the other listeners. */
export function notifyWorkspaceSaved(path: string): void {
  for (const listener of [...listeners]) {
    try {
      listener(path);
    } catch (err) {
      console.warn("A workspace-save listener failed:", err);
    }
  }
}
