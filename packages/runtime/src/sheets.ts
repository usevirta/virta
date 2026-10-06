const SHEET_ATTRIBUTE = "data-virta-sheet";

/**
 * Replaces the text of the managed `<style data-virta-sheet="<id>">` in `<head>` (composed by
 * `@virta/render`) and returns whether one was found. `textContent` is never parsed as HTML, so
 * the CSS needs no escaping here: a `</style>` inside it stays CSS text.
 */
export function replaceSheet(doc: Document, id: string, css: string): boolean {
  for (const style of doc.head?.querySelectorAll(`style[${SHEET_ATTRIBUTE}]`) ?? []) {
    if (style.getAttribute(SHEET_ATTRIBUTE) === id) {
      style.textContent = css;
      return true;
    }
  }
  return false;
}
