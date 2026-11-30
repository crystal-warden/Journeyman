interface IdeStatusBarProps {
  cursorLine: number;
  cursorCol: number;
}

export function IdeStatusBar({ cursorLine, cursorCol }: IdeStatusBarProps) {
  return (
    <div className="ide-statusbar">
      <div className="ide-statusbar-item">
        Line {cursorLine}, Col {cursorCol}
      </div>
    </div>
  );
}
