import type { ActionOptions } from "../events";

/** `ran`, or `unsupported` when the page's policy does not let inline scripts run. */
export type EvalOutcome = "ran" | "unsupported";

function inlineScript(doc: Document, code: string): HTMLScriptElement {
  const script = doc.createElement("script");
  script.textContent = code;
  return script;
}

/**
 * Runs the code of an `eval` action, the developer escape hatch reported as a warning. The frame
 * CSP has no `'unsafe-eval'`, so neither `eval` nor `new Function` is used: the code runs as an
 * inline classic script in the page (allowed by `'unsafe-inline'`), with the page's globals.
 * A probe script runs first: when the policy blocks inline scripts too, nothing runs and the
 * outcome is `unsupported`. An exception thrown by the code fails the action; the page's error
 * handling sees it as well.
 */
export function evaluate(doc: Document, { code }: ActionOptions<"eval">): EvalOutcome {
  const parent = doc.head ?? doc.documentElement;
  const probe = inlineScript(doc, 'document.currentScript.setAttribute("data-ran", "")');
  parent.append(probe);
  probe.remove();
  if (!probe.hasAttribute("data-ran")) return "unsupported";

  const win = doc.defaultView;
  let failure = null as string | null;
  const onError = (event: ErrorEvent) => (failure = event.message);
  win?.addEventListener("error", onError);
  const script = inlineScript(doc, code);
  try {
    // A classic script runs synchronously on insertion and reports its errors right away.
    parent.append(script);
  } finally {
    win?.removeEventListener("error", onError);
    script.remove();
  }
  if (failure !== null) throw new Error(`eval: ${failure}`);
  return "ran";
}
