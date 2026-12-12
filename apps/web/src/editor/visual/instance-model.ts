import { compileComponents, deriveVid, expandHtml } from "@virta/components";
import { locate, type ExpandInstance } from "@virta/render/html-ops";
import { collectVidElements, isValidVid } from "@virta/schema/vid";
import type { FrameComponentDefinition } from "@virta/render/components";

/*
 * Component instances in the visual editor (07 · Instance). The selected element is an instance
 * when its tag is a component of the project, or an expanded element of one (light DOM): those
 * carry a vid derived from the host vid and their template vid (M5-01), which is how they are
 * told apart from page elements. Slotted children are page elements, not part of the instance.
 */

/** An instance the selection belongs to. */
export type InstanceRef = {
  /** Vid of the instance host in the page source. */
  hostVid: string;
  /** The component tag. */
  tag: string;
  /**
   * The template vid of the selected element when it is an expanded element of the instance;
   * null when the host itself is selected.
   */
  templateVid: string | null;
};

/** Vids written in a template, in document order (the elements the engine derives vids for). */
export function templateVids(template: string): string[] {
  const vids: string[] = [];
  for (const element of collectVidElements(template)) {
    const value = element.attribute?.value;
    if (value !== undefined && isValidVid(value)) vids.push(value);
  }
  return vids;
}

/**
 * The instance `vid` designates in the page `html`: the host itself, or one of the elements its
 * template expands to (only those of the instance's own template: an element of an instance
 * nested in that template is not resolved). Null for any other element.
 */
export function resolveInstance(
  html: string,
  definitions: readonly Pick<FrameComponentDefinition, "tag" | "template">[],
  vid: string,
): InstanceRef | null {
  const templates = new Map(definitions.map((definition) => [definition.tag, definition.template]));
  let tree: ReturnType<typeof locate>;
  try {
    tree = locate(html);
  } catch {
    return null;
  }
  const selected = tree.elements.get(vid);
  if (selected) {
    return templates.has(selected.tagName)
      ? { hostVid: vid, tag: selected.tagName, templateVid: null }
      : null;
  }
  const vidsByTag = new Map<string, string[]>();
  for (const [hostVid, element] of tree.elements) {
    const template = templates.get(element.tagName);
    if (template === undefined) continue;
    let vids = vidsByTag.get(element.tagName);
    if (!vids) {
      vids = templateVids(template);
      vidsByTag.set(element.tagName, vids);
    }
    for (const templateVid of vids) {
      if (deriveVid(hostVid, templateVid) === vid) {
        return { hostVid, tag: element.tagName, templateVid };
      }
    }
  }
  return null;
}

/** What a slot of an instance shows, as the page source writes it. */
export type SlotContent =
  | { name: string; kind: "empty" }
  /** Text written right in the host (default slot of a host without child elements). */
  | { name: string; kind: "hostText"; text: string }
  /** One element with text only: its text is edited in place. */
  | { name: string; kind: "text"; vid: string; text: string }
  /** Anything else: the first element is selected to edit it. */
  | { name: string; kind: "element"; vid: string | null };

const NON_BLANK = /[^ \t\n\f\r]/;

/** The content of each slot of the instance `hostVid` (see `SlotContent`). */
export function slotContents(
  html: string,
  hostVid: string,
  slotNames: readonly string[],
): SlotContent[] {
  let tree: ReturnType<typeof locate>;
  try {
    tree = locate(html);
  } catch {
    return [];
  }
  const host = tree.elements.get(hostVid);
  if (!host) return [];
  const vidOf = (node: object) =>
    [...tree.elements.values()].find((element) => element.node === node)?.vid ?? null;
  const children = host.node.childNodes;
  const hasElements = children.some((child) => "tagName" in child);
  return slotNames.map((name): SlotContent => {
    const elements = children.filter(
      (child) =>
        "tagName" in child &&
        (child.attrs.find((attr) => attr.name === "slot")?.value ?? "") === name,
    );
    const texts =
      name === ""
        ? children.filter((child) => "value" in child && NON_BLANK.test(child.value))
        : [];
    if (elements.length === 0 && texts.length === 0) return { name, kind: "empty" };
    if (!hasElements) {
      const text = children.map((child) => ("value" in child ? child.value : "")).join("");
      return { name, kind: "hostText", text };
    }
    const [first] = elements;
    const vid = first ? vidOf(first) : null;
    if (
      first &&
      "tagName" in first &&
      vid !== null &&
      elements.length === 1 &&
      texts.length === 0 &&
      first.childNodes.every((child) => child.nodeName === "#text")
    ) {
      const text = first.childNodes.map((child) => ("value" in child ? child.value : "")).join("");
      return { name, kind: "text", vid, text };
    }
    return { name, kind: "element", vid };
  });
}

/**
 * The component engine expanding one instance for `detach`: one level, with part markers, with
 * the components the page renders (`definitions`).
 */
export function instanceExpander(definitions: readonly FrameComponentDefinition[]): ExpandInstance {
  const { components } = compileComponents(definitions);
  return ({ tag, html }) => {
    const component = components.get(tag);
    if (!component) return null;
    return {
      html: expandHtml(html, components, { markers: true, shallow: true }).html,
      encapsulation: component.encapsulation,
      attributes: new Set([
        ...component.props.map((prop) => prop.name),
        ...component.variants.map((axis) => axis.name),
      ]),
    };
  };
}
