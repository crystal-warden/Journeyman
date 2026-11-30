/** What `check_pack_update` found (`pack/update.rs` `UpdateCheck`). */
export interface UpdateCheck {
  pack: string;
  installed: string | null;
  available: string | null;
  status: "none" | "current" | "available" | "needs-newer-app";
  requires_app: string | null;
}

/** The sentence the card shows for a check. */
export function describeCheck(check: UpdateCheck): string {
  switch (check.status) {
    case "none":
      return "This pack does not offer updates.";
    case "current":
      return "You have the newest version.";
    case "available":
      return `Version ${check.available} is available.`;
    case "needs-newer-app":
      return `Version ${check.available} needs Journeyman ${check.requires_app ?? "a newer version"} or newer, so update Journeyman first.`;
  }
}
