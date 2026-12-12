/**
 * Email CSS supports @layer, type, universal, class, ID, presence and exact attribute
 * selectors, descendant and child combinators, :root, :is() and :where(). Other
 * at-rules (including @media and @supports), nesting, sibling combinators, other
 * pseudo-classes and pseudo-elements cannot be inlined. The manifest reports
 * skipped rules, selectors and parse errors by page, up to 50 distinct warnings.
 */
import { compare, selectorSpecificity } from "@csstools/selector-specificity";
import { parse, type ChildNode, type Declaration } from "postcss";
import selectors from "postcss-selector-parser";
import values from "postcss-value-parser";
import type { CssWarning } from "./manifest";
import type { DefaultTreeAdapterTypes } from "parse5";

type Warn = (kind: CssWarning["kind"], detail: string) => void;
type Element = DefaultTreeAdapterTypes.Element;

function attribute(element: Element, name: string) {
  return element.attrs.find((attr) => attr.name === name)?.value;
}

function parent(element: Element) {
  const node = element.parentNode;
  return node && "tagName" in node ? node : undefined;
}

// Only selectors with a static meaning in the message can become inline styles.
function matches(element: Element, selector: selectors.Selector): boolean {
  function test(el: Element, node: selectors.Node): boolean {
    switch (node.type) {
      case "universal":
        return true;
      case "tag":
        return el.tagName === node.value.toLowerCase();
      case "id":
        return attribute(el, "id") === node.value;
      case "class":
        return attribute(el, "class")?.split(/\s+/).includes(node.value) ?? false;
      case "attribute": {
        const value = attribute(el, node.attribute);
        return (
          value !== undefined && (!node.operator || (node.operator === "=" && value === node.value))
        );
      }
      case "pseudo":
        if (node.value === ":root") return el.tagName === "html";
        if (node.value === ":where" || node.value === ":is")
          return node.nodes.some((s) => matches(el, s));
    }
    return false;
  }
  function matchFrom(candidate: Element, end: number): boolean {
    let start = end - 1;
    while (start && selector.nodes[start - 1]?.type !== "combinator") start--;
    for (let i = start; i < end; i++) {
      if (!test(candidate, selector.nodes[i]!)) return false;
    }
    if (!start) return true;
    const direct = selector.nodes[start - 1]!.value!.trim() === ">";
    for (let ancestor = parent(candidate); ancestor; ancestor = parent(ancestor)) {
      if (matchFrom(ancestor, start - 1)) return true;
      if (direct) break;
    }
    return false;
  }
  return matchFrom(element, selector.nodes.length);
}

function supported(selector: selectors.Selector, warn: Warn): boolean {
  return (
    selector.nodes.length > 0 &&
    selector.nodes.every((node, i, nodes) => {
      switch (node.type) {
        case "universal":
        case "tag":
        case "class":
        case "id":
          return true;
        case "attribute":
          return !node.operator || node.operator === "=";
        case "combinator":
          return (
            i > 0 &&
            i < nodes.length - 1 &&
            nodes[i - 1]?.type !== "combinator" &&
            (!node.value.trim() || node.value.trim() === ">")
          );
        case "pseudo": {
          if (node.value === ":root") return true;
          if (node.value !== ":is" && node.value !== ":where") return false;
          // These pseudo-classes accept forgiving selector lists.
          const dropped = node.nodes.filter((branch) => !supported(branch, warn));
          if (dropped.length === node.nodes.length) return false;
          for (const branch of dropped) {
            warn("unsupported-selector", branch.toString().trim());
            branch.remove();
          }
          return true;
        }
        default:
          return false;
      }
    })
  );
}

function declarations(nodes: ChildNode[]) {
  return nodes.filter((node): node is Declaration => node.type === "decl");
}

function parseSheet(text: string, warn: Warn) {
  try {
    return parse(text).nodes;
  } catch (error) {
    warn("invalid-css", error instanceof Error ? error.message : "Invalid stylesheet");
    return [];
  }
}

interface Rule {
  selector: selectors.Selector;
  specificity: ReturnType<typeof selectorSpecificity>;
  styles: Declaration[];
}

class Layer {
  private children = new Map<string | symbol, Layer>();
  private rules: Rule[] = [];

  private register(name: string): Layer {
    const keys: (string | symbol)[] = name ? name.split(".") : [Symbol()];
    return keys.reduce<Layer>((layer, key) => {
      let child = layer.children.get(key);
      if (!child) {
        child = new Layer();
        layer.children.set(key, child);
      }
      return child;
    }, this);
  }

  collect(nodes: ChildNode[], warn: Warn) {
    for (const node of nodes) {
      if (node.type === "atrule") {
        if (node.name !== "layer") {
          warn("unsupported-at-rule", `@${node.name} ${node.params}`.trim());
        } else if (node.nodes) {
          this.register(node.params.trim()).collect(node.nodes, warn);
        } else {
          for (const name of node.params.split(",")) this.register(name.trim());
        }
      }
      if (node.type !== "rule") continue;
      const styles = declarations(node.nodes);
      for (const child of node.nodes) {
        if (child.type === "rule") warn("unsupported-selector", child.selector);
        if (child.type === "atrule")
          warn("unsupported-at-rule", `@${child.name} ${child.params}`.trim());
      }
      try {
        for (const selector of selectors().astSync(node.selector).nodes) {
          if (!supported(selector, warn)) {
            warn("unsupported-selector", selector.toString().trim());
            continue;
          }
          this.rules.push({ selector, specificity: selectorSpecificity(selector), styles });
        }
      } catch {
        warn("invalid-css", node.selector);
      }
    }
  }

  // Map insertion order preserves first declaration across sheets and reopened layers.
  // Stable sorting leaves source order intact for ties within each layer.
  ordered(): Rule[] {
    return [...this.children.values()]
      .flatMap((child) => child.ordered())
      .concat(this.rules.sort((a, b) => compare(a.specificity, b.specificity)));
  }
}

function literal(
  value: string,
  variables: Map<string, string>,
  budget = { substitutions: 256, remaining: 65536, stack: new Set<string>() },
): string | undefined {
  if (--budget.substitutions < 0 || (budget.remaining -= value.length) < 0) return;
  if (!/var\(/i.test(value)) return value;
  let valid = true;
  const result = values.stringify(values(value).nodes, (node) => {
    if (node.type !== "function" || node.value.toLowerCase() !== "var") return;
    const comma = node.nodes.findIndex((n) => n.type === "div" && n.value === ",");
    const name = values.stringify(comma < 0 ? node.nodes : node.nodes.slice(0, comma)).trim();
    const raw = variables.get(name);
    let replacement;
    if (raw !== undefined && !budget.stack.has(name)) {
      budget.stack.add(name);
      replacement = literal(raw, variables, budget);
      budget.stack.delete(name);
    }
    if (replacement === undefined && comma >= 0)
      replacement = literal(values.stringify(node.nodes.slice(comma + 1)), variables, budget);
    if (replacement === undefined) valid = false;
    return replacement ?? "";
  });
  return valid ? result : undefined;
}

/** Elements are in document order so inherited custom properties are available to children.
 * Match before rewriting any attributes or replacing the component hosts. */
export function inlineStyles(elements: Element[], css: string[], warn: Warn) {
  const root = new Layer();
  for (const text of css) root.collect(parseSheet(text, warn), warn);
  const sheets = root.ordered();
  const inherited = new Map<Element, Map<string, string>>();
  const output = new Map<Element, string>();
  for (const element of elements) {
    const styles = sheets
      .filter((rule) => matches(element, rule.selector))
      .flatMap((rule) => rule.styles);
    const inline = attribute(element, "style");
    if (inline) styles.push(...declarations(parseSheet(inline, warn)));
    styles.sort((a, b) => Number(!!a.important) - Number(!!b.important));
    const outer = inherited.get(parent(element) ?? element);
    const variables =
      outer && !styles.some((d) => d.prop.startsWith("--")) ? outer : new Map(outer);
    const props = new Map<string, string>();
    for (const { prop, value } of styles) {
      if (prop.startsWith("--")) variables.set(prop, value);
      else {
        props.delete(prop);
        props.set(prop, value);
      }
    }
    inherited.set(element, variables);
    const applied = [];
    for (const [prop, value] of props) {
      const resolved = literal(value, variables);
      if (resolved && !/expression\s*\(|javascript\s*:|var\(/i.test(resolved))
        applied.push(`${prop}: ${resolved};`);
    }
    if (applied.length) output.set(element, applied.join(" "));
  }
  return output;
}
