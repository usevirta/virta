import { html as htmlSpec, parseFragment, type DefaultTreeAdapterTypes } from "parse5";

/** Source spans in reverse order, suitable for editing a string or Y.Text in place. */
export function instanceTagEdits(html: string, tags: ReadonlyMap<string, string>) {
  const edits: { offset: number; length: number; tag: string }[] = [];
  const parents: DefaultTreeAdapterTypes.ParentNode[] = [
    parseFragment(html, { sourceCodeLocationInfo: true }),
  ];
  while (parents.length) {
    const parent = parents.pop();
    for (const child of parent?.childNodes ?? []) {
      if (!("tagName" in child)) continue;
      parents.push("content" in child ? child.content : child);
      const tag = tags.get(child.tagName);
      const location = child.sourceCodeLocation;
      if (tag === undefined || !location || child.namespaceURI !== htmlSpec.NS.HTML) continue;
      for (const [part, skip] of [
        [location.startTag, 1],
        [location.endTag, 2],
      ] as const) {
        if (part)
          edits.push({ offset: part.startOffset + skip, length: child.tagName.length, tag });
      }
    }
  }
  return edits.sort((a, b) => b.offset - a.offset);
}

export function rewriteInstanceTags(html: string, tags: ReadonlyMap<string, string>): string {
  let end = html.length;
  const parts: string[] = [];
  for (const { offset, length, tag } of instanceTagEdits(html, tags)) {
    parts.push(html.slice(offset + length, end), tag);
    end = offset;
  }
  return parts.concat(html.slice(0, end)).reverse().join("");
}
