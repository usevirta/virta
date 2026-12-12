import { locate } from "@virta/render/html-ops";

/** Remove only addressed class attributes, preserving every other byte of the document. */
function withoutClasses(html: string) {
  const values = new Map<string, string>();
  let stripped = "";
  let offset = 0;
  const elements = [...locate(html).elements.values()].sort((a, b) => a.start - b.start);
  for (const { vid, node } of elements) {
    const location = node.sourceCodeLocation?.attrs?.class;
    const value = node.attrs.find((a) => a.name === "class")?.value;
    if (!location || value === undefined) continue;
    values.set(vid, value);
    let start = location.startOffset;
    while (start > offset && /[ \n\t\r\f]/.test(html[start - 1]!)) start--;
    stripped += html.slice(offset, start);
    offset = location.endOffset;
  }
  return { html: stripped + html.slice(offset), values };
}

/** A markup edit is hot-swappable only when it exclusively changes classes on identified nodes. */
export function classChanges(before: string, after: string) {
  const old = withoutClasses(before);
  const next = withoutClasses(after);
  if (old.html !== next.html) return null;
  const changes = new Map<string, string | null>();
  for (const vid of new Set([...old.values.keys(), ...next.values.keys()])) {
    if (old.values.get(vid) !== next.values.get(vid))
      changes.set(vid, next.values.get(vid) ?? null);
  }
  return changes.size ? changes : null;
}
