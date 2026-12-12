import { parse, walk } from "css-tree";

/** Rewrite type selectors and custom properties at their source offsets, keeping comments,
 * attribute selectors, quoted content, asset URLs and unrelated author formatting intact. */
export function rewriteComponentCss(
  source: string,
  tags: ReadonlyMap<string, string>,
  variables: ReadonlyMap<string, string>,
) {
  const edits: { start: number; end: number; value: string }[] = [];
  walk(parse(source, { positions: true, parseCustomProperty: true }), (node) => {
    if (!node.loc) return;
    let value: string | undefined;
    let length: number;
    if (node.type === "TypeSelector") {
      value = tags.get(node.name);
      length = node.name.length;
    } else if (node.type === "Identifier") {
      value = variables.get(node.name);
      length = node.name.length;
    } else if (node.type === "Declaration") {
      value = variables.get(node.property);
      length = node.property.length;
    } else return;
    if (value)
      edits.push({ start: node.loc.start.offset, end: node.loc.start.offset + length, value });
  });
  const result: string[] = [];
  let offset = 0;
  for (const edit of edits) {
    result.push(source.slice(offset, edit.start), edit.value);
    offset = edit.end;
  }
  result.push(source.slice(offset));
  return result.join("");
}
