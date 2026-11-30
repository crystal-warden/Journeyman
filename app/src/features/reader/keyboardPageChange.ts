/**
 * A page change asked for by a key the reader never sees.
 *
 * The reader counts a page change as made from the keyboard when a key was pressed inside it a moment before
 * (ReaderPanel.tsx), and then moves focus to the new page's title. Cmd/Ctrl+[ and ] (Previous and Next Page) are
 * native menu accelerators: the menu takes the key and sends the action to the window, so no key event reaches the
 * reader and the change was only announced. The menu's handler marks the change here first, and the reader treats a
 * marked change like one made from its own keys: focus moves to the title only when focus was in the reader, never
 * out of the editor or the terminal.
 *
 * The native menu cannot say whether its item was chosen with the accelerator or with the mouse, so choosing Go >
 * Next Page with the mouse while focus is in the reader moves focus to the title too.
 */
let markedAt = 0;

/** Mark that the next page change comes from a keyboard command (the native menu's Previous or Next Page). */
export function markKeyboardPageChange(now: number = Date.now()): void {
  markedAt = now;
}

/** Forget a mark, as a pointer press in the reader does: what follows it is not a keyboard change. */
export function clearKeyboardPageChange(): void {
  markedAt = 0;
}

/** When the last mark was made, or 0. */
export function keyboardPageChangeAt(): number {
  return markedAt;
}
