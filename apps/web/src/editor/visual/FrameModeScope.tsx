import { FrameModeContext, type FrameModeStore } from "../../canvas/frame/frame-mode";
import { SelectedElementProvider } from "./useSelectedElement";
import type { ReactNode } from "react";

/**
 * The frame modes of an editor, with the visual editor's selection computed once for everything
 * inside (the Design tab, the element drag overlay; see `useSelectedElement`).
 */
export function FrameModeScope({
  modes,
  children,
}: {
  modes: FrameModeStore;
  children: ReactNode;
}) {
  return (
    <FrameModeContext value={modes}>
      <SelectedElementProvider>{children}</SelectedElementProvider>
    </FrameModeContext>
  );
}
