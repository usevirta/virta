import { cssName } from "@virta/tokens";
import { useEffect, useMemo, useState } from "react";
import { usePageSource } from "../../collab/usePageSource";
import { useTokenSet } from "../../features/tokens/use-token-set";
import type { EmailField, EmailSource, EmailWarning, emailLint } from "@virta/render/email-lint";
import type { ProjectDocAccessor, TokenSet } from "@virta/schema";

/** How long typing pauses before the warnings update. */
export const EMAIL_LINT_DEBOUNCE_MS = 300;

const FIELDS: readonly EmailField[] = ["html", "css", "js", "managedCss"];

type Run = { key: string; warnings: EmailWarning[] };

/** The last run per page source (keyed by its `html` text): its input and its warnings. */
const runs = new WeakMap<object, Run>();

/**
 * One check per source version, shared by every view of the page (Health, the drawer, the code
 * markers): a version already checked returns the same warnings without running again. The last
 * run also feeds `previous`, so a sheet that stops parsing while typed keeps its warnings.
 */
export function sharedEmailLint(
  owner: object,
  source: EmailSource,
  tokenNames: readonly string[],
  lint: typeof emailLint,
): EmailWarning[] {
  const key = JSON.stringify([source.html, source.css, source.js, source.managedCss, tokenNames]);
  const last = runs.get(owner);
  if (last?.key === key) return last.warnings;
  const names = new Set(tokenNames);
  const warnings = lint("email", source, {
    isToken: (name) => names.has(name),
    previous: last?.warnings,
  });
  runs.set(owner, { key, warnings });
  return warnings;
}

/** The custom property of every project variable, sorted: what export can resolve. */
function tokenNamesOf(tokens: TokenSet): string[] {
  return Object.values(tokens.collections)
    .flatMap((collection) =>
      Object.values(collection.variables).map((variable) => cssName(variable)),
    )
    .sort();
}

/**
 * Unsupported email constructs of a page (04 · Visual editor), recomputed on the host shortly
 * after its source or the project variables change. Pages other than `email` have none and do
 * not open their source for it. The checker loads with the first check.
 */
export function useEmailWarnings(
  project: ProjectDocAccessor | null,
  kind: string | null,
  sourceDocId: string | null,
): EmailWarning[] {
  const email = kind === "email";
  const { source } = usePageSource(email ? sourceDocId : null);
  const tokens = useTokenSet(email ? project : null);
  const tokenNames = useMemo(() => tokenNamesOf(tokens), [tokens]);
  const [warnings, setWarnings] = useState<EmailWarning[]>([]);
  useEffect(() => {
    if (!email || source === null) return;
    const texts = FIELDS.map((field) => source.text(field));
    const owner = texts[0]!;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let disposed = false;
    const update = () => {
      timer = null;
      void import("@virta/render/email-lint").then(({ emailLint }) => {
        if (disposed) return;
        const [html, css, js, managedCss] = texts.map((text) => text.toJSON());
        setWarnings(
          sharedEmailLint(
            owner,
            { html: html ?? "", css: css ?? "", js: js ?? "", managedCss: managedCss ?? "" },
            tokenNames,
            emailLint,
          ),
        );
      });
    };
    const schedule = () => {
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(update, EMAIL_LINT_DEBOUNCE_MS);
    };
    schedule();
    for (const text of texts) text.observe(schedule);
    return () => {
      disposed = true;
      if (timer !== null) clearTimeout(timer);
      for (const text of texts) text.unobserve(schedule);
      setWarnings([]);
    };
  }, [email, source, tokenNames]);
  return warnings;
}
