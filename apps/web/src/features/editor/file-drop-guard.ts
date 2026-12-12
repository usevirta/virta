import { useEffect } from "react";

type Target = Pick<Window, "addEventListener" | "removeEventListener">;

const carriesFiles = (event: DragEvent) => event.dataTransfer?.types.includes("Files") ?? false;

/**
 * Files dragged over the editor are only taken where a drop zone handles them (the Assets
 * panel): anywhere else the browser would open the file in place of the editor. Drags of files
 * no handler took are refused (no drop cursor, no navigation); other drags (components, text)
 * are left alone.
 */
export function installFileDropGuard(target: Target): () => void {
  const guard = (event: DragEvent) => {
    if (!carriesFiles(event) || event.defaultPrevented) return;
    event.preventDefault();
    if (event.type === "dragover" && event.dataTransfer) event.dataTransfer.dropEffect = "none";
  };
  target.addEventListener("dragover", guard);
  target.addEventListener("drop", guard);
  return () => {
    target.removeEventListener("dragover", guard);
    target.removeEventListener("drop", guard);
  };
}

/** Installs the file drop guard on the window while the editor is open. */
export function useFileDropGuard(): void {
  useEffect(() => installFileDropGuard(window), []);
}
