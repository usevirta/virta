import { importDtcg } from "./dtcg/import";
import { issue, type ImportIssue, type ImportResult } from "./import-shared";

/** Convert @theme declarations, resolving references to the accompanying :root properties. */
export function importTailwindTheme(
  declarations: readonly { prop: string; value: string }[],
  values: ReadonlyMap<string, string> = new Map(),
): ImportResult {
  const issues: ImportIssue[] = [];
  const groups = new Map<string, Map<string, unknown>>();
  for (const node of declarations) {
    const match = /^--(font-weight|color|font|spacing|radius|text|breakpoint)(?:-([\w-]+))?$/.exec(
      node.prop,
    );
    if (!match || (!match[2] && match[1] !== "spacing")) {
      issues.push(issue("error", "unsupported_item", node.prop));
      continue;
    }
    const namespace = match[1]!;
    const group = groups.get(namespace) ?? new Map<string, unknown>();
    const reference = /^var\((--[\w-]+)\)$/.exec(node.value);
    const value = reference ? values.get(reference[1]!) : node.value;
    if (!value) {
      issues.push(issue("error", "unsupported_value", node.prop));
      continue;
    }
    const type =
      namespace === "color"
        ? "color"
        : namespace === "font"
          ? "fontFamily"
          : namespace === "font-weight"
            ? "fontWeight"
            : "dimension";
    group.set(match[2] ?? "$root", { $type: type, $value: value });
    groups.set(namespace, group);
  }
  const result = importDtcg([
    {
      name: "tailwind.json",
      content: Object.fromEntries(
        [...groups].map(([name, group]) => [name, Object.fromEntries(group)]),
      ),
    },
  ]);
  return { tokens: result.tokens, issues: [...issues, ...result.issues] };
}
