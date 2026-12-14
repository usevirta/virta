/**
 * The built runtime bundle inside a sandboxed srcdoc frame (opaque origin), loaded in `<head>`
 * before page content as in production (M1-18).
 */
import { afterEach, describe, expect, inject, it, vi } from "vitest";
import { hostMessage, MAX_RECTS, postToFrame, readFrameMessage } from "./protocol";
import type { FrameMessage } from "./protocol";

const bundle = inject("runtimeBundle").replace(/<\/(script)/gi, "<\\/$1");

interface Harness {
  iframe: HTMLIFrameElement;
  /** Protocol messages accepted from the frame. */
  messages: FrameMessage[];
  /** Raw data posted by page scripts for the test. */
  pageData: unknown[];
  send(frameId: string, body: Parameters<typeof hostMessage>[1]): void;
  load(body: string): void;
  /** Posts plain data to page scripts (not a protocol message). */
  toPage(data: unknown): void;
}

const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) {
    cleanup();
  }
});

function frameDocument(body: string, head = "", icons = ""): string {
  return `<!doctype html><html ${icons}><head><meta charset="utf-8"><script>${bundle}</script>${head}</head><body>${body}</body></html>`;
}

/** Mounts a frame; with `autoInit` the host answers every `ready` with `init(frameId)`. */
function mountFrame(
  body: string,
  options: { frameId?: string; autoInit?: boolean; head?: string; icons?: string } = {},
): Harness {
  const frameId = options.frameId ?? "frame-1";
  const iframe = document.createElement("iframe");
  iframe.setAttribute("sandbox", "allow-scripts allow-forms");
  iframe.name = "target";
  const harness: Harness = {
    iframe,
    messages: [],
    pageData: [],
    send(id, message) {
      postToFrame(iframe.contentWindow!, hostMessage(id, message));
    },
    load(html) {
      iframe.srcdoc = frameDocument(html, options.head, options.icons);
    },
    toPage(data) {
      iframe.contentWindow!.postMessage(data, "*");
    },
  };
  const onMessage = (event: MessageEvent) => {
    if (event.source !== iframe.contentWindow) {
      return;
    }
    const message = readFrameMessage(event, { source: iframe.contentWindow, frameId });
    if (!message) {
      harness.pageData.push(event.data);
      return;
    }
    harness.messages.push(message);
    if (message.type === "ready" && options.autoInit !== false) {
      harness.send(frameId, { type: "init" });
    }
  };
  window.addEventListener("message", onMessage);
  harness.load(body);
  document.body.append(iframe);
  cleanups.push(() => {
    window.removeEventListener("message", onMessage);
    iframe.remove();
  });
  return harness;
}

const ofType = <T extends FrameMessage["type"]>(messages: FrameMessage[], type: T) =>
  messages.filter((m): m is Extract<FrameMessage, { type: T }> => m.type === type);

describe("runtime in a sandboxed frame", () => {
  it("inlines a manifest SVG with the color inherited from its host", async () => {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg"><path fill="none" stroke="black" d="M0 0L10 10"/></svg>';
    const url = "data:image/svg+xml," + encodeURIComponent(svg);
    const h = mountFrame(
      `<div style="color:rgb(24, 42, 60)"><virta-icon name="ui/arrow-right"></virta-icon></div>
      <script>const icon=document.querySelector('virta-icon');
      const check=() => {const path=icon.querySelector('svg path'); if(path) parent.postMessage([getComputedStyle(path).stroke,getComputedStyle(path).fill],'*')}; new MutationObserver(check).observe(icon,{childList:true}); check();</script>`,
      { icons: `data-virta-icons='${JSON.stringify({ "ui/arrow-right": url })}'` },
    );
    await vi.waitFor(() => expect(h.pageData).toContainEqual(["rgb(24, 42, 60)", "none"]));
  });

  it("leaves an unknown icon empty and reports its name to the host", async () => {
    const h = mountFrame(
      `<virta-icon name="ui/missing"></virta-icon><script>parent.postMessage(document.querySelector('virta-icon').childNodes.length,'*')</script>`,
    );
    await vi.waitFor(() =>
      expect(h.messages).toContainEqual(
        expect.objectContaining({
          type: "error",
          kind: "warning",
          message: "ui/missing",
        }),
      ),
    );
    expect(h.pageData).toContain(0);
  });

  it("runs in an opaque origin where native storage is unavailable", async () => {
    const h = mountFrame(`<script>parent.postMessage({ origin: location.origin }, "*")</script>`);
    await vi.waitFor(() => expect(h.pageData).toEqual([{ origin: "null" }]));
  });

  it("reports a thrown error with message and stack", async () => {
    const h = mountFrame(
      `<script>function explode() { throw new Error("boom"); } explode();</script>`,
    );
    await vi.waitFor(() => expect(ofType(h.messages, "error")).toHaveLength(1));
    const [error] = ofType(h.messages, "error");
    expect(error).toMatchObject({ frameId: "frame-1", kind: "error", source: "about:srcdoc" });
    expect(error?.message).toContain("boom");
    expect(error?.stack).toContain("Error: boom");
    expect(error?.stack).toContain("explode");
    expect(error?.line).toBeGreaterThan(0);
  });

  it("queues errors raised before init and delivers them after", async () => {
    const h = mountFrame(`<script>Promise.reject(new TypeError("early"));</script>`, {
      autoInit: false,
    });
    await vi.waitFor(() => expect(ofType(h.messages, "ready")).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(ofType(h.messages, "error")).toEqual([]);

    h.send("frame-1", { type: "init" });
    await vi.waitFor(() =>
      expect(ofType(h.messages, "error")).toEqual([
        expect.objectContaining({
          kind: "unhandledrejection",
          message: "Uncaught (in promise) TypeError: early",
        }),
      ]),
    );
  });

  it("provides per-frame in-memory storage that resets on reload", async () => {
    const page = `<script>
      const before = localStorage.getItem("visits");
      localStorage.setItem("visits", 1);
      sessionStorage.session = "s";
      parent.postMessage({
        before,
        visits: localStorage.getItem("visits"),
        length: localStorage.length,
        key: localStorage.key(0),
        session: sessionStorage.getItem("session"),
        separate: localStorage.getItem("session"),
        isStorage: localStorage instanceof Storage && sessionStorage instanceof Storage,
      }, "*");
    </script>`;
    const expected = {
      before: null,
      visits: "1",
      length: 1,
      key: "visits",
      session: "s",
      separate: null,
      isStorage: true,
    };
    const h = mountFrame(page);
    const other = mountFrame(page, { frameId: "frame-2" });
    await vi.waitFor(() => expect(h.pageData).toEqual([expected]));
    await vi.waitFor(() => expect(other.pageData).toEqual([expected]));

    h.load(page);
    await vi.waitFor(() => expect(h.pageData).toEqual([expected, expected]));
  });

  it("ignores messages from unexpected sources and other frame ids", async () => {
    // The page forges an init to itself before the host sends the real one.
    const h = mountFrame(
      `<script>
        postMessage({ channel: "virta", v: 1, type: "init", frameId: "forged" }, "*");
        setTimeout(() => parent.postMessage("forged-sent", "*"), 50);
      </script>`,
      { autoInit: false },
    );
    await vi.waitFor(() => expect(h.pageData).toContain("forged-sent"));
    h.send("frame-1", { type: "init" });
    h.send("forged", { type: "ping", seq: 1 });
    h.send("frame-1", { type: "ping", seq: 2 });
    await vi.waitFor(() => expect(ofType(h.messages, "pong")).toHaveLength(1));
    expect(ofType(h.messages, "pong")[0]).toMatchObject({ frameId: "frame-1", seq: 2 });

    // A sibling frame addressing the runtime directly is ignored too.
    const sibling = document.createElement("iframe");
    sibling.setAttribute("sandbox", "allow-scripts");
    sibling.srcdoc = `<script>
      parent.frames["target"].postMessage({ channel: "virta", v: 1, type: "ping", frameId: "frame-1", seq: 3 }, "*");
    </script>`;
    document.body.append(sibling);
    cleanups.push(() => sibling.remove());
    await new Promise((resolve) => setTimeout(resolve, 100));
    h.send("frame-1", { type: "ping", seq: 4 });
    await vi.waitFor(() => expect(ofType(h.messages, "pong")).toHaveLength(2));
    expect(ofType(h.messages, "pong").map((m) => m.seq)).toEqual([2, 4]);
  });

  it("hides protocol messages from page scripts", async () => {
    const h = mountFrame(
      `<script>addEventListener("message", (e) => parent.postMessage({ seen: e.data }, "*"));</script>`,
    );
    await vi.waitFor(() => expect(ofType(h.messages, "ready")).toHaveLength(1));
    h.send("frame-1", { type: "ping", seq: 1 });
    await vi.waitFor(() => expect(ofType(h.messages, "pong")).toHaveLength(1));
    expect(h.pageData).toEqual([]);
  });
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("generated downloads", () => {
  const restricted = `<meta http-equiv="Content-Security-Policy" content="connect-src https://render.virta.test">`;

  it.each(["", restricted])("forwards the appended canvas link once with head %j", async (head) => {
    const h = mountFrame(
      `<canvas width="2" height="2"></canvas><script>
        const c = document.querySelector("canvas"), name = "card";
        c.toBlob(blob => {
          if (!blob) return;
          const url = URL.createObjectURL(blob), link = document.createElement("a");
          link.download = name + ".png"; link.href = url; document.body.appendChild(link);
          link.click(); link.remove();
          setTimeout(() => URL.revokeObjectURL(url), 2000);
          blob.arrayBuffer().then(bytes => parent.postMessage(bytes, "*"));
        }, "image/png");
      </script>`,
      { head },
    );
    await vi.waitFor(() => {
      expect(h.pageData[0]).toBeInstanceOf(ArrayBuffer);
      expect(ofType(h.messages, "download")).toHaveLength(1);
    });
    const [file] = ofType(h.messages, "download");
    expect(file).toMatchObject({ name: "card.png", mime: "image/png" });
    expect(new Uint8Array(file!.data)).toEqual(new Uint8Array(h.pageData[0] as ArrayBuffer));
  });

  it.each(["", restricted])("forwards a detached data link once with head %j", async (head) => {
    const h = mountFrame(
      `<script>
        const link = document.createElement("a");
        link.download = "bytes.bin";
        link.href = "data:application/octet-stream;base64,AAH/";
        link.click();
      </script>`,
      { head },
    );
    await vi.waitFor(() => expect(ofType(h.messages, "download")).toHaveLength(1));
    const [file] = ofType(h.messages, "download");
    expect(file).toMatchObject({ name: "bytes.bin", mime: "application/octet-stream" });
    expect([...new Uint8Array(file!.data)]).toEqual([0, 1, 255]);
  });

  it("uses the enclosing link and a fallback name for an empty download attribute", async () => {
    const h = mountFrame(
      `<a download href="data:text/plain,a%20b"><span>Save</span></a>
       <script>document.querySelector("span").click()</script>`,
      { head: restricted },
    );
    await vi.waitFor(() => expect(ofType(h.messages, "download")).toHaveLength(1));
    const [file] = ofType(h.messages, "download");
    expect(file).toMatchObject({ name: "download", mime: "text/plain" });
    expect(new TextDecoder().decode(file!.data)).toBe("a b");
  });

  it("honours page cancellation on both attached and detached links", async () => {
    const h = mountFrame(`<a download href="data:text/plain,skip"></a><script>
      const link = document.querySelector("a");
      link.onclick = event => {
        parent.postMessage(event.defaultPrevented, "*");
        event.preventDefault();
      };
      link.click();
      link.remove();
      link.click();
    </script>`);
    await vi.waitFor(() => expect(h.pageData).toEqual([false, false]));
    await sleep(50);
    expect(ofType(h.messages, "download")).toEqual([]);
  });

  it("leaves https downloads to the browser", async () => {
    const h = mountFrame(`<a download href="https://example.com/card.png"></a><script>
      // Observe the end of bubbling and cancel the navigation in the test.
      addEventListener("click", () => addEventListener("click", event => {
        parent.postMessage(event.defaultPrevented, "*");
        event.preventDefault();
      }, { once: true }), true);
      document.querySelector("a").click();
    </script>`);
    await vi.waitFor(() => expect(h.pageData).toEqual([false]));
    expect(ofType(h.messages, "download")).toEqual([]);
  });
});

/** Page script answering `{ run: "<expression>" }` with `{ result }`. */
const evaluator = `<script>
  addEventListener("message", (e) => {
    if (e.data && typeof e.data.run === "string") {
      parent.postMessage({ result: new Function("return " + e.data.run)() }, "*");
    }
  });
</script>`;

async function evaluate(h: Harness, expression: string): Promise<unknown> {
  const before = h.pageData.length;
  h.toPage({ run: expression });
  await vi.waitFor(() => expect(h.pageData.length).toBeGreaterThan(before));
  return (h.pageData[before] as { result: unknown }).result;
}

const lastSize = (h: Harness) => ofType(h.messages, "size").at(-1);

describe("document size", () => {
  it("reports the content height on load and after the content grows", async () => {
    const h = mountFrame(`<div style="height: 300px"></div>${evaluator}`, {
      head: "<style>body { margin: 0 }</style>",
    });
    await vi.waitFor(() => expect(lastSize(h)).toMatchObject({ height: 300 }));
    expect(lastSize(h)?.width).toBe(h.iframe.clientWidth);

    await evaluate(
      h,
      `document.body.append(Object.assign(document.createElement("div"), { style: "height: 200px" })), 1`,
    );
    await vi.waitFor(() => expect(lastSize(h)).toMatchObject({ height: 500 }));
  });

  it("counts body margins and overflowing descendants", async () => {
    const h = mountFrame(
      `<div style="height: 50px"><div style="height: 400px"></div></div><p style="margin: 0">x</p>`,
      { head: "<style>body { margin: 10px 0 30px } p { line-height: 20px }</style>" },
    );
    // 10 + max(50 + 20, overflow 400) + 30
    await vi.waitFor(() => expect(lastSize(h)).toMatchObject({ height: 440 }));
  });

  it("settles when the frame is resized to the reported height", async () => {
    const h = mountFrame(`<div style="height: 300px"></div>${evaluator}`);
    await vi.waitFor(() => expect(lastSize(h)).toBeDefined());
    const height = lastSize(h)!.height;
    expect(height).toBeGreaterThan(300);

    h.iframe.style.height = `${height}px`;
    await sleep(300);
    h.iframe.style.height = "1000px";
    await sleep(300);
    expect(ofType(h.messages, "size").map((m) => m.height)).toEqual([height]);

    // A tall frame still reports a shrinking document.
    await evaluate(h, `document.querySelector("div").style.height = "100px", 1`);
    await vi.waitFor(() => expect(lastSize(h)?.height).toBe(height - 200));
  });

  it("does not grow content sized to the viewport", async () => {
    const h = mountFrame(`<main style="min-height: 100vh">x</main>`, {
      head: "<style>body { margin: 0 }</style>",
    });
    h.iframe.style.height = "200px";
    await vi.waitFor(() => expect(lastSize(h)?.height).toBe(200));
    for (let i = 0; i < 3; i++) {
      h.iframe.style.height = `${lastSize(h)!.height}px`;
      await sleep(100);
    }
    expect(lastSize(h)?.height).toBe(200);
  });
});

describe("vid rects", () => {
  const page = `
    <div data-vid="aaaaaaaa" style="height: 100px; margin-top: 20px">
      <span data-vid="bbbbbbbb">text</span>
    </div>
    <p data-vid="hidden00" style="display: none">hidden</p>
    <i data-vid="dup00000">one</i><i data-vid="dup00000">two</i>
    <div style="height: 2000px"></div>
    ${evaluator}`;
  const head = "<style>body { margin: 0 } i { display: inline-block; width: 30px }</style>";

  it("maps every vid with a layout box to document relative rects", async () => {
    const h = mountFrame(page, { head });
    await vi.waitFor(() => expect(lastSize(h)).toBeDefined());
    await evaluate(h, "scrollTo(0, 50), scrollY");
    h.send("frame-1", { type: "requestRects", seq: 7 });
    await vi.waitFor(() => expect(ofType(h.messages, "rects")).toHaveLength(1));
    const [message] = ofType(h.messages, "rects");
    expect(message).toMatchObject({ seq: 7, truncated: false });
    expect(Object.keys(message!.rects).sort()).toEqual(["aaaaaaaa", "bbbbbbbb", "dup00000"]);
    expect(message!.rects["aaaaaaaa"]).toEqual([
      { x: 0, y: 20, width: h.iframe.clientWidth, height: 100 },
    ]);
    const dup = message!.rects["dup00000"]!;
    expect(dup).toHaveLength(2);
    expect(dup[1]!.x).toBeGreaterThan(dup[0]!.x);
  });

  it("sends updates on change while subscribed", async () => {
    const h = mountFrame(page, { head });
    await vi.waitFor(() => expect(lastSize(h)).toBeDefined());
    h.send("frame-1", { type: "subscribeRects", enabled: true });
    await vi.waitFor(() => expect(ofType(h.messages, "rects")).toHaveLength(1));
    expect(ofType(h.messages, "rects")[0]?.seq).toBeNull();

    await evaluate(h, `document.querySelector("[data-vid=hidden00]").style.display = "block", 1`);
    await vi.waitFor(() =>
      expect(ofType(h.messages, "rects").at(-1)?.rects["hidden00"]).toHaveLength(1),
    );

    h.send("frame-1", { type: "subscribeRects", enabled: false });
    await sleep(50);
    const count = ofType(h.messages, "rects").length;
    await evaluate(h, `document.body.prepend(document.createElement("hr")), 1`);
    await sleep(300);
    expect(ofType(h.messages, "rects")).toHaveLength(count);
  });

  it("caps very large maps and flags them as truncated", async () => {
    const h = mountFrame(
      `<script>
        for (let i = 0; i < ${MAX_RECTS + 10}; i++) {
          const el = document.createElement("b");
          el.dataset.vid = "v" + i;
          document.body.append(el, " ");
        }
      </script>`,
    );
    await vi.waitFor(() => expect(lastSize(h)).toBeDefined());
    h.send("frame-1", { type: "requestRects", seq: 1 });
    await vi.waitFor(() => expect(ofType(h.messages, "rects")).toHaveLength(1));
    const [message] = ofType(h.messages, "rects");
    expect(message?.truncated).toBe(true);
    expect(Object.keys(message!.rects)).toHaveLength(MAX_RECTS);
  });
});

describe("sheet hot swap", () => {
  const head = `<style data-virta-sheet="page">.box { color: rgb(255, 0, 0) }</style>`;
  const page = `<div class="box">x</div>${evaluator}<script>window.marker = Math.random();</script>`;
  const color = `getComputedStyle(document.querySelector(".box")).color`;

  it("replaces a managed sheet without reloading the page", async () => {
    const h = mountFrame(page, { head });
    await vi.waitFor(() => expect(lastSize(h)).toBeDefined());
    const marker = await evaluate(h, "marker");
    expect(await evaluate(h, color)).toBe("rgb(255, 0, 0)");

    h.send("frame-1", { type: "replaceSheet", id: "page", css: ".box { color: rgb(0, 0, 255) }" });
    await vi.waitFor(async () => expect(await evaluate(h, color)).toBe("rgb(0, 0, 255)"));
    expect(await evaluate(h, "marker")).toBe(marker);
    expect(ofType(h.messages, "ready")).toHaveLength(1);
  });

  it("treats the css as text and ignores unknown sheet ids", async () => {
    const h = mountFrame(page, { head });
    await vi.waitFor(() => expect(lastSize(h)).toBeDefined());
    h.send("frame-1", {
      type: "replaceSheet",
      id: "managed",
      css: ".box { color: rgb(0, 0, 255) }",
    });
    // Host messages are handled in order, before the page sees the next plain message.
    expect(await evaluate(h, color)).toBe("rgb(255, 0, 0)");

    h.send("frame-1", {
      type: "replaceSheet",
      id: "page",
      css: `</style><script>parent.postMessage("injected", "*")</script><style>.box { color: rgb(0, 128, 0) }`,
    });
    await vi.waitFor(async () =>
      expect(await evaluate(h, `document.querySelector("style").textContent.slice(0, 8)`)).toBe(
        "</style>",
      ),
    );
    // One invalid rule: the old color is gone, nothing new applies, no element was created.
    expect(await evaluate(h, color)).toBe("rgb(0, 0, 0)");
    expect(await evaluate(h, `document.querySelectorAll("script, style").length`)).toBe(4);
    await sleep(50);
    expect(h.pageData).not.toContain("injected");
  });
});

describe("thumbnails", () => {
  const decode = async (url: string) => {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d")!;
    context.drawImage(image, 0, 0);
    return { image, pixel: (x: number, y: number) => [...context.getImageData(x, y, 1, 1).data] };
  };
  const near = (actual: number[], expected: number[]) =>
    actual.every((value, index) => Math.abs(value - (expected[index] ?? 0)) <= 8);

  it("answers a capture with a bitmap of the viewport once the page is idle", async () => {
    const page = `<style>body { margin: 0; background: rgb(0, 0, 255) }</style>
      <div style="height: 50px; background: rgb(255, 0, 0)"></div>
      <script>parent.postMessage("secret-script-ran", "*")</script>`;
    const h = mountFrame(page);
    h.iframe.style.width = "200px";
    h.iframe.style.height = "100px";
    await vi.waitFor(() => expect(lastSize(h)).toBeDefined());
    h.pageData.length = 0;

    h.send("frame-1", { type: "capture", seq: 1 });
    h.send("frame-1", { type: "capture", seq: 2 });
    await vi.waitFor(() => expect(ofType(h.messages, "thumbnail")).toHaveLength(1), {
      timeout: 5000,
    });
    const [thumbnail] = ofType(h.messages, "thumbnail");
    // Only the latest request is answered.
    expect(thumbnail?.seq).toBe(2);
    expect(thumbnail?.image).toMatch(/^data:image\/(webp|png);base64,/);

    const { image, pixel } = await decode(thumbnail!.image);
    expect([image.naturalWidth, image.naturalHeight]).toEqual([200, 100]);
    expect(near(pixel(100, 20), [255, 0, 0, 255])).toBe(true);
    expect(near(pixel(100, 80), [0, 0, 255, 255])).toBe(true);
    // Drawing the copy ran none of the page scripts again.
    expect(h.pageData).toEqual([]);
  });

  it("inlines the pixels of canvases, which a clone loses", async () => {
    const page = `<style>body { margin: 0 }</style>
      <canvas id="c" width="20" height="20" style="display: block; width: 200px; height: 50px"></canvas>
      <script>
        const ctx = document.getElementById("c").getContext("2d");
        ctx.fillStyle = "rgb(0, 255, 0)";
        ctx.fillRect(0, 0, 20, 20);
      </script>`;
    const h = mountFrame(page);
    h.iframe.style.width = "200px";
    h.iframe.style.height = "100px";
    await vi.waitFor(() => expect(lastSize(h)).toBeDefined());
    h.send("frame-1", { type: "capture", seq: 7 });
    await vi.waitFor(() => expect(ofType(h.messages, "thumbnail")).toHaveLength(1), {
      timeout: 5000,
    });
    const { pixel } = await decode(ofType(h.messages, "thumbnail")[0]!.image);
    expect(near(pixel(100, 25), [0, 255, 0, 255])).toBe(true);
  });

  it("sends nothing until asked", async () => {
    const h = mountFrame(`<div style="height: 50px"></div>`);
    await vi.waitFor(() => expect(lastSize(h)).toBeDefined());
    await sleep(800);
    expect(ofType(h.messages, "thumbnail")).toEqual([]);
  });
});

it("runs page handlers before flow notifications, blocks internal navigation, and fires a delay once", async () => {
  const h =
    mountFrame(`<button data-vid="button01">Go</button><a data-vid="link0001" href="next.html#away">Next</a>
    <a id="fragment" href="#section">Section</a>
  <script>
    document.querySelector("button").onclick=()=>parent.postMessage("page click","*");
    document.querySelector("#fragment").onclick=e=>{
      parent.postMessage({fragmentPrevented:e.defaultPrevented},"*");
      e.preventDefault();
    };
    onmessage=e=>{if(e.data==="exercise"){document.querySelector("button").click();document.querySelector("a").click();document.querySelector("#fragment").click();}};
  </script>`);
  const order: string[] = [];
  const listen = (e: MessageEvent) => {
    if (e.source === h.iframe.contentWindow) {
      if (e.data === "page click") order.push("page");
      if (
        (e.data as { type?: string }).type === "flow:trigger" &&
        (e.data as { flowId?: string }).flowId === "click0000001"
      )
        order.push("flow");
    }
  };
  window.addEventListener("message", listen);
  cleanups.push(() => window.removeEventListener("message", listen));
  await vi.waitFor(() => expect(lastSize(h)).toBeDefined());
  const flows = [
    { flowId: "click0000001", vid: "button01", trigger: "click" },
    { flowId: "delay0000001", vid: "button01", trigger: "after-delay", delayMs: 100 },
  ] as const;
  h.send("frame-1", { type: "setPrototype", flows: [...flows] });
  h.toPage("exercise");
  await vi.waitFor(() => expect(order).toEqual(["page", "flow"]));
  expect(h.pageData).toContainEqual({ fragmentPrevented: false });
  await vi.waitFor(() =>
    expect(ofType(h.messages, "flow:linkWarning")).toMatchObject([{ vid: "link0001" }]),
  );
  await vi.waitFor(() => expect(ofType(h.messages, "flow:trigger")).toHaveLength(2));
  h.send("frame-1", { type: "setPrototype", flows: [...flows] });
  await new Promise((resolve) => setTimeout(resolve, 150));
  expect(ofType(h.messages, "flow:trigger")).toHaveLength(2);
});

it("pairs hover and press lifetimes and filters submit and key events", async () => {
  const h = mountFrame(`<form data-vid="form0001"><button data-vid="button01">Go</button></form>
    <script>
      onmessage=e=>{
        if(e.data!=="exercise")return;
        const button=document.querySelector("button");
        for (const type of ["pointerover","pointerdown","pointerup","pointerout"])
          button.dispatchEvent(new PointerEvent(type,{bubbles:true,pointerId:1}));
        for(const key of ["Escape","Enter"])button.dispatchEvent(new KeyboardEvent("keydown",{bubbles:true,key}));
        const submit=new Event("submit",{bubbles:true,cancelable:true});
        document.querySelector("form").dispatchEvent(submit);
        parent.postMessage(submit.defaultPrevented,"*");
      };
    </script>`);
  await vi.waitFor(() => expect(lastSize(h)).toBeDefined());
  h.send("frame-1", {
    type: "setPrototype",
    flows: [
      { vid: "button01", flowId: "hover0000001", trigger: "hover" },
      { vid: "button01", flowId: "press0000001", trigger: "press" },
      { vid: "button01", flowId: "key000000001", trigger: "keydown", key: "Enter" },
      { vid: "form0001", flowId: "form00000001", trigger: "submit" },
    ],
  });
  h.toPage("exercise");
  await vi.waitFor(() =>
    expect(ofType(h.messages, "flow:trigger").map((m) => m.flowId)).toEqual([
      "hover0000001",
      "press0000001",
      "key000000001",
      "form00000001",
    ]),
  );
  expect(ofType(h.messages, "flow:end").map((m) => m.flowId)).toEqual([
    "press0000001",
    "hover0000001",
  ]);
  expect(h.pageData).toContain(true);
});

it("lets widgets and page handlers claim keys before viewer shortcuts", async () => {
  const h = mountFrame(`
    <input><textarea></textarea><select></select><div contenteditable></div>
    <div role="slider"></div><div role="tab"></div><div role="menu"><span></span></div>
    <div role="listbox"></div><button data-vid="button01"></button>
    <script>
      onmessage = e => {
        if (e.data !== "keys") return;
        const press = (key, target = document.body, options = {}) =>
          target.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key, ...options }));
        const widgets = [...document.querySelectorAll("input,textarea,select,div,span")];
        const ignored = widgets.map(el => press("ArrowLeft", el));
        for (const flag of ["shiftKey","altKey","ctrlKey","metaKey","isComposing","repeat"])
          ignored.push(press("ArrowLeft", document.body, { [flag]: true }));
        ignored.push(press("x"), press("r", document.querySelector("button")));
        document.addEventListener("keydown", event => {
          parent.postMessage({ alreadyCanceled: event.defaultPrevented }, "*");
          event.preventDefault();
        }, { once: true });
        press("Escape");
        parent.postMessage({ ignored: ignored.every(Boolean), taken: ["ArrowLeft","R","Escape"].map(k => press(k)) }, "*");
      };
    </script>`);
  await vi.waitFor(() => expect(lastSize(h)).toBeDefined());
  h.send("frame-1", {
    type: "setPrototype",
    flows: [{ vid: "button01", flowId: "key000000001", trigger: "keydown", key: "r" }],
  });
  h.toPage("keys");
  await vi.waitFor(() =>
    expect(ofType(h.messages, "flow:key").map((m) => m.key)).toEqual(["ArrowLeft", "r", "Escape"]),
  );
  expect(ofType(h.messages, "flow:trigger")).toMatchObject([{ flowId: "key000000001" }]);
  expect(h.pageData).toContainEqual({ alreadyCanceled: false });
  expect(h.pageData).toContainEqual({ ignored: true, taken: [false, false, false] });
});

it("collects visible elements only for valid sequence numbers", async () => {
  const h = mountFrame(`<div data-vid="visible1">Hello</div>
    <div data-vid="hidden01" style="visibility:hidden">Hidden</div>
    <div data-vid="outside1" style="position:absolute;left:100vw">Outside</div>`);
  await vi.waitFor(() => expect(lastSize(h)).toBeDefined());
  for (const seq of [-1, 0.1, Number.MAX_SAFE_INTEGER + 1, 0])
    h.send("frame-1", { type: "flow:collect", seq });
  await vi.waitFor(() =>
    expect(ofType(h.messages, "flow:elements")).toMatchObject([
      { seq: 0, elements: [{ vid: "visible1", text: "Hello" }] },
    ]),
  );
  expect(h.pageData).toEqual([]);
});
