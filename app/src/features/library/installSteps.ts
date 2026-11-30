/** The steps after a pack's archive is installed, in order. */
export type InstallStep = "file" | "toolchain" | "activation" | "done";

/**
 * Which step follows the archive. Only a Rust pack downloads its toolchain here (the Python toolchain comes with the
 * app), and the store build never downloads one. Only a pack sold separately asks for a license key, and the store
 * build buys through Apple instead.
 */
export function stepAfterArchive(
  toolchainKind: string | undefined,
  soldSeparately: boolean,
  storeBuild: boolean,
): InstallStep {
  if (toolchainKind === "rust" && !storeBuild) return "toolchain";
  return stepAfterToolchain(soldSeparately, storeBuild);
}

/** Which step follows the toolchain choice. */
export function stepAfterToolchain(soldSeparately: boolean, storeBuild: boolean): InstallStep {
  return soldSeparately && !storeBuild ? "activation" : "done";
}
