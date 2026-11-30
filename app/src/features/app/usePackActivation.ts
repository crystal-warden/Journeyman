import { useEffect, useState } from "react";

const isTauri =
  typeof window !== "undefined" &&
  (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ !== undefined;

/**
 * Whether the active pack is activated (a Gumroad license or an offline unlock file is on record), which
 * decides whether its chapters past the free sample open (content/sample.ts).
 *
 * The record is re-read when `refresh` changes: the window passes the Library's open state, so closing the
 * Library after activating a pack opens its locked chapters at once. Off-desktop (the browser preview) and in
 * the Mac App Store build, which has no Gumroad activation and no store purchase yet, a pack is never
 * activated, so only its sample opens there. A build without paid packs has no command to ask, so it asks nothing
 * and nothing in it is locked (App.tsx).
 */
export function usePackActivation(
  packId: string | null,
  storeBuild: boolean,
  paidPacks: boolean,
  refresh: unknown,
): boolean {
  const [activated, setActivated] = useState<{ packId: string | null; value: boolean }>({ packId: null, value: false });
  useEffect(() => {
    if (!packId || storeBuild || !paidPacks || !isTauri) return;
    let cancelled = false;
    void (async () => {
      try {
        const { invoke } = await import("@tauri-apps/api/core");
        const record = await invoke<unknown>("get_pack_activation", { packId });
        if (!cancelled) setActivated({ packId, value: record != null });
      } catch {
        if (!cancelled) setActivated({ packId, value: false });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [packId, storeBuild, paidPacks, refresh]);
  // A record read for another pack says nothing about this one.
  return activated.packId === packId && activated.value;
}
