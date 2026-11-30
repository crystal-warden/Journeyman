import React from "react";

interface DividerProps {
  isDragging: boolean;
  onMouseDown: (e: React.MouseEvent) => void;
  valuenow: number;
  valuemin: number;
  valuemax: number;
  orientation: "vertical" | "horizontal";
  label: string;
  onKeyDown: (e: React.KeyboardEvent) => void;
  className?: string;
}

export function Divider({
  isDragging,
  onMouseDown,
  valuenow,
  valuemin,
  valuemax,
  orientation,
  label,
  onKeyDown,
  className = "",
}: DividerProps) {
  return (
    <div
      className={`divider divider-${orientation} ${isDragging ? "dragging" : ""} ${className}`}
      onMouseDown={onMouseDown}
      role="separator"
      tabIndex={0}
      aria-valuenow={valuenow}
      aria-valuemin={valuemin}
      aria-valuemax={valuemax}
      aria-orientation={orientation}
      aria-label={label}
      onKeyDown={onKeyDown}
    />
  );
}
