import { useEffect, useMemo, useRef, useState } from "react";
import { moveSelection, searchCommands, type Command } from "../a11y/commandPalette";

/**
 * The command palette — keyboard-only navigation for a 111-chapter book.
 *
 * ACCESSIBILITY IS THE POINT, not a property of it. Before this, reaching chapter 87 without a mouse
 * meant pressing Next eighty-six times; for a switch, head-pointer, voice or screen-reader user that
 * is a closed door, not a slow path. The implementation therefore follows the ARIA combobox pattern
 * rather than approximating it visually:
 *
 *  * focus stays in the text input the whole time, while `aria-activedescendant` moves the SELECTION
 *    through the list. Moving DOM focus into the options instead is the common shortcut and it breaks
 *    typing — the thing the user is doing.
 *  * the result count is announced through a live region, because a sighted user sees the list shrink
 *    as they type and a screen-reader user is otherwise told nothing at all.
 *  * `Escape` closes and focus returns to whatever had it before. A dialog that strands focus is
 *    worse than no dialog: with a screen reader you cannot see where you now are.
 *  * focus is trapped while open (Tab cycles inside), so the palette cannot be tabbed "behind".
 *
 * WHY Ctrl/Cmd+K. It is the convention learners already have from editors and browsers, and reusing a
 * convention is itself an accessibility property: a shortcut nobody can guess is a shortcut nobody
 * uses. `/` is deliberately NOT bound — this app has text inputs everywhere, and stealing a printable
 * character is how a shortcut becomes a bug.
 */

export interface CommandPaletteProps {
  commands: Command[];
  onClose: () => void;
}

/**
 * MOUNTED ONLY WHILE OPEN — the caller renders `{open && <CommandPalette …/>}`.
 *
 * The first version took an `open` prop, stayed mounted, and reset query/selection in an effect.
 * That is the shape React's linter flags as cascading renders, and it was right for a reason beyond
 * performance: "reset when a prop flips" is state duplicating something already known. Mounting
 * fresh makes the initial state correct by construction, and deletes two effects.
 */
export function CommandPalette({ commands, onClose }: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);
  /** Whatever had focus before opening, so Escape can hand it back. */
  const returnFocusTo = useRef<HTMLElement | null>(null);

  const matches = useMemo(() => searchCommands(query, commands), [query, commands]);

  // CLAMPED, not corrected-by-effect. Typing can shorten the list past the stored index; deriving
  // the usable value here keeps that a render-time detail instead of a second state update.
  const selectedIndex = Math.min(selected, Math.max(0, matches.length - 1));

  // On mount: remember where focus came from, and take it.
  //
  // Focus is taken SYNCHRONOUSLY, not inside requestAnimationFrame. Effects run after React commits
  // the DOM, so the input already exists. The rAF version looked equivalent and failed in testing:
  // **rAF does not fire while a page is hidden**, so opening the palette in a backgrounded or
  // occluded window left focus on <body> and the first keystrokes went nowhere — for a keyboard-only
  // user, a palette that opens unfocused is a palette that does not open. Found by checking
  // `document.activeElement` in a hidden browser pane, not by reading the code.
  useEffect(() => {
    returnFocusTo.current = document.activeElement as HTMLElement | null;
    inputRef.current?.focus();
  }, []);

  // Keep the highlighted option scrolled into view — a selection you cannot see is not a selection.
  useEffect(() => {
    const el = listRef.current?.children[selectedIndex] as HTMLElement | undefined;
    el?.scrollIntoView({ block: "nearest" });
  }, [selectedIndex]);

  const close = () => {
    // Restore focus BEFORE unmounting, and synchronously — same rAF hazard as above. The target is
    // outside the dialog, so focusing it first is safe and leaves nothing stranded on <body>.
    returnFocusTo.current?.focus();
    onClose();
  };

  const runSelected = () => {
    const match = matches[selectedIndex];
    if (!match) return;
    close();
    match.command.run();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      close();
      return;
    }
    if (e.key === "ArrowDown" || (e.key === "n" && e.ctrlKey)) {
      e.preventDefault();
      setSelected(moveSelection(selectedIndex, 1, matches.length));
      return;
    }
    if (e.key === "ArrowUp" || (e.key === "p" && e.ctrlKey)) {
      e.preventDefault();
      setSelected(moveSelection(selectedIndex, -1, matches.length));
      return;
    }
    if (e.key === "Home") {
      e.preventDefault();
      setSelected(0);
      return;
    }
    if (e.key === "End") {
      e.preventDefault();
      setSelected(Math.max(0, matches.length - 1));
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      runSelected();
      return;
    }
    // The focus trap: there is exactly one focusable element, so Tab must not leave it.
    if (e.key === "Tab") e.preventDefault();
  };

  const activeId = matches[selectedIndex] ? `cmdpal-opt-${matches[selectedIndex].command.id}` : undefined;

  return (
    <div
      className="cmdpal-backdrop"
      // A click outside dismisses, matching every other dialog; keyboard users have Escape.
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div role="dialog" aria-modal="true" aria-labelledby="cmdpal-label" className="cmdpal" onKeyDown={onKeyDown}>
        <label id="cmdpal-label" htmlFor="cmdpal-input" className="cmdpal-label">
          Jump to a chapter, panel, or action
        </label>
        <input
          id="cmdpal-input"
          ref={inputRef}
          className="cmdpal-input"
          type="text"
          role="combobox"
          aria-expanded="true"
          aria-controls="cmdpal-list"
          aria-activedescendant={activeId}
          aria-autocomplete="list"
          autoComplete="off"
          spellCheck="false"
          placeholder="Type to search…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />

        {/* The count, announced. A sighted user watches the list shrink; without this a screen-reader
            user types into apparent silence. */}
        <div role="status" aria-live="polite" className="cmdpal-count">
          {matches.length === 0 ? "No matches" : `${matches.length} result${matches.length === 1 ? "" : "s"}`}
        </div>

        <ul id="cmdpal-list" ref={listRef} role="listbox" className="cmdpal-list">
          {matches.map((m, i) => (
            <li
              key={m.command.id}
              id={`cmdpal-opt-${m.command.id}`}
              role="option"
              aria-selected={i === selectedIndex}
              className={`cmdpal-option ${i === selectedIndex ? "selected" : ""}`}
              // `onMouseDown`, not `onClick`: the input must not lose focus before the run.
              onMouseDown={(e) => {
                e.preventDefault();
                setSelected(i);
                close();
                m.command.run();
              }}
            >
              <span className="cmdpal-option-title">{m.command.title}</span>
              {m.command.hint && <span className="cmdpal-option-hint">{m.command.hint}</span>}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
