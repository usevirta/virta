import { iconReferences } from "@virta/render/icons";
import { ConflictError, IconSet, type ProjectDocAccessor } from "@virta/schema";
import { readFontFaces } from "@virta/schema/ops";
import { generateFontFaces } from "@virta/tokens";
import { parseFragment, type DefaultTreeAdapterTypes } from "parse5";
import { browserBundle } from "./bundle";
import { COMPONENTS_PATH, TOKENS_PATH, type FileTree } from "./file-tree";
import type { PageResources } from "./pages";

function scanMarkup(html: string, names: Set<string>, styles: string[]) {
  if (!/virta-icon|style/i.test(html)) return;
  const stack: DefaultTreeAdapterTypes.ParentNode[] = [parseFragment(html)];
  while (stack.length) {
    for (const node of stack.pop()!.childNodes) {
      if (!("tagName" in node)) continue;
      stack.push(node);
      if ("content" in node) stack.push(node.content);
      const style = node.attrs.find((attr) => attr.name === "style");
      if (style) styles.push(style.value);
      if (node.tagName === "style") {
        for (const child of node.childNodes) if ("value" in child) styles.push(child.value);
      }
      if (node.tagName !== "virta-icon") continue;
      const name = node.attrs.find((attr) => attr.name === "name")?.value;
      if (name) names.add(name);
    }
  }
}

export function exportLibraryAssets(
  project: ProjectDocAccessor,
  tree: FileTree,
  resources: PageResources,
  markup: readonly string[],
  styles: readonly string[],
) {
  function url(id: string, path: string) {
    const value = resources.resolveAsset?.({ kind: "id", id }, path);
    if (!value) throw new ConflictError(`Missing asset://${id}`);
    return value;
  }
  // Every page links this sheet, even when no font declarations are needed.
  if (!tree.has(TOKENS_PATH)) tree.set(TOKENS_PATH, "");
  const faces = readFontFaces(project);
  const records = project.library.record("iconSets");
  if (!faces.length && !records?.ids().length) return;
  const names = new Set<string>();
  const sheets = [...styles];
  for (const html of markup) scanMarkup(html, names, sheets);
  if (faces.length) {
    const values = sheets.flatMap((sheet) =>
      [
        ...sheet
          .replace(/\/\*[\s\S]*?\*\//g, "")
          .matchAll(/(?:^|[;{])\s*(?:font(?:-family)?|--[\w-]+)\s*:\s*([^;}]+)/gi),
      ].map((match) => match[1]!.toLowerCase()),
    );
    const css = values.join("\n");
    const used = faces.filter(({ family }) =>
      new RegExp(
        `(?:^|[\\s,"'])${family.toLowerCase().replaceAll(".", "\\.")}(?=$|[,;"'!\\n]|\\s*(?:,|!|$))`,
      ).test(css),
    );
    const sheet = generateFontFaces(used, (ref) => url(ref.slice("asset://".length), TOKENS_PATH));
    if (sheet) tree.set(TOKENS_PATH, sheet);
  }

  if (!records || !names.size) return;
  const refs = iconReferences(
    records.ids().flatMap((id) => {
      const set = IconSet.safeParse(records.get(id));
      return set.success && set.data.id === id ? [set.data] : [];
    }),
  );
  const manifest = Object.fromEntries(
    [...names].flatMap((name) => {
      const id = Object.hasOwn(refs, name) && refs[name];
      return id ? [[name, url(id, COMPONENTS_PATH)]] : [];
    }),
  );
  if (!Object.keys(manifest).length) return;
  const index = tree.get(COMPONENTS_PATH) ?? "";
  if (typeof index !== "string") throw new ConflictError("Expected a text component index");
  tree.set("components/icons.js", browserBundle("@virta/runtime/icons"));
  tree.set(
    COMPONENTS_PATH,
    `import { installIcons } from "./icons.js";\ninstallIcons(${JSON.stringify(manifest)}, () => {});\n` +
      index,
  );
}
