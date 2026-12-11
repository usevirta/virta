import * as ops from "@virta/schema/ops";
import { useEffect } from "react";
import type { ProjectDocAccessor } from "@virta/schema";

declare global {
  interface Window {
    /** Dev server only: the open project and the document ops, so e2e and screenshot scripts can seed it. */
    __virtaDev?: { project: ProjectDocAccessor; ops: typeof ops };
  }
}

/** Exposes the open project document on `window` in the dev server; a no-op in production builds. */
export function useDevHandle(project: ProjectDocAccessor | null): void {
  useEffect(() => {
    if (!import.meta.env.DEV || !project) return;
    window.__virtaDev = { project, ops };
    return () => {
      delete window.__virtaDev;
    };
  }, [project]);
}
