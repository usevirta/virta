import { forceClass, rewritePseudoRules } from "../pseudo-rewrite";
import type { ActionOptions } from "../events";
import type { PseudoState } from "../pseudo-rewrite";

/** The parent in the flat tree: the slot of a slotted element, the host of a shadow root. */
function flatParent(element: Element): Element | null {
  if (element.assignedSlot) return element.assignedSlot;
  if (element.parentElement) return element.parentElement;
  const parent = element.parentNode;
  return parent && "host" in parent ? (parent as ShadowRoot).host : null;
}

function selfAndFlatAncestors(element: Element): Element[] {
  const chain: Element[] = [];
  for (let node: Element | null = element; node; node = flatParent(node)) chain.push(node);
  return chain;
}

/**
 * Pins user-action states on an element for a static snapshot, as the "hover" variants drawn in
 * design tools (05 · Actions). The rules using those pseudo-classes are rewritten to classes
 * (`rewritePseudoRules`) and the classes go where the browser would match the state: `hover` and
 * `active` on the element and its flat-tree ancestors; `focus` on the element, with
 * `focus-within` on it and its ancestors; `focus-visible` like `focus`, which it implies. Neither
 * events nor real focus are involved.
 */
export function forceState(element: Element, { states }: ActionOptions<"forceState">): void {
  rewritePseudoRules(element.ownerDocument);
  const chain = selfAndFlatAncestors(element);
  const add = (targets: readonly Element[], state: PseudoState) => {
    for (const target of targets) target.classList.add(forceClass(state));
  };
  for (const state of states) {
    if (state === "hover" || state === "active") {
      add(chain, state);
      continue;
    }
    add([element], "focus");
    if (state === "focus-visible") add([element], "focus-visible");
    add(chain, "focus-within");
  }
}
