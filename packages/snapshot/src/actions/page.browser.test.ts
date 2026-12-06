import { afterEach, describe, expect, it, vi } from "vitest";
import { evaluate } from "./eval";
import { navigate, pageUrl } from "./navigate";
import { setAttr } from "./set-attr";
import { setClass } from "./set-class";
import { setStorage } from "./set-storage";
import { upload } from "./upload";
import { wait, WaitTimeoutError } from "./wait";
import type { Target } from "@virta/schema";

const mounted: Element[] = [];
const originalUrl = location.href;
afterEach(() => {
  for (const element of mounted.splice(0)) element.remove();
  history.replaceState(null, "", originalUrl);
});

function mount(html: string): HTMLElement {
  const container = document.createElement("div");
  container.innerHTML = html;
  document.body.append(container);
  mounted.push(container);
  return container;
}

function get<T extends Element = HTMLElement>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`missing ${selector}`);
  return element;
}

async function frame(html: string): Promise<HTMLIFrameElement> {
  const iframe = document.createElement("iframe");
  mounted.push(iframe);
  const loaded = new Promise((resolve) => iframe.addEventListener("load", resolve));
  iframe.srcdoc = html;
  document.body.append(iframe);
  await loaded;
  return iframe;
}

const target = (vid: string) => ({ vid }) as Target;

describe("navigate", () => {
  it("changes the query with a popstate and keeps the document", () => {
    const states: string[] = [];
    const onPop = () => states.push(location.search);
    window.addEventListener("popstate", onPop);
    try {
      navigate(document, { query: "tab=2" });
    } finally {
      window.removeEventListener("popstate", onPop);
    }
    expect(location.search).toBe("?tab=2");
    expect(states).toEqual(["?tab=2"]);
    expect(location.pathname).toBe(new URL(originalUrl).pathname);
  });

  it("changes the hash with a hashchange", async () => {
    const changed = new Promise<HashChangeEvent>((resolve) =>
      window.addEventListener("hashchange", resolve, { once: true }),
    );
    navigate(document, { hash: "details" });
    expect(location.hash).toBe("#details");
    expect((await changed).newURL).toMatch(/#details$/);
  });

  it("keeps a query that looks like a URL within the same page", () => {
    navigate(document, { query: "//elsewhere.example/x", hash: "a" });
    expect(location.origin).toBe(new URL(originalUrl).origin);
    expect(location.pathname).toBe(new URL(originalUrl).pathname);
    expect(location.hash).toBe("#a");
  });

  it("rejects an empty navigation", () => {
    expect(() => navigate(document, {})).toThrow(/needs a hash or a query/);
  });

  it("keeps the real URL where pushState is allowed", () => {
    navigate(document, { query: "a=1" });
    expect(pageUrl(document)).toBe(location.href);
  });

  it("moves a srcdoc document to a virtual URL with a popstate", async () => {
    const iframe = await frame("<p>page</p>");
    const doc = iframe.contentDocument as Document;
    const win = iframe.contentWindow as Window;
    const states: string[] = [];
    win.addEventListener("popstate", () => states.push(pageUrl(doc)));
    navigate(doc, { query: "tab=2" });
    expect(states).toEqual(["about:srcdoc?tab=2"]);
    navigate(doc, { hash: "top" });
    expect(doc.location.hash).toBe("#top");
    expect(pageUrl(doc)).toBe("about:srcdoc?tab=2#top");
    navigate(doc, { query: "" });
    expect(pageUrl(doc)).toBe("about:srcdoc#top");
    expect(doc.URL).toBe("about:srcdoc#top");
  });

  it("follows hash changes made by the page after a virtual query change", async () => {
    const iframe = await frame("<p>page</p>");
    const doc = iframe.contentDocument as Document;
    navigate(doc, { query: "tab=2", hash: "a" });
    doc.location.hash = "b";
    expect(pageUrl(doc)).toBe("about:srcdoc?tab=2#b");
    doc.location.hash = "";
    expect(pageUrl(doc)).toBe("about:srcdoc?tab=2");
  });
});

describe("wait", () => {
  it("waits the given time", async () => {
    const start = performance.now();
    await wait(document, { ms: 60 });
    expect(performance.now() - start).toBeGreaterThanOrEqual(55);
  });

  it("advances the virtual clock by the waited time", async () => {
    const advance = vi.fn(() => Promise.resolve());
    await wait(document, { ms: 20 }, { advance });
    expect(advance).toHaveBeenCalledWith(20);
  });

  it("waits until an element exists, becomes visible or hidden", async () => {
    const container = mount('<p data-vid="aaaaaaaa" hidden>Late</p>');
    setTimeout(() => container.insertAdjacentHTML("beforeend", '<i data-vid="bbbbbbbb"></i>'), 60);
    expect(
      await wait(document, { for: { target: target("bbbbbbbb"), state: "exists" } }),
    ).toMatchObject({
      via: "vid",
    });
    setTimeout(() => get("[data-vid=aaaaaaaa]").removeAttribute("hidden"), 60);
    await wait(document, { for: { target: target("aaaaaaaa"), state: "visible" } });
    expect(get("[data-vid=aaaaaaaa]").hidden).toBe(false);
    setTimeout(() => get("[data-vid=aaaaaaaa]").remove(), 60);
    expect(
      await wait(document, { for: { target: target("aaaaaaaa"), state: "hidden" } }),
    ).toBeNull();
  });

  it("measures the timeout in page time when the clock is virtual", async () => {
    mount('<p data-vid="ffffffff" hidden>Late</p>');
    let pageTime = 0;
    // A slow frame: each 50 ms of page time takes 200 ms of real time.
    const advance = async (ms: number) => {
      await new Promise((resolve) => setTimeout(resolve, 200));
      pageTime += ms;
      if (pageTime >= 100) get("[data-vid=ffffffff]").hidden = false;
    };
    const condition = { target: target("ffffffff"), state: "visible" } as const;
    await expect(
      wait(document, { for: condition }, { waitTimeout: 150, advance }),
    ).resolves.toMatchObject({ via: "vid" });
    expect(pageTime).toBe(100);

    get("[data-vid=ffffffff]").hidden = true;
    const steps = vi.fn(() => Promise.resolve());
    await expect(
      wait(document, { for: condition }, { waitTimeout: 200, advance: steps }),
    ).rejects.toBeInstanceOf(WaitTimeoutError);
    expect(steps).toHaveBeenCalledTimes(4);
  });

  it("never advances the virtual clock past the timeout", async () => {
    mount('<p data-vid="gggggggg" hidden>Never</p>');
    const condition = { target: target("gggggggg"), state: "visible" } as const;
    const short = vi.fn((_ms: number) => Promise.resolve());
    await expect(
      wait(document, { for: condition }, { waitTimeout: 20, advance: short }),
    ).rejects.toBeInstanceOf(WaitTimeoutError);
    expect(short.mock.calls).toEqual([[20]]);
    const longer = vi.fn((_ms: number) => Promise.resolve());
    await expect(
      wait(document, { for: condition }, { waitTimeout: 120, advance: longer }),
    ).rejects.toBeInstanceOf(WaitTimeoutError);
    expect(longer.mock.calls).toEqual([[50], [50], [20]]);
  });

  it("times out with a typed error", async () => {
    mount('<p data-vid="cccccccc" hidden>Never</p>');
    const waiting = wait(
      document,
      { for: { target: target("cccccccc"), state: "visible" } },
      { waitTimeout: 120 },
    );
    await expect(waiting).rejects.toBeInstanceOf(WaitTimeoutError);
    await expect(waiting).rejects.toMatchObject({
      name: "WaitTimeoutError",
      state: "visible",
      timeout: 120,
      target: { vid: "cccccccc" },
    });
  });
});

describe("setAttr and setClass", () => {
  it("sets and removes attributes", () => {
    mount('<details id="d"></details>');
    setAttr(get("#d"), { name: "open", value: "" });
    expect(get<HTMLDetailsElement>("#d").open).toBe(true);
    setAttr(get("#d"), { name: "open", value: null });
    expect(get<HTMLDetailsElement>("#d").open).toBe(false);
    expect(() => setAttr(get("#d"), { name: "bad name", value: "x" })).toThrow();
  });

  it("removes then adds classes", () => {
    mount('<div id="c" class="a b"></div>');
    setClass(get("#c"), { add: ["c", "a"], remove: ["a", "b"] });
    expect(get("#c").className).toBe("c a");
    expect(() => setClass(get("#c"), { add: ["two words"] })).toThrow();
  });
});

describe("setStorage", () => {
  it("writes and removes keys of the provided storage", () => {
    const items = new Map<string, string>();
    const local = {
      setItem: (key: string, value: string) => void items.set(key, value),
      removeItem: (key: string) => void items.delete(key),
    };
    setStorage(document, { area: "local", key: "theme", value: "dark" }, { local });
    expect(items.get("theme")).toBe("dark");
    setStorage(document, { area: "local", key: "theme", value: null }, { local });
    expect(items.has("theme")).toBe(false);
  });

  it("falls back to the window storage", () => {
    setStorage(document, { area: "session", key: "virta-test", value: "1" });
    expect(sessionStorage.getItem("virta-test")).toBe("1");
    setStorage(document, { area: "session", key: "virta-test", value: null });
    expect(sessionStorage.getItem("virta-test")).toBeNull();
  });
});

describe("eval", () => {
  it("runs the code as an inline script with the page globals", async () => {
    const iframe = await frame("<p id=p>before</p>");
    const doc = iframe.contentDocument as Document;
    expect(
      evaluate(doc, { code: 'document.getElementById("p").textContent = typeof window.top' }),
    ).toBe("ran");
    expect(doc.getElementById("p")?.textContent).toBe("object");
    expect(doc.scripts).toHaveLength(0);
  });

  it("fails the action when the code throws", async () => {
    const iframe = await frame("<p>page</p>");
    const doc = iframe.contentDocument as Document;
    expect(() => evaluate(doc, { code: 'throw new Error("boom")' })).toThrow(/eval: .*boom/);
    expect(() => evaluate(doc, { code: "{{" })).toThrow(/eval: .*SyntaxError/);
  });

  it("reports unsupported, without running anything, when the policy blocks inline scripts", async () => {
    const iframe = await frame(
      `<meta http-equiv="Content-Security-Policy" content="script-src 'none'"><p id=p>before</p>`,
    );
    const doc = iframe.contentDocument as Document;
    expect(evaluate(doc, { code: 'document.getElementById("p").textContent = "after"' })).toBe(
      "unsupported",
    );
    expect(doc.getElementById("p")?.textContent).toBe("before");
  });
});

describe("upload", () => {
  const assets: Record<string, { url: string; name?: string }> = {
    a: { url: "data:text/plain,hello", name: "hello.txt" },
    b: { url: "data:image/svg+xml,<svg/>" },
  };
  const resolveAsset = (id: string) => {
    const asset = assets[id];
    if (!asset) throw new Error(`no asset ${id}`);
    return asset;
  };

  it("sets files built from the assets and fires input and change", async () => {
    mount('<input id="f" type="file" multiple>');
    const input = get<HTMLInputElement>("#f");
    const log: string[] = [];
    for (const type of ["input", "change"]) input.addEventListener(type, () => log.push(type));
    await upload(input, { assetIds: ["a", "b"] as never }, { resolveAsset });
    expect(log).toEqual(["input", "change"]);
    const [first, second] = [...(input.files ?? [])];
    expect(first?.name).toBe("hello.txt");
    expect(await first?.text()).toBe("hello");
    expect(first?.lastModified).toBe(0);
    expect(second).toMatchObject({ name: "b", type: "image/svg+xml" });
  });

  it("uses the injected fetcher and reports failed responses", async () => {
    mount('<input id="f" type="file">');
    const fetchAsset = vi.fn(() => Promise.resolve(new Response(null, { status: 404 })));
    await expect(
      upload(get("#f"), { assetIds: ["a"] as never }, { resolveAsset, fetchAsset }),
    ).rejects.toThrow(/answered 404/);
    expect(fetchAsset).toHaveBeenCalledWith("data:text/plain,hello");
  });

  it("refuses other elements, several files on a single input and disabled inputs", async () => {
    mount('<input id="t"><input id="f" type="file"><input id="d" type="file" disabled>');
    const ids = (...values: string[]) => ({ assetIds: values as never });
    await expect(upload(get("#t"), ids("a"), { resolveAsset })).rejects.toThrow(/not a file input/);
    await expect(upload(get("#f"), ids("a", "b"), { resolveAsset })).rejects.toThrow(/single file/);
    await expect(upload(get("#d"), ids("a"), { resolveAsset })).rejects.toThrow(/disabled/);
  });
});
