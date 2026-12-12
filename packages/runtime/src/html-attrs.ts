/**
 * `data-*` names the host may set on `<html>` (token modes and flags), as `htmlAttributes` of
 * @virta/tokens emits them: slugs and custom property names, so `_` and repeated `-` too. Matched
 * lowercased, as HTML stores them; `data-virta-*` stays ours.
 */
const NAME = /^data-(?!virta-)[a-z0-9_-]+$/;

/**
 * Token attributes of `<html>` (08 · CSS generation): the ones composed into the document, then
 * replaced as a whole by `setHtmlAttributes`. Created before any page script runs, so the
 * attributes found then are the composed ones; attributes the page sets itself are never touched.
 */
export function createHtmlAttributes(doc: Document): (attributes: unknown) => void {
  const root = doc.documentElement;
  let applied = root.getAttributeNames().filter((name) => NAME.test(name));
  return (attributes) => {
    if (typeof attributes !== "object" || attributes === null) return;
    const next = Object.entries(attributes)
      .map(([name, value]): [string, unknown] => [name.toLowerCase(), value])
      .filter(
        (entry): entry is [string, string] => NAME.test(entry[0]) && typeof entry[1] === "string",
      );
    const names = next.map(([name]) => name);
    for (const name of applied) if (!names.includes(name)) root.removeAttribute(name);
    for (const [name, value] of next) root.setAttribute(name, value);
    applied = names;
  };
}
