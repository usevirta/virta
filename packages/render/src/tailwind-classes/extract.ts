import { parseFragment, type DefaultTreeAdapterTypes } from "parse5";

/** Literal HTML class tokens across pages and component templates, including template contents. */
export function extractClasses(sources: Iterable<string>): string[] {
  const classes = new Set<string>();
  for (const html of sources) {
    const stack: DefaultTreeAdapterTypes.Node[] = [parseFragment(html)];
    while (stack.length) {
      const node = stack.pop()!;
      if ("attrs" in node) {
        const value = node.attrs.find((attribute) => attribute.name === "class")?.value;
        for (const token of value?.split(/[\t\n\f\r ]+/) ?? []) {
          if (token) classes.add(token);
        }
      }
      if ("content" in node) stack.push(node.content);
      if ("childNodes" in node) for (const child of node.childNodes) stack.push(child);
    }
  }
  return [...classes].sort();
}
