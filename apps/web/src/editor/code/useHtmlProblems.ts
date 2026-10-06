import { useEffect, useState } from "react";
import type { HtmlProblem } from "./diagnostics";
import type * as Y from "yjs";

/** How long typing pauses before the markers update. */
export const DIAGNOSTICS_DEBOUNCE_MS = 300;

/**
 * Parse problems of an HTML text, recomputed shortly after it changes. The parser loads with the
 * first check, together with the code editor, never with the editor shell.
 */
export function useHtmlProblems(text: Y.Text | null): HtmlProblem[] {
  const [problems, setProblems] = useState<HtmlProblem[]>([]);
  useEffect(() => {
    if (text === null) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let disposed = false;
    const update = () => {
      timer = null;
      void import("./diagnostics").then(({ htmlDiagnostics }) => {
        if (!disposed) setProblems(htmlDiagnostics(text.toJSON()));
      });
    };
    const schedule = () => {
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(update, DIAGNOSTICS_DEBOUNCE_MS);
    };
    schedule();
    text.observe(schedule);
    return () => {
      disposed = true;
      if (timer !== null) clearTimeout(timer);
      text.unobserve(schedule);
      setProblems([]);
    };
  }, [text]);
  return problems;
}
