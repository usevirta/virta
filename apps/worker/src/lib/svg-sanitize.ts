import { SaxesParser, type SaxesTagNS } from "saxes";
import {
  CssBudgetError,
  isSafeUrl,
  localizeStyles,
  parseStyleAttribute,
  sanitizeCssValue,
  serializeDeclarations,
  type StyledElement,
  type Stylesheet,
} from "./svg-css";

/**
 * SVG sanitization (09 · Types, 14 · Security). Uploaded SVG may only draw, and the result must
 * stay inert both as an `image/svg+xml` document and when inlined into an HTML page (icons),
 * where the asset response's CSP does not apply and a stylesheet would style the whole page.
 * So the output is rebuilt from a parsed tree, not filtered:
 * - only allowlisted SVG drawing elements and attributes are emitted, in canonical case and in the
 *   SVG namespace; everything else (scripts, `foreignObject`, other namespaces, editor metadata,
 *   event handlers, comments, CDATA, processing instructions, the doctype) is dropped;
 * - text is emitted as escaped text, only inside text-bearing elements (`desc` and `title`, the
 *   HTML integration points, hold text only);
 * - links (`href`, `xlink:href`) must be `#fragment`s; `<image>` may also inline a raster image;
 * - each attribute is validated by its own grammar: `style` and the presentation attributes that
 *   accept `url()` as CSS (see `svg-css`), animation values per `;`-separated item, everything
 *   else is kept as escaped text. An attribute that fails is dropped, never the document;
 * - `<style>` sheets are localized into `style` attributes and removed.
 * Input that is not well-formed XML with an `<svg>` root, uses entities, or exceeds the structural
 * limits is rejected rather than repaired.
 */

const SVG_NS = "http://www.w3.org/2000/svg";
const XLINK_NS = "http://www.w3.org/1999/xlink";
const XML_NS = "http://www.w3.org/XML/1998/namespace";
const XMLNS_NS = "http://www.w3.org/2000/xmlns/";

/** Elements kept, with their canonical (case-sensitive) names. */
export const SVG_ELEMENTS: ReadonlySet<string> = new Set([
  "svg",
  "g",
  "defs",
  "symbol",
  "use",
  "switch",
  "title",
  "desc",
  "path",
  "rect",
  "circle",
  "ellipse",
  "line",
  "polyline",
  "polygon",
  "text",
  "tspan",
  "textPath",
  "image",
  "linearGradient",
  "radialGradient",
  "stop",
  "pattern",
  "clipPath",
  "mask",
  "marker",
  "style",
  "filter",
  "feBlend",
  "feColorMatrix",
  "feComponentTransfer",
  "feComposite",
  "feConvolveMatrix",
  "feDiffuseLighting",
  "feDisplacementMap",
  "feDistantLight",
  "feDropShadow",
  "feFlood",
  "feFuncA",
  "feFuncB",
  "feFuncG",
  "feFuncR",
  "feGaussianBlur",
  "feImage",
  "feMerge",
  "feMergeNode",
  "feMorphology",
  "feOffset",
  "fePointLight",
  "feSpecularLighting",
  "feSpotLight",
  "feTile",
  "feTurbulence",
  "animate",
  "animateMotion",
  "animateTransform",
  "set",
  "mpath",
]);

/** Elements left out while their children are kept (links: following them is not drawing). */
const UNWRAPPED_ELEMENTS = new Set(["a"]);

/** Elements whose text content is kept (`style` is collected, then localized). */
const TEXT_ELEMENTS = new Set(["text", "tspan", "textPath", "title", "desc", "style"]);

/** HTML integration points: an HTML parser reads their content as HTML, so they hold text only. */
const TEXT_ONLY_ELEMENTS = new Set(["title", "desc", "style"]);

const ANIMATION_ELEMENTS = new Set(["animate", "animateMotion", "animateTransform", "set"]);

/** Attributes without a namespace kept, with their canonical (case-sensitive) names. */
export const SVG_ATTRIBUTES: ReadonlySet<string> = new Set(
  `id class style lang x y x1 y1 x2 y2 cx cy r rx ry fx fy fr width height d points
  pathLength transform viewBox preserveAspectRatio version baseProfile href
  alignment-baseline baseline-shift clip clip-path clip-rule color color-interpolation
  color-interpolation-filters color-rendering direction display dominant-baseline fill
  fill-opacity fill-rule filter flood-color flood-opacity font-family font-size font-size-adjust
  font-stretch font-style font-variant font-weight image-rendering letter-spacing lighting-color
  marker marker-start marker-mid marker-end mask mask-type opacity overflow paint-order
  shape-rendering stop-color stop-opacity stroke stroke-dasharray stroke-dashoffset
  stroke-linecap stroke-linejoin stroke-miterlimit stroke-opacity stroke-width text-anchor
  text-decoration text-rendering transform-origin unicode-bidi vector-effect visibility
  word-spacing writing-mode gradientUnits gradientTransform spreadMethod offset patternUnits
  patternContentUnits patternTransform clipPathUnits maskUnits maskContentUnits markerUnits
  markerWidth markerHeight refX refY orient filterUnits primitiveUnits in in2 result
  stdDeviation dx dy mode operator k1 k2 k3 k4 type values tableValues slope intercept amplitude
  exponent order kernelMatrix divisor bias targetX targetY edgeMode preserveAlpha surfaceScale
  diffuseConstant specularConstant specularExponent kernelUnitLength scale xChannelSelector
  yChannelSelector radius baseFrequency numOctaves seed stitchTiles azimuth elevation z pointsAtX
  pointsAtY pointsAtZ limitingConeAngle rotate textLength lengthAdjust startOffset method spacing
  side attributeName attributeType begin dur end min max restart repeatCount repeatDur calcMode
  keyTimes keySplines keyPoints from to by additive accumulate path requiredExtensions
  systemLanguage`.split(/\s+/),
);

/** Attributes an animation may not drive: links, inline CSS, event handlers. */
const UNANIMATABLE = new Set(["href", "xlink:href", "style"]);

/** Presentation attributes whose grammar accepts `url()`: validated as CSS values. */
const CSS_URL_ATTRIBUTES = new Set([
  "fill",
  "stroke",
  "filter",
  "clip-path",
  "mask",
  "marker",
  "marker-start",
  "marker-mid",
  "marker-end",
]);

/** Animation attributes holding values of the animated attribute. */
const ANIMATION_VALUES = new Set(["values", "from", "to", "by"]);

export type SvgLimits = {
  maxElements: number;
  maxDepth: number;
  maxAttributesPerElement: number;
};

export const DEFAULT_SVG_LIMITS: SvgLimits = {
  maxElements: 50_000,
  maxDepth: 128,
  maxAttributesPerElement: 200,
};

/** Removal entries kept for logs; the total is always counted. */
const MAX_REMOVAL_ENTRIES = 50;

export class SvgRejectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SvgRejectedError";
  }
}

export type SanitizeResult = {
  svg: string;
  /** What was removed, for logs (the first entries, e.g. `element script`, `attribute onload`). */
  removed: string[];
  removedCount: number;
};

type SvgElement = StyledElement & { children: (SvgElement | string)[] };

type Frame = {
  /** The element built, undefined when unwrapped, dropped or a stylesheet. */
  element?: SvgElement;
  /** The whole subtree is dropped. */
  dropped: boolean;
  /** Text inside is kept. */
  text: boolean;
  /** Child elements are allowed. */
  children: boolean;
  /** CSS text of a `<style>`. */
  sheet?: Stylesheet & { parts: string[] };
};

function escapeText(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeAttribute(value: string): string {
  return escapeText(value).replace(/"/g, "&quot;");
}

/** The value kept for an allowlisted attribute, or undefined to drop it. */
function sanitizeAttribute(
  element: string,
  name: string,
  value: string,
  animationTarget: string,
): string | undefined {
  if (name === "href" || name === "xlink:href") {
    return isSafeUrl(value, element === "image") ? value : undefined;
  }
  if (name === "style") {
    const declarations = parseStyleAttribute(value).declarations;
    return declarations.length > 0 ? serializeDeclarations(declarations) : undefined;
  }
  if (ANIMATION_ELEMENTS.has(element)) {
    if (!ANIMATION_VALUES.has(name) || !CSS_URL_ATTRIBUTES.has(animationTarget)) return value;
    const items = value.split(";").map((item) => item.trim());
    const clean = items.map((item) => (item === "" ? "" : sanitizeCssValue(item)));
    return clean.every((item) => item !== undefined) ? clean.join(";") : undefined;
  }
  if (CSS_URL_ATTRIBUTES.has(name)) return sanitizeCssValue(value);
  return value;
}

function serialize(node: SvgElement | string, root: boolean, xlink: boolean): string {
  if (typeof node === "string") return escapeText(node);
  let markup = `<${node.name}`;
  if (root) markup += ` xmlns="${SVG_NS}"${xlink ? ` xmlns:xlink="${XLINK_NS}"` : ""}`;
  for (const [name, value] of node.attributes) markup += ` ${name}="${escapeAttribute(value)}"`;
  const children = node.children.map((child) => serialize(child, false, xlink)).join("");
  return `${markup}>${children}</${node.name}>`;
}

export function sanitizeSvg(
  source: string,
  limits: SvgLimits = DEFAULT_SVG_LIMITS,
): SanitizeResult {
  const removed: string[] = [];
  let removedCount = 0;
  const remove = (entry: string) => {
    removedCount += 1;
    if (removed.length < MAX_REMOVAL_ENTRIES) removed.push(entry);
  };
  const stack: Frame[] = [];
  const elements: SvgElement[] = [];
  const sheets: Stylesheet[] = [];
  let root: SvgElement | undefined;
  let count = 0;

  const parser = new SaxesParser({ xmlns: true });
  parser.on("doctype", () => remove("doctype"));
  parser.on("processinginstruction", (pi) => remove(`node ${pi.target}`));
  parser.on("comment", () => remove("comment"));

  const appendText = (text: string) => {
    const frame = stack.at(-1);
    if (!frame || frame.dropped) return;
    if (frame.sheet) frame.sheet.parts.push(text);
    else if (frame.text && frame.element) frame.element.children.push(text);
    else if (frame.text) {
      // Unwrapped element inside text: the text belongs to the nearest built ancestor.
      const owner = [...stack].reverse().find((f) => f.element)?.element;
      owner?.children.push(text);
    } else if (text.trim() !== "") remove("text");
  };
  parser.on("text", appendText);
  parser.on("cdata", appendText);

  parser.on("opentag", (tag: SaxesTagNS) => {
    count += 1;
    if (count > limits.maxElements) throw new SvgRejectedError("Too many elements");
    if (stack.length >= limits.maxDepth) throw new SvgRejectedError("Nesting too deep");
    const attributes = Object.values(tag.attributes);
    if (attributes.length > limits.maxAttributesPerElement) {
      throw new SvgRejectedError("Too many attributes on one element");
    }
    const parentFrame = stack.at(-1);
    if (!parentFrame && (root || tag.local !== "svg" || tag.uri !== SVG_NS)) {
      throw new SvgRejectedError("The document element is not <svg>");
    }
    if (parentFrame && (parentFrame.dropped || !parentFrame.children)) {
      if (!parentFrame.dropped) remove(`element ${tag.name}`);
      stack.push({ dropped: true, text: false, children: false });
      return;
    }
    const inSvg = tag.uri === SVG_NS;
    if (inSvg && UNWRAPPED_ELEMENTS.has(tag.local)) {
      remove(`element ${tag.name}`);
      stack.push({ dropped: false, text: parentFrame?.text ?? false, children: true });
      return;
    }
    const animationTarget = (tag.attributes["attributeName"]?.value ?? "").trim();
    const unsafeAnimation =
      ANIMATION_ELEMENTS.has(tag.local) &&
      animationTarget !== "" &&
      (UNANIMATABLE.has(animationTarget) || !SVG_ATTRIBUTES.has(animationTarget));
    if (!inSvg || !SVG_ELEMENTS.has(tag.local) || unsafeAnimation) {
      remove(`element ${tag.name}`);
      stack.push({ dropped: true, text: false, children: false });
      return;
    }
    if (tag.local === "style") {
      stack.push({
        dropped: false,
        text: false,
        children: false,
        sheet: {
          css: "",
          media: tag.attributes["media"]?.value,
          type: tag.attributes["type"]?.value,
          parts: [],
        },
      });
      return;
    }

    const parent = [...stack].reverse().find((f) => f.element)?.element;
    const element: SvgElement = {
      name: tag.local,
      attributes: new Map(),
      parent,
      elements: [],
      children: [],
    };
    for (const attribute of attributes) {
      if (attribute.uri === XMLNS_NS) continue;
      let name: string | undefined;
      if (attribute.uri === "" && SVG_ATTRIBUTES.has(attribute.local)) name = attribute.local;
      else if (attribute.uri === XLINK_NS && attribute.local === "href") name = "xlink:href";
      else if (
        attribute.uri === XML_NS &&
        (attribute.local === "space" || attribute.local === "lang")
      ) {
        name = `xml:${attribute.local}`;
      }
      const value =
        name === undefined
          ? undefined
          : sanitizeAttribute(tag.local, name, attribute.value, animationTarget);
      if (name === undefined || value === undefined) {
        remove(`attribute ${attribute.name}`);
        continue;
      }
      if (name === "style" && parseStyleAttribute(attribute.value).dropped) {
        remove(`style ${attribute.name} content`);
      }
      element.attributes.set(name, value);
    }
    if (parent) {
      parent.children.push(element);
      parent.elements.push(element);
    } else {
      root = element;
    }
    elements.push(element);
    stack.push({
      element,
      dropped: false,
      text: TEXT_ELEMENTS.has(tag.local),
      children: !TEXT_ONLY_ELEMENTS.has(tag.local),
    });
  });

  parser.on("closetag", () => {
    const frame = stack.pop();
    if (frame?.sheet) sheets.push({ ...frame.sheet, css: frame.sheet.parts.join("") });
  });

  try {
    parser.write(source).close();
  } catch (error) {
    if (error instanceof SvgRejectedError) throw error;
    throw new SvgRejectedError(
      `Not well-formed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!root) throw new SvgRejectedError("The document element is not <svg>");
  try {
    for (const entry of localizeStyles(elements, sheets)) remove(entry);
  } catch (error) {
    if (error instanceof CssBudgetError) throw new SvgRejectedError(error.message);
    throw error;
  }
  const xlink = elements.some((element) => element.attributes.has("xlink:href"));
  return { svg: serialize(root, true, xlink), removed, removedCount };
}
