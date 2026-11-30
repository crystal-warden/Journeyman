/**
 * Help > Uninstalling Journeyman: how to remove the app and everything it wrote, on each system. The same facts as
 * the maintainers' uninstall notes, which a test keeps in step with this table where present. The folders are where the
 * app writes (src-tauri/src: Tauri's app_data_dir and app_log_dir, the webview's own storage), named by the bundle
 * identifier.
 */
export const BUNDLE_ID = "com.crystalwarden.journeyman";
/** The AppContainer profile wincage creates for learner programs on Windows (src-tauri/wincage/src/main.rs, PROFILE). */
export const CAGE_PROFILE = "Journeyman.Cage.v1";

export type UninstallOs = "mac" | "windows" | "linux";

/** Removing one pack and keeping the app (Library > Remove…, `features/library/RemovePackDialog.tsx`). */
export const REMOVE_ONE_PACK =
  'To remove one pack and keep the app, open the Library and choose Remove… on the pack\'s card. That deletes the pack, its toolchain and the earlier version kept for going back, and keeps your Practice Record and, for a pack you bought, its activation. Tick "Also delete my work and progress for this pack" to delete your work in it too. A pack built into the app stays.';

export interface UninstallFolder {
  path: string;
  holds: string;
}

export interface UninstallSection {
  os: UninstallOs;
  title: string;
  /** What to do, in order, in plain sentences. */
  steps: string[];
  /** Every folder Journeyman writes on this system. */
  folders: UninstallFolder[];
  /** One command that removes all of them, for a terminal. */
  command: { shell: string; code: string };
  notes: string[];
}

export const UNINSTALL_GUIDE: UninstallSection[] = [
  {
    os: "mac",
    title: "macOS",
    steps: [
      "Quit Journeyman, which also stops the mentor's model server.",
      "Drag Journeyman from the Applications folder to the Trash.",
      "Delete the folders below, or paste the command into Terminal.",
    ],
    folders: [
      {
        path: `~/Library/Application Support/${BUNDLE_ID}`,
        holds:
          "installed packs, their toolchains, the mentor model, your workspaces, Practice Record, progress and crash reports",
      },
      { path: `~/Library/Logs/${BUNDLE_ID}`, holds: "the app's log" },
      { path: `~/Library/WebKit/${BUNDLE_ID}`, holds: "the window's own storage, with your settings" },
      { path: `~/Library/Caches/${BUNDLE_ID}`, holds: "the window's cache" },
      { path: `~/Library/HTTPStorages/${BUNDLE_ID}`, holds: "the window's network storage" },
      { path: `~/Library/Saved Application State/${BUNDLE_ID}.savedState`, holds: "the window's size and place" },
      { path: `~/Library/Preferences/${BUNDLE_ID}.plist`, holds: "system preferences for the app" },
    ],
    command: {
      shell: "Terminal",
      code: [
        `rm -rf ~/Library/"Application Support"/${BUNDLE_ID} ~/Library/Logs/${BUNDLE_ID} \\`,
        `  ~/Library/WebKit/${BUNDLE_ID} ~/Library/Caches/${BUNDLE_ID} ~/Library/HTTPStorages/${BUNDLE_ID} \\`,
        `  ~/Library/"Saved Application State"/${BUNDLE_ID}.savedState ~/Library/Preferences/${BUNDLE_ID}.plist`,
      ].join("\n"),
    },
    notes: [
      "Some of these folders exist only after the app has used them, so a missing one is nothing to worry about.",
      `If you installed Journeyman from the Mac App Store, everything it wrote is in ~/Library/Containers/${BUNDLE_ID}, apart from your code, which is in the journeyman-workspaces folder inside the folder you chose for it. Delete both if they are still there after removing the app.`,
      "Earlier versions kept the key you countersign with in the window's storage, and macOS then added an item called Journeyman WebCrypto Master Key to your login keychain. This version never uses it. To remove it, open Keychain Access, search for Journeyman and delete that item.",
    ],
  },
  {
    os: "windows",
    title: "Windows",
    steps: [
      "Quit Journeyman.",
      "Open Settings, then Apps, then Installed apps, choose Journeyman and choose Uninstall.",
      'If you installed it with the setup program (the .exe), tick "Delete the application data" in its uninstaller. That removes both folders below.',
      "If you installed it with the .msi, its uninstaller removes only the app, so delete the folders below yourself, or paste the command into PowerShell.",
    ],
    folders: [
      {
        path: `%APPDATA%\\${BUNDLE_ID}`,
        holds:
          "installed packs, their toolchains, the mentor model, your workspaces, Practice Record, progress and crash reports",
      },
      {
        path: `%LOCALAPPDATA%\\${BUNDLE_ID}`,
        holds: "the app's log (logs) and the window's own storage, with your settings (EBWebView)",
      },
      {
        path: `%LOCALAPPDATA%\\Packages\\${CAGE_PROFILE.toLowerCase()}`,
        holds: "the empty profile of the app container your programs run in",
      },
    ],
    command: {
      shell: "PowerShell",
      code: [
        `Remove-Item -Recurse -Force "$env:APPDATA\\${BUNDLE_ID}", "$env:LOCALAPPDATA\\${BUNDLE_ID}" -ErrorAction SilentlyContinue`,
        `Add-Type -Namespace Jm -Name Cage -MemberDefinition '[DllImport("userenv.dll", CharSet = CharSet.Unicode)] public static extern int DeleteAppContainerProfile(string name);'`,
        `[Jm.Cage]::DeleteAppContainerProfile("${CAGE_PROFILE}")`,
      ].join("\n"),
    },
    notes: [
      "The setup program installs the app itself in %LOCALAPPDATA%\\Journeyman and the .msi in C:\\Program Files\\Journeyman. Their uninstallers remove those folders.",
      `Journeyman runs your programs in a Windows app container named ${CAGE_PROFILE}. No uninstaller removes its profile, which holds none of your files, so the last two lines of the command delete it. They print 0 when that works.`,
      "The Microsoft Edge WebView2 Runtime stays, because Windows and other apps use it too.",
    ],
  },
  {
    os: "linux",
    title: "Linux",
    steps: [
      "Quit Journeyman.",
      "Remove the package. For the .deb, run sudo apt remove journeyman. For the .rpm, run sudo dnf remove journeyman. For an AppImage, delete the AppImage file.",
      "Removing the package leaves your data in place, so delete the folder below, or paste the command into a terminal.",
    ],
    folders: [
      {
        path: `~/.local/share/${BUNDLE_ID}`,
        holds:
          "installed packs, their toolchains, the mentor model, your workspaces, Practice Record, progress, crash reports, the app's log (logs) and the window's own storage, with your settings",
      },
    ],
    command: {
      shell: "a terminal",
      code: `rm -rf "\${XDG_DATA_HOME:-$HOME/.local/share}/${BUNDLE_ID}"`,
    },
    notes: [
      "If XDG_DATA_HOME is set, the folder is in it rather than in ~/.local/share. The command above covers both.",
    ],
  },
];

/** The system this window runs on, so its section comes first. */
export function uninstallOs(
  userAgent: string = typeof navigator === "undefined" ? "" : navigator.userAgent,
): UninstallOs | null {
  if (/Mac/.test(userAgent)) return "mac";
  if (/Windows/.test(userAgent)) return "windows";
  if (/Linux|X11/.test(userAgent)) return "linux";
  return null;
}

/** The guide with this system's section first and the others after it, in their usual order. */
export function orderedGuide(os: UninstallOs | null): UninstallSection[] {
  return [...UNINSTALL_GUIDE].sort((a, b) => Number(b.os === os) - Number(a.os === os));
}
