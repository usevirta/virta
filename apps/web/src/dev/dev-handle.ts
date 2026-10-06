import { useEffect } from "react";
import type { ProjectDocAccessor } from "@virta/schema";

declare global {
  interface Window {
    /** Dev server only: the open project, so e2e and screenshot scripts can seed it through node-ops. */
    __virtaDev?: { project: ProjectDocAccessor };
  }
}

/** Exposes the open project document on `window` in the dev server; a no-op in production builds. */
export function useDevHandle(project: ProjectDocAccessor | null): void {
  useEffect(() => {
    if (!import.meta.env.DEV || !project) return;
    window.__virtaDev = { project };
    return () => {
      delete window.__virtaDev;
    };
  }, [project]);
}
