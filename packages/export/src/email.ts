import { createHash } from "node:crypto";
import { compileComponents, type ComponentDefinition } from "@virta/components/definition";
import { expandHtml } from "@virta/components/expand";
import { lightComponentCss } from "@virta/components/light-css";
import {
  attributeKind,
  isAllowedAttributeName,
  isSafeUrl,
  isSafeUrlList,
} from "@virta/components/sanitize";
import { ConflictError } from "@virta/schema";
import { parse, parseFragment, serialize, type DefaultTreeAdapterTypes } from "parse5";
import { assetBytes, type AssetCatalog } from "./assets";
import { inlineStyles } from "./email-css";
import { MAX_WARNINGS, type ExportWarning } from "./manifest";
import type { FileTree } from "./file-tree";
import type { FrameImport } from "@virta/render";

type Element = DefaultTreeAdapterTypes.Element;
const omit = new Set([
  "script",
  "iframe",
  "frame",
  "frameset",
  "object",
  "embed",
  "applet",
  "template",
  "noscript",
  "base",
  "link",
  "style",
  "svg",
  "math",
]);

function keepAttribute({ name, value }: Element["attrs"][number]) {
  if (
    !isAllowedAttributeName(name) ||
    /^(data-vid$|data-virta|data-mode-|is$|slot$|part$|style$)/i.test(name)
  )
    return false;
  switch (attributeKind(name)) {
    case "url":
      return isSafeUrl(value);
    case "url-list":
      return isSafeUrlList(name, value);
    default:
      return true;
  }
}

export async function exportEmails(
  tree: FileTree,
  pages: { path: string; slug: string }[],
  definitions: ComponentDefinition[],
  imports: FrameImport[],
  warnings: ExportWarning[],
  catalog?: AssetCatalog,
) {
  if (!pages.length) return;
  const { components } = compileComponents(
    definitions.map((d) => ({ ...d, encapsulation: "light" })),
  );
  const pinned = new Map<string, string>();
  for (const item of imports) {
    const asset = catalog?.assets.get(item.assetId);
    if (!asset) continue;
    const bytes = await assetBytes(asset);
    const hash = createHash("sha256").update(bytes);
    const digest = hash.digest();
    if (digest.toString("hex") !== item.sha256)
      throw new ConflictError("Mismatched email stylesheet");
    pinned.set("sha256-" + digest.toString("base64"), new TextDecoder().decode(bytes));
  }
  for (const { path, slug } of pages) {
    const doc = parse(String(tree.get(path)));
    const elements: Element[] = [];
    const css: string[] = [];
    function visit(parent: DefaultTreeAdapterTypes.ParentNode) {
      parent.childNodes = parent.childNodes.filter((node) => {
        if (!("tagName" in node)) return node.nodeName !== "#comment";
        const attr = (name: string) => node.attrs.find((a) => a.name === name)?.value ?? "";
        if (node.tagName === "style") css.push(serialize(node));
        if (node.tagName === "link" && attr("rel") === "stylesheet") {
          // Only read files in this cut. Never fetch user-authored links.
          const href = attr("href");
          const sheet =
            pinned.get(attr("integrity")) ??
            (href.endsWith(".css") ? tree.get(href.replace(/^\.\.\//, "")) : undefined);
          if (typeof sheet === "string") css.push(sheet);
        }
        if (omit.has(node.tagName) || (node.tagName === "meta" && attr("http-equiv"))) return false;
        if (node.tagName === "body") {
          const expanded = expandHtml(serialize(node), components);
          for (const tag of expanded.usedTags)
            css.push(lightComponentCss(tag, components.get(tag)!.css));
          node.childNodes = parseFragment(node, expanded.html, {}).childNodes;
          for (const child of node.childNodes) child.parentNode = node;
        }
        elements.push(node);
        visit(node);
        return true;
      });
    }
    visit(doc);
    const styles = inlineStyles(elements, css, (kind, detail) => {
      if (warnings.length >= MAX_WARNINGS) return;
      if (warnings.some((w) => w.kind === kind && w.page === slug && w.detail === detail)) return;
      warnings.push({ page: slug, kind, detail });
    });
    for (const node of elements) {
      if (node.tagName.includes("-") || node.tagName === "slot")
        node.tagName = node.nodeName = "div";
      node.attrs = node.attrs.filter(keepAttribute);
      const classes = node.attrs.find((a) => a.name === "class");
      if (classes)
        classes.value = classes.value
          .split(/\s+/)
          .filter((name) => !name.startsWith("virta-"))
          .join(" ");
      const style = styles.get(node);
      if (style) node.attrs.push({ name: "style", value: style });
    }
    tree.set(path, serialize(doc));
  }
}
