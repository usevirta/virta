import { domResult, MAX_DOM_NODES } from "@virta/schema/queues";
import type { Page } from "playwright";

// This function runs inside the replayed srcdoc. Keep its dependencies local.
export function collectDom(limit: number) {
  const nodes = [];
  const indexes = new Map<Element, number>();
  const walker = document.createTreeWalker(document, NodeFilter.SHOW_ELEMENT);
  let truncated = false;
  for (let current = walker.nextNode(); current; current = walker.nextNode()) {
    const el = current as Element;
    const vid = el.getAttribute("data-vid");
    if (!vid) continue;
    if (nodes.length === limit) {
      truncated = true;
      break;
    }
    let parent = el.parentElement;
    while (parent && !indexes.has(parent)) parent = parent.parentElement;
    indexes.set(el, nodes.length);
    const { x, y, width, height } = el.getBoundingClientRect();
    const text = (el instanceof HTMLElement ? el.innerText : (el.textContent ?? "")).trim();
    nodes.push({
      vid: vid.slice(0, 128),
      parent: parent ? (indexes.get(parent) ?? null) : null,
      text: text.slice(0, 512),
      rect: { x, y, width, height },
      role: el.getAttribute("role")?.slice(0, 64) ?? "generic",
      name: el.getAttribute("aria-label")?.slice(0, 256) ?? "",
    });
  }
  return { nodes, truncated };
}

export async function pageDom(page: Page) {
  const frame = page.mainFrame().childFrames()[0];
  if (!frame) throw new Error("Missing frame");
  const result = domResult.parse(await frame.evaluate(collectDom, MAX_DOM_NODES));
  if (!result.nodes.length) return result;
  // Use Chromium's computed accessible names, including native labels and aria-labelledby.
  const session = await page.context().newCDPSession(page);
  const tree = await session.send("Page.getFrameTree");
  const child = tree.frameTree.childFrames?.[0]?.frame;
  if (!child) throw new Error("Missing document");
  const snapshot = await session.send("DOMSnapshot.captureSnapshot", { computedStyles: [] });
  const doc = snapshot.documents.find((d) => snapshot.strings[d.frameId] === child.id);
  if (!doc) throw new Error("Missing sandbox document");
  const ax = await session.send("Accessibility.getFullAXTree", { frameId: child.id });
  const byId = new Map(ax.nodes.map((n) => [n.backendDOMNodeId, n]));
  let index = 0;
  for (const [i, attrs] of doc.nodes.attributes?.entries() ?? []) {
    const item = result.nodes[index];
    if (!item) break;
    const key = attrs.findIndex((key, j) => j % 2 === 0 && snapshot.strings[key] === "data-vid");
    if (key < 0 || snapshot.strings[attrs[key + 1]!] !== item.vid) continue;
    index++;
    const a = byId.get(doc.nodes.backendNodeId?.[i]);
    if (typeof a?.name?.value === "string") item.name = a.name.value.slice(0, 256);
    if (typeof a?.role?.value === "string") item.role = a.role.value.slice(0, 64);
  }
  return result;
}
