/**
 * `getElementInfo` of the built runtime inside a sandboxed srcdoc frame: the visual editor's
 * panels read the rendered element through it.
 */
import { afterEach, describe, expect, inject, it, vi } from "vitest";
import { MAX_INSPECTED_LENGTH, MAX_INSPECTED_PROPERTIES } from "./messages";
import { hostMessage, postToFrame, readFrameMessage } from "./protocol";
import type { ElementInfoMessage, FrameMessage, HostMessageBody } from "./protocol";

const bundle = inject("runtimeBundle").replace(/<\/(script)/gi, "<\\/$1");
const FRAME_ID = "frame-1";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

async function mountFrame(head: string, body: string) {
  const iframe = document.createElement("iframe");
  iframe.setAttribute("sandbox", "allow-scripts allow-forms");
  iframe.style.cssText = "width:400px;height:300px;border:0;display:block";
  const messages: FrameMessage[] = [];
  const send = (message: HostMessageBody) => {
    postToFrame(iframe.contentWindow!, hostMessage(FRAME_ID, message));
  };
  const onMessage = (event: MessageEvent) => {
    const message = readFrameMessage(event, { source: iframe.contentWindow, frameId: FRAME_ID });
    if (!message) return;
    messages.push(message);
    if (message.type === "ready") send({ type: "init" });
  };
  window.addEventListener("message", onMessage);
  iframe.srcdoc = `<!doctype html><html><head><script>${bundle}</script>${head}</head><body>${body}</body></html>`;
  document.body.append(iframe);
  cleanups.push(() => {
    window.removeEventListener("message", onMessage);
    iframe.remove();
  });
  await vi.waitFor(() => expect(messages.some((m) => m.type === "ready")).toBe(true));
  const ask = async (seq: number, vid: string, properties: string[]) => {
    send({ type: "getElementInfo", seq, vid, properties });
    let answer: ElementInfoMessage | undefined;
    await vi.waitFor(() => {
      answer = messages.find(
        (m): m is ElementInfoMessage => m.type === "elementInfo" && m.seq === seq,
      );
      expect(answer).toBeDefined();
    });
    return answer!;
  };
  return { ask, send };
}

const STYLE = `<style>
  body { margin: 0 }
  .row { display: flex; flex-direction: column; padding: 4px }
  .virta-b2c3d4e5 { padding: 8px 12px; color: rgb(10, 20, 30); width: 120px; --brand: #5b3df5 }
</style>`;

const PAGE =
  '<div class="row" data-vid="a1b2c3d4">' +
  '<a class="cta virta-b2c3d4e5" href="/pricing" data-vid="b2c3d4e5">Buy <b>now</b></a>' +
  '<p data-vid="c3d4e5f6">Plain text</p>' +
  "</div>";

describe("getElementInfo", () => {
  it("returns the computed styles asked for, with tag, attributes, text and parent layout", async () => {
    const h = await mountFrame(STYLE, PAGE);
    const answer = await h.ask(1, "b2c3d4e5", [
      "padding-top",
      "padding-left",
      "color",
      "width",
      "display",
      "--brand",
    ]);
    expect(answer.frameId).toBe(FRAME_ID);
    expect(answer.info).toMatchObject({
      vid: "b2c3d4e5",
      tag: "a",
      attributes: [
        { name: "class", value: "cta virta-b2c3d4e5" },
        { name: "href", value: "/pricing" },
        { name: "data-vid", value: "b2c3d4e5" },
      ],
      text: "Buy now",
      textOnly: false,
      styles: {
        "padding-top": "8px",
        "padding-left": "12px",
        color: "rgb(10, 20, 30)",
        width: "120px",
        // A flex item is blockified.
        display: "block",
        "--brand": "#5b3df5",
      },
      parent: { tag: "div", display: "flex", flexDirection: "column" },
    });
    // Border box: the 120px content box plus 12px padding on each side.
    expect(answer.info?.rect).toMatchObject({ x: 4, y: 4, width: 144 });
  });

  it("reports text-only elements and follows sheets swapped in later", async () => {
    const h = await mountFrame(`${STYLE}<style data-virta-sheet="managed"></style>`, PAGE);
    const before = await h.ask(1, "c3d4e5f6", ["font-weight"]);
    expect(before.info).toMatchObject({ text: "Plain text", textOnly: true });
    expect(before.info?.styles).toEqual({ "font-weight": "400" });
    h.send({ type: "replaceSheet", id: "managed", css: ".virta-c3d4e5f6 { font-weight: 700 }" });
    // The element does not carry the class yet: only the sheet changed.
    const unchanged = await h.ask(2, "c3d4e5f6", ["font-weight"]);
    expect(unchanged.info?.styles).toEqual({ "font-weight": "400" });
    h.send({
      type: "replaceSheet",
      id: "managed",
      css: "[data-vid=c3d4e5f6] { font-weight: 700 }",
    });
    const after = await h.ask(3, "c3d4e5f6", ["font-weight"]);
    expect(after.info?.styles).toEqual({ "font-weight": "700" });
  });

  it("answers null for a vid no element carries", async () => {
    const h = await mountFrame(STYLE, PAGE);
    const answer = await h.ask(7, "ffffffff", ["color"]);
    expect(answer.info).toBeNull();
  });

  it("bounds what it sends: property count and value lengths", async () => {
    const long = "x".repeat(MAX_INSPECTED_LENGTH + 50);
    const h = await mountFrame(STYLE, `<p data-vid="d4e5f6a7" title="${long}">${long}</p>`);
    const names = Array.from({ length: MAX_INSPECTED_PROPERTIES + 10 }, (_, i) => `--p${i}`);
    const answer = await h.ask(2, "d4e5f6a7", names);
    expect(Object.keys(answer.info!.styles)).toHaveLength(MAX_INSPECTED_PROPERTIES);
    expect(answer.info!.text).toHaveLength(MAX_INSPECTED_LENGTH);
    const title = answer.info!.attributes.find((attribute) => attribute.name === "title");
    expect(title?.value).toHaveLength(MAX_INSPECTED_LENGTH);
  });
});
