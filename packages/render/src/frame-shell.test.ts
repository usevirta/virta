/// <reference lib="dom" />
import { describe, expect, it, vi } from "vitest";
import {
  FRAME_SHELL_HTML,
  frameShellCsp,
  frameShellUrl,
  isShellDocument,
  isShellReady,
} from "./frame-shell";

describe("frameShellUrl", () => {
  it("uses the exact shell path on the normalized public origin", () => {
    expect(frameShellUrl(null)).toBeNull();
    expect(frameShellUrl("http://localhost:3105")).toBe("http://localhost:3105/frame-shell");
    expect(frameShellUrl("https://Render.Test:443/")).toBe("https://render.test/frame-shell");
  });

  it.each([
    "https://render.test/a",
    "https://render.test/a/..",
    "https://render.test?x=1",
    "https://render.test?",
    "https://render.test/#",
    "https://render.test/#fragment",
    "https://user@render.test",
    "https://*.test",
    "https://render.test; child-src *",
    "data:",
  ])("rejects %s", (value) => {
    expect(() => frameShellUrl(value)).toThrow(/Invalid render origin/);
  });
});

describe("frameShellCsp", () => {
  const policy =
    "sandbox allow-scripts allow-forms; frame-src blob: data: https:; child-src blob: data: https:; worker-src 'none'";

  it("sandboxes the page and leaves default and script sources to its meta policy", () => {
    expect(frameShellCsp()).toBe(policy);
    expect(frameShellCsp([])).toBe(policy);
    expect(frameShellCsp()).not.toMatch(/default-src|script-src/);
  });

  it("restricts embedding to the configured web origins", () => {
    expect(frameShellCsp(["https://App.Test/", "http://localhost:5180"])).toBe(
      `${policy}; frame-ancestors https://app.test http://localhost:5180`,
    );
    expect(() => frameShellCsp(["*"])).toThrow();
  });
});

describe("frame shell messages", () => {
  const script = /<script>([\s\S]+)<\/script>/.exec(FRAME_SHELL_HTML)![1]!;
  // Runs the bootstrap with the given globals, the same way in Node and in a browser.
  const runScript = (globals: Record<string, unknown>) =>
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    (new Function(...Object.keys(globals), script) as (...values: unknown[]) => unknown)(
      ...Object.values(globals),
    );
  const ready = { channel: "virta-shell", type: "shellReady" };
  const page = { channel: "virta-shell", type: "document", html: "<p>Hello</p>" };

  it("checks the channel, message type and document payload", () => {
    expect(isShellReady(ready)).toBe(true);
    expect(isShellReady(page)).toBe(false);
    expect(isShellDocument(page)).toBe(true);
    expect(isShellDocument(ready)).toBe(false);
    for (const data of [
      null,
      1,
      {},
      { ...ready, channel: "other" },
      { ...page, channel: "other" },
      { ...page, html: 1 },
    ]) {
      expect(isShellReady(data)).toBe(false);
      expect(isShellDocument(data)).toBe(false);
    }
  });

  it("stays inert without a parent frame", () => {
    const window = Object.assign(new EventTarget(), { postMessage: vi.fn() });
    runScript({ window, parent: window });
    window.dispatchEvent(new Event("load"));
    expect(window.postMessage).not.toHaveBeenCalled();
  });

  it("waits for load, then accepts exactly one valid document from the parent", () => {
    const window = new EventTarget();
    const parent = { postMessage: vi.fn() };
    const calls: string[] = [];
    const document = {
      open: () => calls.push("open"),
      write: (html: string) => calls.push(html),
      close: () => calls.push("close"),
    };
    const send = (source: unknown, data: unknown) =>
      window.dispatchEvent(Object.assign(new Event("message"), { source, data }));

    runScript({ window, parent, document });
    expect(parent.postMessage).not.toHaveBeenCalled();
    window.dispatchEvent(new Event("load"));
    expect(parent.postMessage).toHaveBeenCalledWith(ready, "*");
    send({}, page);
    send(parent, { ...page, html: 1 });
    send(parent, { ...page, channel: "other" });
    send(parent, ready);
    expect(calls).toEqual([]);
    send(parent, page);
    window.dispatchEvent(new Event("load"));
    send(parent, page);
    expect(calls).toEqual(["open", page.html, "close"]);
    expect(parent.postMessage).toHaveBeenCalledTimes(1);
  });
});
