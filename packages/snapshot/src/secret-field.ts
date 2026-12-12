const SECRET_AUTOCOMPLETE = new Set(["current-password", "new-password", "one-time-code"]);
/** A field whose value is a secret: never recorded. */
export const isSecret = (element: Element): boolean =>
  (element instanceof HTMLInputElement && element.type === "password") ||
  ((element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) &&
    (element.getAttribute("autocomplete") ?? "")
      .toLowerCase()
      .split(/\s+/)
      .some((token) => SECRET_AUTOCOMPLETE.has(token)));
