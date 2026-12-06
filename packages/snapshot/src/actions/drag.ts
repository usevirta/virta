import { firePointer, focusFromPointer, movePointer } from "../events";

/** Pointer moves between the start and the end point. */
const STEPS = 5;

interface Point {
  x: number;
  y: number;
}

function centre(element: Element): Point {
  const rect = element.getBoundingClientRect();
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
}

/** The element a real drag would move: the closest draggable one (images and links are by default). */
function draggableOf(element: Element): HTMLElement | null {
  for (let node: Element | null = element; node; node = node.parentElement)
    if ("draggable" in node && node.draggable === true) return node as HTMLElement;
  return null;
}

function fireDrag(element: Element, type: string, at: Point, dataTransfer: DataTransfer): boolean {
  return element.dispatchEvent(
    new DragEvent(type, {
      bubbles: true,
      cancelable: type !== "dragleave" && type !== "dragend",
      composed: true,
      view: element.ownerDocument.defaultView,
      clientX: at.x,
      clientY: at.y,
      dataTransfer,
    }),
  );
}

/** The pointer synthetic events use (`firePointer`): the mouse. */
const POINTER_ID = 1;

/**
 * Pointer capture for a synthetic drag. Browsers ignore `setPointerCapture` without a real
 * button pressed, so while the drag runs the capture methods of the page's elements record the
 * capturing element instead; pointer events, and the mouse events that follow them, then go to
 * it as they would in a browser. Other pointer ids are not active: setting or releasing them
 * throws `NotFoundError`, as in browsers, and never touches the dragged pointer.
 */
function pointerCapture(doc: Document) {
  const scope = doc.defaultView as Window & typeof globalThis;
  const proto = scope.Element.prototype;
  const names = ["setPointerCapture", "releasePointerCapture", "hasPointerCapture"] as const;
  const saved = names.map((name) => [name, Object.getOwnPropertyDescriptor(proto, name)] as const);
  let target: Element | null = null;
  let announced: Element | null = null;
  const define = (name: (typeof names)[number], value: (this: Element, id: number) => unknown) =>
    Object.defineProperty(proto, name, { value, configurable: true, writable: true });
  const active = (id: number) => {
    if (id !== POINTER_ID)
      throw new scope.DOMException(
        "No active pointer with the given id is found.",
        "NotFoundError",
      );
  };
  const capture = (element: Element) => (target = element);
  define("setPointerCapture", function (id) {
    active(id);
    capture(this);
  });
  define("releasePointerCapture", function (id) {
    active(id);
    if (target === this) target = null;
  });
  define("hasPointerCapture", function (id) {
    return id === POINTER_ID && target === this;
  });
  const announce = () => {
    if (announced === target) return;
    if (announced) firePointer(announced, "lostpointercapture");
    if (target) firePointer(target, "gotpointercapture");
    announced = target;
  };
  return {
    /** Where the next pointer event goes: the capturing element, else `under`. */
    route(under: Element): Element {
      announce();
      return target ?? under;
    },
    /** Implicit release after pointerup or pointercancel. */
    release() {
      target = null;
      announce();
    },
    restore() {
      for (const [name, descriptor] of saved)
        if (descriptor) Object.defineProperty(proto, name, descriptor);
    },
  };
}

/**
 * Drags from the centre of `from` to the centre of `to`, or by a delta, with the left button.
 *
 * The pointer moves onto `from`, presses, moves in 5 steps and releases. Events go to the
 * element under the pointer (`to` at the end), or to the element that captured the pointer
 * (`setPointerCapture`), with gotpointercapture/lostpointercapture.
 *
 * When `from` is in a draggable element (`draggable="true"`, images, links), the first move
 * starts an HTML5 drag instead: dragstart (a cancelled one leaves a plain pointer drag),
 * pointercancel, then per step drag, dragenter/dragleave when the element under the pointer
 * changes and dragover; drop when the last dragover was cancelled (the page accepts it),
 * dragend. No pointerup or mouseup follow a native drag. No click is fired in either case.
 */
export function drag(from: Element, to: Element | { dx: number; dy: number }): void {
  const doc = from.ownerDocument;
  const start = centre(from);
  const toElement = "dx" in to ? null : to;
  const end = "dx" in to ? { x: start.x + to.dx, y: start.y + to.dy } : centre(to);
  const pointAt = (step: number): Point => ({
    x: start.x + ((end.x - start.x) * step) / STEPS,
    y: start.y + ((end.y - start.y) * step) / STEPS,
  });
  const under = (step: number): Element =>
    (step === STEPS && toElement) || doc.elementFromPoint(pointAt(step).x, pointAt(step).y) || from;

  movePointer(from);
  const capture = pointerCapture(doc);
  try {
    const pressed = { button: 0, buttons: 1 };
    const mouse = firePointer(from, "pointerdown", pressed);
    const down = mouse && firePointer(from, "mousedown", { ...pressed, detail: 1 });
    if (down) focusFromPointer(from);

    const move = (step: number) => {
      const at = { clientX: pointAt(step).x, clientY: pointAt(step).y };
      firePointer(capture.route(under(step)), "pointermove", { ...pressed, ...at, button: -1 });
      if (mouse) firePointer(capture.route(under(step)), "mousemove", { ...pressed, ...at });
    };

    move(1);
    const source = down ? draggableOf(from) : null;
    const dataTransfer = new DataTransfer();
    if (source && fireDrag(source, "dragstart", pointAt(1), dataTransfer)) {
      const cancel = { button: -1, buttons: 0, clientX: pointAt(1).x, clientY: pointAt(1).y };
      firePointer(capture.route(under(1)), "pointercancel", cancel);
      capture.release();
      let over: Element | null = null;
      let accepted = false;
      for (let step = 1; step <= STEPS; step++) {
        const at = pointAt(step);
        fireDrag(source, "drag", at, dataTransfer);
        const target = under(step);
        if (target !== over) {
          fireDrag(target, "dragenter", at, dataTransfer);
          if (over) fireDrag(over, "dragleave", at, dataTransfer);
          over = target;
        }
        accepted = !fireDrag(target, "dragover", at, dataTransfer);
      }
      if (over && accepted) fireDrag(over, "drop", end, dataTransfer);
      else if (over) fireDrag(over, "dragleave", end, dataTransfer);
      fireDrag(source, "dragend", end, dataTransfer);
      return;
    }

    for (let step = 2; step <= STEPS; step++) move(step);
    const released = { button: 0, buttons: 0, clientX: end.x, clientY: end.y };
    const receiver = capture.route(under(STEPS));
    firePointer(receiver, "pointerup", released);
    if (mouse) firePointer(receiver, "mouseup", { ...released, detail: 1 });
    capture.release();
  } finally {
    capture.restore();
  }
}
