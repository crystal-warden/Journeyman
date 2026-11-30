/**
 * Undo the typographic substitutions an operating system or phone keyboard applies to prose. macOS turns
 * `--` into an em dash and straight quotes into curly ones, and iOS does the same; in a terminal command
 * or a program's input they are never what was meant (`cargo --version` arrives as `cargo —version`).
 * The input also turns those features off, which some keyboards ignore, so this is the backstop.
 */
export function plainTerminalText(text: string): string {
  return text
    .replace(/—/g, "--") // em dash, from "--"
    .replace(/–/g, "-") // en dash
    .replace(/[‘’]/g, "'") // curly single quotes
    .replace(/[“”]/g, '"') // curly double quotes
    .replace(/…/g, "..."); // ellipsis, from "..."
}
