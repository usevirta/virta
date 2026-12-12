import { isInternalLink } from "./internal-link";
import type { FrameMessageBody, PrototypeBinding } from "./messages";

const triggers = ["click", "hover", "press", "submit", "keydown", "after-delay"];
function valid(value: unknown): value is PrototypeBinding {
  if (typeof value !== "object" || !value) return false;
  const f = value as Partial<PrototypeBinding>;
  return (
    typeof f.flowId === "string" &&
    /^[\w-]{12}$/.test(f.flowId) &&
    typeof f.vid === "string" &&
    /^[0-9a-z]{8}$/.test(f.vid) &&
    !!f.trigger &&
    triggers.includes(f.trigger) &&
    (f.key === undefined || typeof f.key === "string") &&
    (f.delayMs === undefined || (Number.isFinite(f.delayMs) && f.delayMs >= 0))
  );
}

export function viewerShortcut(event: KeyboardEvent) {
  const key = event.key === "R" ? "r" : event.key;
  if (
    (key !== "ArrowLeft" && key !== "r" && key !== "Escape") ||
    event.defaultPrevented ||
    event.repeat ||
    event.isComposing ||
    event.shiftKey ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    (event.target instanceof Element &&
      event.target.closest(
        "input,textarea,select,[contenteditable],[role=slider],[role=tab],[role=menu],[role=listbox]",
      ))
  )
    return;
  event.preventDefault();
  return key;
}

export function createPrototype(win: Window, post: (body: FrameMessageBody) => void) {
  const timer = win.setTimeout.bind(win);
  const cancel = win.clearTimeout.bind(win);
  const now = win.performance.now.bind(win.performance);
  let loaded = win.document.readyState === "complete" ? now() : null;
  let flows: PrototypeBinding[] | null = null;
  let listeners: AbortController | null = null;
  const timers = new Map<string, number>();
  const fired = new Set<string>();
  function schedule() {
    if (loaded === null) return;
    for (const f of flows ?? []) {
      if (f.trigger !== "after-delay" || fired.has(f.flowId)) continue;
      timers.set(
        f.flowId,
        timer(
          () => {
            timers.delete(f.flowId);
            fired.add(f.flowId);
            post({ type: "flow:trigger", flowId: f.flowId });
          },
          Math.min(2147483647, Math.max(0, loaded + (f.delayMs ?? 800) - now())),
        ),
      );
    }
  }
  win.addEventListener(
    "load",
    () => {
      loaded = now();
      schedule();
    },
    { once: true },
  );
  return (bindings: unknown) => {
    listeners?.abort();
    for (const id of timers.values()) cancel(id);
    timers.clear();
    flows = Array.isArray(bindings) && bindings.every(valid) ? bindings : null;
    if (!flows) {
      fired.clear();
      return;
    }
    schedule();
    const byVid = new Map<string, PrototypeBinding[]>();
    for (const flow of flows) {
      const group = byVid.get(flow.vid);
      if (group) group.push(flow);
      else byVid.set(flow.vid, [flow]);
    }
    listeners = new AbortController();
    const { signal } = listeners;
    // Keep native navigation in the sandbox even if a page stops propagation. Page handlers
    // can still run and update the DOM. Deliver the notification after the complete dispatch.
    const notify = (message: FrameMessageBody) => {
      timer(() => {
        if (!signal.aborted) post(message);
      }, 0);
    };
    const active = new Map<string, { flow: PrototypeBinding; element: Element; pointer: number }>();
    function release(event: Event) {
      for (const [id, held] of active) {
        if (event instanceof PointerEvent) {
          if (event.pointerId !== held.pointer) continue;
          if (event.type === "pointerup" && held.flow.trigger !== "press") continue;
          if (event.type === "pointerout") {
            if (
              held.flow.trigger !== "hover" ||
              !(event.target instanceof Node) ||
              !held.element.contains(event.target)
            )
              continue;
            if (event.relatedTarget instanceof Node && held.element.contains(event.relatedTarget))
              continue;
          }
        } else if (event.target !== win) continue;
        active.delete(id);
        notify({ type: "flow:end", flowId: id });
      }
    }
    // Explicit key bindings take precedence over viewer shortcuts.
    const boundKeys = new WeakSet<Event>();
    function intercept(event: Event) {
      const target = event.target;
      if (!(target instanceof Element) || (event instanceof KeyboardEvent && event.repeat)) return;
      const trigger =
        event.type === "pointerover"
          ? "hover"
          : event.type === "pointerdown"
            ? "press"
            : event.type;
      const anchor = event.type === "click" ? target.closest("a[href]") : null;
      for (let el: Element | null = target; el; el = el.parentElement) {
        const vid = el.getAttribute("data-vid");
        const flow =
          vid &&
          byVid
            .get(vid)
            ?.find(
              (f) =>
                f.trigger === trigger &&
                (!(event instanceof KeyboardEvent) || (f.key ?? "Enter") === event.key),
            );
        if (!flow) continue;
        if (trigger === "hover" || trigger === "press") {
          if (active.has(flow.flowId)) return;
          active.set(flow.flowId, {
            flow,
            element: el,
            pointer: (event as PointerEvent).pointerId,
          });
        }
        if (trigger === "keydown") boundKeys.add(event);
        if (anchor || trigger === "submit") event.preventDefault();
        notify({ type: "flow:trigger", flowId: flow.flowId });
        return;
      }
      // Page handlers (even those stopping propagation) do not count as a click flow.
      if (trigger === "click") notify({ type: "flow:miss" });
      if (anchor && isInternalLink(anchor.getAttribute("href") ?? "")) {
        event.preventDefault();
        const vid = anchor.getAttribute("data-vid");
        notify({ type: "flow:linkWarning", vid: vid && /^[0-9a-z]{8}$/.test(vid) ? vid : null });
      }
    }
    for (const type of ["click", "submit", "keydown", "pointerover", "pointerdown"])
      win.addEventListener(type, intercept, { capture: true, signal });
    win.addEventListener(
      "keydown",
      (event) => {
        if (boundKeys.has(event)) return;
        const key = viewerShortcut(event);
        if (key) notify({ type: "flow:key", key });
      },
      { signal },
    );
    for (const type of ["pointerout", "pointerup", "pointercancel", "blur"])
      win.addEventListener(type, release, { capture: true, signal });
    return new Set(byVid.keys());
  };
}
