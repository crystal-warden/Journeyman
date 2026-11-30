import React, { useEffect } from "react";
import { useShallow } from "zustand/react/shallow";
import { useUiStore } from "../store/uiStore";

interface UseResizableProps {
  containerRef: React.RefObject<HTMLDivElement | null>;
}

export function useResizable({ containerRef }: UseResizableProps) {
  const {
    col1Width,
    col3Width,
    ideHeight,
    isDragging,
    startCol1Drag: storeStartCol1Drag,
    startCol3Drag: storeStartCol3Drag,
    startIdeDrag: storeStartIdeDrag,
    stopDrag,
    updateLayout,
    resetLayout,
    // Only the layout fields: the whole store would re-render the app (this hook runs in App) on every keystroke.
  } = useUiStore(
    useShallow((s) => ({
      col1Width: s.col1Width,
      col3Width: s.col3Width,
      ideHeight: s.ideHeight,
      isDragging: s.isDragging,
      startCol1Drag: s.startCol1Drag,
      startCol3Drag: s.startCol3Drag,
      startIdeDrag: s.startIdeDrag,
      stopDrag: s.stopDrag,
      updateLayout: s.updateLayout,
      resetLayout: s.resetLayout,
    })),
  );

  useEffect(() => {
    if (!isDragging) return;

    const handleMouseMove = (e: MouseEvent) => {
      if (!containerRef.current) return;
      const rect = containerRef.current.getBoundingClientRect();

      if (isDragging === "col1") {
        const clientX = e.clientX;
        const percentage = ((clientX - rect.left) / rect.width) * 100;
        updateLayout(percentage, undefined, undefined);
      } else if (isDragging === "col3") {
        const clientX = e.clientX;
        const percentage = ((rect.right - clientX) / rect.width) * 100;
        updateLayout(undefined, percentage, undefined);
      } else if (isDragging === "ide") {
        const middleCol = containerRef.current.querySelector(".middle-column");
        if (middleCol) {
          const colRect = middleCol.getBoundingClientRect();
          const clientY = e.clientY;
          const percentage = ((clientY - colRect.top) / colRect.height) * 100;
          updateLayout(undefined, undefined, percentage);
        }
      }
    };

    const handleMouseUp = () => {
      stopDrag();
    };

    document.addEventListener("mousemove", handleMouseMove);
    document.addEventListener("mouseup", handleMouseUp);
    return () => {
      document.removeEventListener("mousemove", handleMouseMove);
      document.removeEventListener("mouseup", handleMouseUp);
    };
  }, [isDragging, containerRef, stopDrag, updateLayout]);

  const startCol1Drag = (e: React.MouseEvent) => {
    e.preventDefault();
    storeStartCol1Drag();
  };

  const startCol3Drag = (e: React.MouseEvent) => {
    e.preventDefault();
    storeStartCol3Drag();
  };

  const startIdeDrag = (e: React.MouseEvent) => {
    e.preventDefault();
    storeStartIdeDrag();
  };

  // Keyboard resizers handlers
  const handleCol1KeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      updateLayout(col1Width - 2, undefined, undefined);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      updateLayout(col1Width + 2, undefined, undefined);
    }
  };

  const handleCol3KeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      updateLayout(undefined, col3Width + 2, undefined); // Left increases Column 3
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      updateLayout(undefined, col3Width - 2, undefined); // Right decreases Column 3
    }
  };

  const handleIdeKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowUp") {
      e.preventDefault();
      updateLayout(undefined, undefined, ideHeight - 2);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      updateLayout(undefined, undefined, ideHeight + 2);
    }
  };

  return {
    col1Width,
    col3Width,
    ideHeight,
    isDragging,
    startCol1Drag,
    startCol3Drag,
    startIdeDrag,
    handleCol1KeyDown,
    handleCol3KeyDown,
    handleIdeKeyDown,
    resetLayout,
  };
}
