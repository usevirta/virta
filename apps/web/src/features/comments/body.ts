import { CommentBody } from "@virta/schema";

export type Person = { id: string; name: string };
export type Inline = CommentBody["nodes"][number];
type TextNode = Extract<Inline, { type: "text" }>;
export type Mark = NonNullable<TextNode["marks"]>[number];
export type Run = { label: string; node: Inline };
export type Range = { start: number; end: number };

export function deserialize(body: CommentBody, name: (id: string) => string, image: string): Run[] {
  return body.nodes.map((node) => ({
    node,
    label:
      node.type === "text" ? node.text : node.type === "mention" ? "@" + name(node.userId) : image,
  }));
}
export function serialize(runs: Run[]) {
  return CommentBody.parse({ nodes: runs.map((r) => r.node) });
}
export const plain = (runs: Run[]) => runs.map((r) => r.label).join("");
export function textRun(label: string, style: Partial<TextNode> = {}): Run {
  return { label, node: { ...style, type: "text", text: label } };
}

/** Editing through part of a mention or attachment turns the remaining label into ordinary text. */
function slice(runs: Run[], start: number, end = Infinity): Run[] {
  let pos = 0;
  const result: Run[] = [];
  for (const run of runs) {
    const label = run.label.slice(Math.max(start - pos, 0), Math.max(end - pos, 0));
    if (label)
      result.push(
        label === run.label ? run : textRun(label, run.node.type === "text" ? run.node : {}),
      );
    pos += run.label.length;
  }
  return result;
}
export function replace(runs: Run[], { start, end }: Range, insert: Run[]) {
  const result: Run[] = [];
  for (const run of [...slice(runs, 0, start), ...insert, ...slice(runs, end)]) {
    const prev = result.at(-1);
    if (
      prev?.node.type === "text" &&
      run.node.type === "text" &&
      prev.node.href === run.node.href &&
      prev.node.marks?.join() === run.node.marks?.join() &&
      prev.label.length + run.label.length <= 8192
    ) {
      result[result.length - 1] = textRun(prev.label + run.label, prev.node);
    } else result.push(run);
  }
  return result;
}

/** Preserve unchanged rich spans around the textarea edit, including paste and IME updates. */
export function edit(runs: Run[], value: string, caret: number) {
  const old = plain(runs);
  let start = 0,
    tail = 0;
  while (
    tail < value.length - caret &&
    tail < old.length &&
    old.at(-1 - tail) === value.at(-1 - tail)
  )
    tail++;
  while (start < old.length - tail && start < value.length - tail && old[start] === value[start])
    start++;
  const insert = value.slice(start, value.length - tail);
  return replace(runs, { start, end: old.length - tail }, insert ? [textRun(insert)] : []);
}
export function format(runs: Run[], range: Range, mark: Mark | "link", url?: string) {
  const selected = slice(runs, range.start, range.end);
  const remove = selected.every(
    ({ node }) => node.type !== "text" || (mark !== "link" && node.marks?.includes(mark)),
  );
  return replace(
    runs,
    range,
    selected.map(({ node, label }) => {
      if (node.type !== "text") return { label, node };
      if (mark === "link") return textRun(label, { ...node, href: url });
      const marks = new Set(node.marks);
      if (remove) marks.delete(mark);
      else marks.add(mark);
      return textRun(label, { ...node, marks: [...marks] });
    }),
  );
}
