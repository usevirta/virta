import type { SmartElement } from "@virta/runtime/protocol";

type Pair = { first?: SmartElement; last?: SmartElement };

// Pair repeated vids in document order (the parser can clone a formatting element).
export function matchElements(first: SmartElement[], last: SmartElement[]): Pair[] {
  const pending = new Map<string, SmartElement[]>();
  for (const element of first) {
    const queue = pending.get(element.vid) ?? [];
    queue.push(element);
    pending.set(element.vid, queue);
  }
  const pairs = last.map((element) => ({
    first: pending.get(element.vid)?.shift(),
    last: element,
  }));
  return [
    ...Array.from(pending.values())
      .flat()
      .map((element) => ({ first: element })),
    ...pairs,
  ];
}

export function flip(first: SmartElement, last: SmartElement) {
  return `translate(${first.x - last.x}px, ${first.y - last.y}px) scale(${first.width / last.width}, ${first.height / last.height})`;
}

function escape(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

// Only numbers and browser-serialized timing functions go into the stylesheet. The original
// page never supplies HTML. Even the escaped declarations live inside a scriptless, opaque
// document whose policy prohibits network requests.
function overlayDocument(pairs: Pair[], duration: number, easing: string) {
  const rules: string[] = [];
  const content = pairs
    .map(({ first, last }, i) => {
      const el = last ?? first;
      if (!el) return "";
      const transform = first && last ? flip(first, last) : "none";
      rules.push(
        `@keyframes f${i}{from{transform:${transform};opacity:${first?.opacity ?? 0}}to{transform:none;opacity:${last?.opacity ?? 0}}}`,
      );
      const style = `position:absolute;left:${el.x}px;top:${el.y}px;width:${el.width}px;height:${el.height}px;transform-origin:0 0;animation:f${i} ${duration}ms ${easing} both`;
      const paint = escape(el.css) + ";box-sizing:border-box;width:100%;height:100%";
      const clone = el.image
        ? `<img alt="" src="${escape(el.image)}" style="${paint}">`
        : `<div style="${paint}">${escape(el.text)}</div>`;
      return `<div data-vid="${escape(el.vid)}" style="${escape(style)}">${clone}</div>`;
    })
    .join("");
  return `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none';img-src data:;style-src 'unsafe-inline';base-uri 'none';form-action 'none'"><style>body{margin:0;overflow:hidden}${rules.join("")}</style>${content}`;
}

export type Collect = () => Promise<SmartElement[]>;
export async function smartOverlay(
  incoming: HTMLElement,
  outgoing: HTMLElement,
  collect: Map<number, Collect>,
  duration: number,
  easing: string,
  signal: AbortSignal,
) {
  // Convert the two iframe-local boxes into unscaled device coordinates, including
  // any centering or sheet/drawer placement applied by the viewer.
  const read = async (layer: HTMLElement) => {
    const elements = await collect.get(Number(layer.dataset.layer))?.();
    const page = layer.querySelector("iframe");
    if (!elements || !page || signal.aborted) return [];
    const stage = layer.getBoundingClientRect();
    const box = page.getBoundingClientRect();
    if (!stage.width || !box.width) return [];
    const zoom = layer.offsetWidth / stage.width;
    const scale = (box.width * zoom) / page.offsetWidth;
    return elements.map((el) => ({
      ...el,
      x: (box.left - stage.left) * zoom + el.x * scale,
      y: (box.top - stage.top) * zoom + el.y * scale,
      width: el.width * scale,
      height: el.height * scale,
    }));
  };
  const [first, last] = await Promise.all([read(outgoing), read(incoming)]);
  if (signal.aborted || !first?.length || !last?.length) return null;
  const pairs = matchElements(first, last);
  if (!pairs.some((pair) => pair.first && pair.last)) return null;
  const overlay = document.createElement("iframe");
  overlay.setAttribute("sandbox", "");
  overlay.inert = true;
  overlay.setAttribute("aria-hidden", "true");
  overlay.className = "pv-smart";
  // WAAPI parses and canonicalizes a single easing, rejecting arbitrary CSS.
  const timing = new KeyframeEffect(null, [], { easing }).getTiming().easing ?? "linear";
  overlay.srcdoc = overlayDocument(pairs, duration, timing);
  const loaded = await new Promise<boolean>((resolve) => {
    const finish = (ok: boolean) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
      resolve(ok);
    };
    const cancel = () => finish(false);
    const timer = setTimeout(cancel, 500);
    signal.addEventListener("abort", cancel, { once: true });
    overlay.onload = () => finish(true);
    incoming.parentElement?.append(overlay);
  });
  if (!loaded || signal.aborted) {
    overlay.remove();
    return null;
  }
  return overlay;
}
