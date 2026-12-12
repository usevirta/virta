/**
 * Edit mode selection of the built runtime inside a sandboxed srcdoc frame: real pointer input
 * reaches the frame through the parent page, as on the board.
 */
import { afterEach, describe, expect, inject, it, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { hostMessage, postToFrame, readFrameMessage } from "./protocol";
import type { FrameMessage, HostMessageBody } from "./protocol";

const bundle = inject("runtimeBundle").replace(/<\/(script)/gi, "<\\/$1");
const FRAME_ID = "frame-1";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

/** A 400×300 frame whose page counts the clicks its own scripts receive. */
async function mountFrame(body: string) {
  const iframe = document.createElement("iframe");
  iframe.setAttribute("sandbox", "allow-scripts allow-forms");
  iframe.style.cssText = "width:400px;height:300px;border:0;display:block";
  const messages: FrameMessage[] = [];
  const pageData: unknown[] = [];
  const send = (message: HostMessageBody) => {
    postToFrame(iframe.contentWindow!, hostMessage(FRAME_ID, message));
  };
  const onMessage = (event: MessageEvent) => {
    if (event.source !== iframe.contentWindow) return;
    const message = readFrameMessage(event, { source: iframe.contentWindow, frameId: FRAME_ID });
    if (!message) {
      pageData.push(event.data);
      return;
    }
    messages.push(message);
    if (message.type === "ready") send({ type: "init" });
  };
  window.addEventListener("message", onMessage);
  iframe.srcdoc = `<!doctype html><html><head><script>${bundle}</script><style>
    body { margin: 0 } #title { margin: 0; height: 60px } #extra { height: 40px }
  </style></head><body>${body}<script>
    addEventListener("click", () => parent.postMessage("page-click", "*"));
    const extra = document.createElement("div");
    extra.id = "extra";
    document.body.append(extra);
  </script></body></html>`;
  document.body.append(iframe);
  cleanups.push(() => {
    window.removeEventListener("message", onMessage);
    iframe.remove();
  });
  await vi.waitFor(() => expect(messages.some((m) => m.type === "ready")).toBe(true));
  const selected = () =>
    messages.filter((m): m is Extract<FrameMessage, { type: "elementSelected" }> => {
      return m.type === "elementSelected";
    });
  return { iframe, messages, pageData, send, selected };
}

const PAGE = '<h1 id="title" data-vid="a1b2c3d4">Pricing</h1>';

describe("edit mode selection", () => {
  it("reports the vid, rect and tag of the clicked element, hidden from page scripts", async () => {
    const h = await mountFrame(PAGE);
    h.send({ type: "setMode", mode: "edit" });
    await userEvent.click(h.iframe, { position: { x: 20, y: 20 } });
    await vi.waitFor(() => expect(h.selected()).toHaveLength(1));
    expect(h.selected()[0]).toMatchObject({
      frameId: FRAME_ID,
      vid: "a1b2c3d4",
      tag: "h1",
      rect: { x: 0, y: 0, width: 400, height: 60 },
    });
    expect(h.pageData).toEqual([]);
  });

  it("signals an element that page script created with a null vid", async () => {
    const h = await mountFrame(PAGE);
    h.send({ type: "setMode", mode: "edit" });
    await userEvent.click(h.iframe, { position: { x: 20, y: 80 } });
    await vi.waitFor(() => expect(h.selected()).toHaveLength(1));
    expect(h.selected()[0]).toMatchObject({ vid: null, tag: "div", rect: { y: 60, height: 40 } });
  });

  it("selects the element at a point on request", async () => {
    const h = await mountFrame(PAGE);
    h.send({ type: "setMode", mode: "edit" });
    h.send({ type: "selectAt", x: 10, y: 10 });
    await vi.waitFor(() => expect(h.selected()).toHaveLength(1));
    expect(h.selected()[0]?.vid).toBe("a1b2c3d4");
  });

  it("lets clicks that scripts dispatch reach the page in edit mode", async () => {
    const h = await mountFrame(
      PAGE +
        '<script>addEventListener("message", (e) => { if (e.data === "go") document.getElementById("title").click(); })</script>',
    );
    h.send({ type: "setMode", mode: "edit" });
    h.iframe.contentWindow?.postMessage("go", "*");
    await vi.waitFor(() => expect(h.pageData).toEqual(["page-click"]));
    expect(h.selected()).toEqual([]);
  });

  it("lets clicks through to the page outside edit mode and forwards Escape", async () => {
    const h = await mountFrame(PAGE);
    h.send({ type: "setMode", mode: "interact" });
    await userEvent.click(h.iframe, { position: { x: 20, y: 20 } });
    await vi.waitFor(() => expect(h.pageData).toEqual(["page-click"]));
    expect(h.selected()).toEqual([]);
    await userEvent.keyboard("{Escape}");
    await vi.waitFor(() => expect(h.messages.some((m) => m.type === "escape")).toBe(true));
  });
});

it("reports the element and menu location of an edit-mode context click", async () => {
  const h = await mountFrame(
    '<input id="title" style="margin:0;width:100px" type="checkbox" data-vid="abcd1234">',
  );
  h.send({ type: "setMode", mode: "edit" });
  await userEvent.click(h.iframe, { button: "right", position: { x: 10, y: 15 } });
  await vi.waitFor(() =>
    expect(h.selected().at(-1)).toMatchObject({
      vid: "abcd1234",
      tag: "input",
      menu: { inputType: "checkbox", x: 10, y: 15 },
    }),
  );
});
