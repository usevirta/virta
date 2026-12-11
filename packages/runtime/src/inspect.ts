import {
  MAX_INSPECTED_ATTRIBUTES,
  MAX_INSPECTED_LENGTH,
  MAX_INSPECTED_PROPERTIES,
  MAX_INSPECTED_TOKENS,
  MAX_TAG_LENGTH,
} from "./messages";
import { sheetVersion } from "./sheets";
import { documentRect } from "./vid-rects";
import type { ElementInfo } from "./messages";

const cut = (value: string): string => value.slice(0, MAX_INSPECTED_LENGTH);

/** Tokens found per element, with the state they were found in (see `usedTokens`). */
const tokenCache = new WeakMap<Element, [string, string[]]>();

/**
 * Custom properties referenced with `var()` by the rules matching `element` and by its `style`
 * attribute, in first-use order. Sheets the page may not read (cross-origin) and selectors the
 * browser cannot match (pseudo-elements) are skipped; media rules count when their query holds.
 * Walking every rule is the cost, so the result is kept until a sheet is replaced or added, the
 * frame is resized, or the element's class or style changes.
 */
function usedTokens(win: Window, element: Element): string[] {
  const key = [
    sheetVersion,
    win.document.styleSheets.length,
    win.innerWidth,
    element.getAttribute("class"),
    element.getAttribute("style"),
  ].join("|");
  const hit = tokenCache.get(element);
  if (hit?.[0] === key) return hit[1];
  const names = new Set<string>();
  const collect = (text: string) => {
    for (const match of text.matchAll(/var\(\s*(--[\w-]+)/g)) names.add(match[1]!);
  };
  const walk = (rules: CSSRuleList) => {
    for (const rule of rules) {
      try {
        const media = (rule as CSSMediaRule).media;
        const selector = (rule as CSSStyleRule).selectorText;
        if (
          media ? win.matchMedia(media.mediaText).matches : !selector || element.matches(selector)
        ) {
          if (selector) collect((rule as CSSStyleRule).style.cssText);
          if ((rule as CSSGroupingRule).cssRules) walk((rule as CSSGroupingRule).cssRules);
        }
      } catch {
        // Unreadable sheet or selector the browser cannot match.
      }
    }
  };
  for (const sheet of [...win.document.styleSheets, ...win.document.adoptedStyleSheets]) {
    try {
      walk(sheet.cssRules);
    } catch {
      // Cross-origin sheet.
    }
  }
  collect(element.getAttribute("style") ?? "");
  const list = [...names].slice(0, MAX_INSPECTED_TOKENS);
  tokenCache.set(element, [key, list]);
  return list;
}

/**
 * What the visual editor shows of the element carrying `vid` (the first one in document order):
 * tag, attributes, text, the computed values of `properties`, its border box, its parent's
 * layout and, when `tokens` is true (the Inspect tab is open), the custom properties its rules use. Null when no element carries the vid. Reads only; never touches the page.
 */
export function getElementInfo(
  win: Window,
  vid: string,
  properties: readonly unknown[],
  tokens?: unknown,
): ElementInfo | null {
  const element = win.document.querySelector(`[data-vid="${CSS.escape(vid)}"]`);
  if (!element) {
    return null;
  }
  const computed = win.getComputedStyle(element);
  const styles: Record<string, string> = {};
  for (const name of properties.slice(0, MAX_INSPECTED_PROPERTIES)) {
    if (typeof name === "string") {
      styles[cut(name)] = cut(computed.getPropertyValue(name));
    }
  }
  const parent = element.parentElement;
  const parentStyle = parent && win.getComputedStyle(parent);
  return {
    vid,
    tag: element.localName.slice(0, MAX_TAG_LENGTH),
    attributes: [...element.attributes]
      .slice(0, MAX_INSPECTED_ATTRIBUTES)
      .map((attribute) => ({ name: cut(attribute.name), value: cut(attribute.value) })),
    text: cut(element.textContent ?? ""),
    textOnly: element.childElementCount === 0,
    styles,
    rect: documentRect(win, element),
    parent: parentStyle && {
      tag: parent.localName.slice(0, MAX_TAG_LENGTH),
      display: parentStyle.display,
      flexDirection: parentStyle.flexDirection,
    },
    ...(tokens === true && {
      tokens: usedTokens(win, element).map((name) => ({
        name: cut(name),
        value: cut(computed.getPropertyValue(name).trim()),
      })),
    }),
  };
}
