# Accessibility

This describes Journeyman 0.9.0, reviewed on 2026-11-30.

We aim for WCAG 2.2 level AA. That is a goal, not a claim. Journeyman has not been assessed for conformance, and no
one has yet tested it with a screen reader.

## What you can count on

- Every action works from the keyboard, through the menu bar or the command palette.
- Focus is always visible. Dialogs hold focus while open and return it when they close.
- Escape moves focus out of the code editor, so Tab never traps you there.
- Controls have names, and the mentor's answers, terminal output, page changes and failed runs are announced.
- Text size goes up to 200 percent, and a narrow window becomes one column.
- The app follows your system's contrast and reduced motion settings, and has a High Contrast theme of its own.
- Reading fonts include Atkinson Hyperlegible, Lexend and OpenDyslexic.

## Known limits

- No screen reader pass has been run with VoiceOver, Narrator, NVDA or Orca.
- The contrast modes and most themes have not been checked on a real display.
- Reading pages come from the packs and have not been audited.

## Report a barrier

If something stops you from using Journeyman, write to support@crystalwardenlabs.com with "Accessibility" in the
subject. Say what you tried, what happened, the Journeyman version (Help > Report a Problem shows it), your system
and any assistive technology you use. We reply within five working days.
