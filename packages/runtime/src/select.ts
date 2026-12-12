import { uniqueSelector } from "@virta/snapshot";
import {
  MAX_RECORDED_SELECTOR_LENGTH,
  FRAME_MODES,
  MAX_TAG_LENGTH,
  MAX_VID_LENGTH,
} from "./messages";
import { documentRect } from "./vid-rects";
import type { FrameMessageBody, FrameMode } from "./messages";

/** Outline of the hovered element in edit mode; the board's accent. */
const HIGHLIGHT_STYLE =
  "position:fixed;pointer-events:none;box-sizing:border-box;border:1.5px dashed #5b3df5;" +
  "border-radius:2px;z-index:2147483647;display:none";

/** Pointer events that never reach page scripts in edit mode: the board owns the clicks then. */
const BLOCKED = [
  "pointerdown",
  "pointerup",
  "mousedown",
  "mouseup",
  "click",
  "dblclick",
  "auxclick",
  "contextmenu",
  "touchstart",
  "touchend",
] as const;

export interface Selection {
  setMode(mode: FrameMode): void;
  /** Selects the element at a viewport point, as a click there would in edit mode. */
  selectAt(x: number, y: number): void;
}

export function isFrameMode(value: unknown): value is FrameMode {
  return FRAME_MODES.includes(value as FrameMode);
}

/** The element a pointer event or point designates; the page background selects nothing. */
function pickable(doc: Document, target: unknown): Element | null {
  if (!(target instanceof Element) || !target.isConnected) {
    return null;
  }
  return target === doc.documentElement || target === doc.body ? null : target;
}

/**
 * Selection and hover highlight of the edit mode (03 · Frame modes). Every listener sits on the
 * window in the capture phase, installed before any page script, so in edit mode clicks and
 * presses stop there. The highlight lives in a closed shadow root outside `<body>`: page scripts
 * and the rect map do not see it.
 */
export function createSelection(win: Window, post: (body: FrameMessageBody) => void): Selection {
  const doc = win.document;
  let mode: FrameMode = "board";
  let box: HTMLElement | null = null;

  const highlight = (element: Element | null): void => {
    // Page script may have replaced the document element (and the outline with it).
    if (!box?.isConnected) {
      if (!element) {
        return;
      }
      const host = doc.createElement("div");
      box = doc.createElement("div");
      box.style.cssText = HIGHLIGHT_STYLE;
      host.attachShadow({ mode: "closed" }).append(box);
      doc.documentElement.append(host);
    }
    if (!element) {
      box.style.display = "none";
      return;
    }
    const rect = element.getBoundingClientRect();
    Object.assign(box.style, {
      display: "block",
      left: `${rect.left}px`,
      top: `${rect.top}px`,
      width: `${rect.width}px`,
      height: `${rect.height}px`,
    });
  };

  const select = (element: Element, menuEvent?: MouseEvent): void => {
    const vid = element.getAttribute("data-vid");
    const selector = menuEvent ? uniqueSelector(element) : null;
    post({
      type: "elementSelected",
      vid: vid && vid.length <= MAX_VID_LENGTH ? vid : null,
      ...(menuEvent
        ? {
            menu: {
              ...(selector && selector.length <= MAX_RECORDED_SELECTOR_LENGTH ? { selector } : {}),
              x: menuEvent.clientX,
              y: menuEvent.clientY,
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
            },
          }
        : {}),
      rect: documentRect(win, element),
      tag: element.localName.slice(0, MAX_TAG_LENGTH),
    });
  };

  const block = (event: Event): void => {
    // Only the pointer of the person editing is the board's: events built by scripts, like the
    // clicks a snapshot replay dispatches, still reach the page.
    if (mode !== "edit" || !event.isTrusted) {
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.type === "click" || event.type === "contextmenu") {
      const element = pickable(doc, event.target);
      if (element) {
        select(element, event.type === "contextmenu" ? (event as MouseEvent) : undefined);
      }
    }
  };
  for (const type of BLOCKED) {
    win.addEventListener(type, block, { capture: true, passive: false });
  }
  win.addEventListener(
    "pointermove",
    (event) => {
      if (mode === "edit") {
        highlight(pickable(doc, event.target));
      }
    },
    { capture: true, passive: true },
  );
  // Leaving the frame or scrolling leaves the outline stale: it waits for the next move.
  doc.documentElement.addEventListener("pointerleave", () => highlight(null));
  win.addEventListener("scroll", () => highlight(null), { capture: true, passive: true });
  win.addEventListener(
    "keydown",
    (event) => {
      if (mode !== "board" && event.key === "Escape") {
        post({ type: "escape" });
      }
    },
    { capture: true },
  );

  return {
    setMode(next) {
      mode = next;
      if (mode !== "edit") {
        highlight(null);
      }
    },
    selectAt(x, y) {
      const element = mode === "edit" ? pickable(doc, doc.elementFromPoint(x, y)) : null;
      if (element) {
        select(element);
      }
    },
  };
}
