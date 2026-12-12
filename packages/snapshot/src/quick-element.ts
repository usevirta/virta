// Also evaluated in the render worker's sandbox. Keep this function self-contained.
export function quickElement(element: Element) {
  return {
    inputType: element instanceof HTMLInputElement ? element.type : "",
    ...(element.localName === "details" && !element.querySelector(":scope > summary")
      ? { implicitSummary: true }
      : {}),
    toggle:
      element.hasAttribute("aria-expanded") ||
      element.hasAttribute("aria-pressed") ||
      element.getAttribute("role") === "switch",
    open:
      ((element.localName === "details" || element.localName === "summary") &&
        element.closest("details")?.open === true) ||
      ["aria-expanded", "aria-pressed", "aria-checked"].some(
        (attr) => element.getAttribute(attr) === "true",
      ),
  };
}
