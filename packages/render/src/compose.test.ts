import { parse } from "parse5";
import { describe, expect, it } from "vitest";
import { composeFrameDocument, runtimeUrl } from "./compose";
import type { AssetResolver } from "./assets";
import type { ComposeEditorFrameInput } from "./compose";
import type { DefaultTreeAdapterTypes } from "parse5";

type Node = DefaultTreeAdapterTypes.ChildNode | DefaultTreeAdapterTypes.Document;
type Element = DefaultTreeAdapterTypes.Element;

function elements(node: Node, tagName: string, out: Element[] = []): Element[] {
  if ("tagName" in node && node.tagName === tagName) out.push(node);
  if ("childNodes" in node) for (const child of node.childNodes) elements(child, tagName, out);
  return out;
}

function text(element: Element): string {
  return element.childNodes.map((n) => ("value" in n ? n.value : "")).join("");
}

function attr(element: Element, name: string): string | undefined {
  return element.attrs.find((a) => a.name === name)?.value;
}

const RUNTIME = "0123456789abcdef";

const minimal: ComposeEditorFrameInput = {
  mode: "editor",
  renderOrigin: "https://render.virta.test",
  runtimeVersion: RUNTIME,
  source: { html: '<h1 data-vid="a1b2c3d4">Hello</h1>', css: "", js: "", managedCss: "" },
};

const resolveAsset: AssetResolver = (reference) =>
  reference.kind === "id" ? `https://render.virta.test/a/${reference.id}?sig=s` : undefined;

const full: ComposeEditorFrameInput = {
  mode: "editor",
  renderOrigin: "https://render.virta.test",
  runtimeVersion: RUNTIME,
  importOrigins: ["https://unpkg.com", "https://*.evil.test", "https://cdn.example.com"],
  meta: {
    title: "Pricing & <Plans>",
    tags: [
      { name: "description", content: 'Best "plans"' },
      { name: "og:image", content: "asset://ogimg1" },
      { name: " ", content: "dropped" },
    ],
  },
  htmlAttributes: {
    "data-mode-theme": "dark",
    "data-flag-beta": "true",
    "data-virta-x": "reserved",
    onload: "alert(1)",
  },
  tokensCss: ':root, [data-mode-theme="light"] { --color-bg: #fff; }',
  libraries: [
    {
      id: "imp1",
      css: ".sl { color: red; }",
      moduleUrls: [
        "https://cdn.example.com/sl.js",
        "https://render.virta.test/a/esm1",
        "https://other.test/x.js",
      ],
    },
  ],
  tailwindCss: ".p-4 { padding: 1rem; }",
  components: {
    css: "x-card { display: block; }",
    js: "customElements.define('x-card', class extends HTMLElement {});",
  },
  resolveAsset,
  source: {
    html: '<main data-vid="a1b2c3d4"><img data-vid="b1b2c3d4" src="asset://hero01"></main>',
    css: ".hero { background: url(asset://bg0001); }",
    js: 'console.info("</script><script>alert(1)</script>");',
    managedCss: ".virta-a1b2c3d4 { color: red; }",
  },
};

describe("composeFrameDocument snapshots", () => {
  it("composes a minimal page", () => {
    expect(composeFrameDocument(minimal)).toMatchInlineSnapshot(`
      "<!doctype html>
      <html>
      <head>
      <meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src https://render.virta.test 'unsafe-inline'; style-src https://render.virta.test 'unsafe-inline'; img-src https://render.virta.test data: blob:; font-src https://render.virta.test data:; media-src https://render.virta.test data: blob:; connect-src https://render.virta.test; object-src 'none'; base-uri 'none'; form-action 'none'">
      <script src="https://render.virta.test/runtime/0123456789abcdef.js"></script>
      <style data-virta-sheet="reset">:where(*, *::before, *::after) { box-sizing: border-box; }
      :where(html) { -webkit-text-size-adjust: 100%; text-size-adjust: 100%; }
      :where(body) { margin: 0; }</style>
      <style data-virta-sheet="page"></style>
      <style data-virta-sheet="managed"></style>
      </head>
      <body><h1 data-vid="a1b2c3d4">Hello</h1></body></html>"
    `);
  });

  it("composes a page with every part", () => {
    expect(composeFrameDocument(full)).toMatchInlineSnapshot(`
      "<!doctype html>
      <html data-flag-beta="true" data-mode-theme="dark">
      <head>
      <meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src https://render.virta.test https://cdn.example.com https://unpkg.com 'unsafe-inline'; style-src https://render.virta.test https://cdn.example.com https://unpkg.com 'unsafe-inline'; img-src https://render.virta.test https://cdn.example.com https://unpkg.com data: blob:; font-src https://render.virta.test https://cdn.example.com https://unpkg.com data:; media-src https://render.virta.test https://cdn.example.com https://unpkg.com data: blob:; connect-src https://render.virta.test https://cdn.example.com https://unpkg.com; object-src 'none'; base-uri 'none'; form-action 'none'">
      <script src="https://render.virta.test/runtime/0123456789abcdef.js"></script>
      <title>Pricing &amp; &lt;Plans&gt;</title>
      <meta name="description" content="Best &quot;plans&quot;">
      <meta name="og:image" content="https://render.virta.test/a/ogimg1?sig=s">
      <style data-virta-sheet="reset">:where(*, *::before, *::after) { box-sizing: border-box; }
      :where(html) { -webkit-text-size-adjust: 100%; text-size-adjust: 100%; }
      :where(body) { margin: 0; }</style>
      <style data-virta-sheet="tokens">:root, [data-mode-theme="light"] { --color-bg: #fff; }</style>
      <style data-virta-sheet="library:imp1">.sl { color: red; }</style>
      <script type="module" src="https://cdn.example.com/sl.js"></script>
      <script type="module" src="https://render.virta.test/a/esm1"></script>
      <style data-virta-sheet="tailwind">.p-4 { padding: 1rem; }</style>
      <style data-virta-sheet="components">x-card { display: block; }</style>
      <script type="module">customElements.define('x-card', class extends HTMLElement {});</script>
      <style data-virta-sheet="page">.hero { background: url("https://render.virta.test/a/bg0001?sig=s"); }</style>
      <style data-virta-sheet="managed">.virta-a1b2c3d4 { color: red; }</style>
      </head>
      <body><main data-vid="a1b2c3d4"><img data-vid="b1b2c3d4" src="https://render.virta.test/a/hero01?sig=s"></main><script type="module">console.info("\\x3C/script><script>alert(1)\\x3C/script>");</script></body></html>"
    `);
  });

  it("allows nested frames only in the opted-in editor policy and leaves exports unchanged", () => {
    const enabled = { ...full, allowFrames: true };
    const original = composeFrameDocument(full);
    expect(composeFrameDocument({ ...full, allowFrames: false })).toBe(original);
    expect(composeFrameDocument(enabled)).toBe(
      original.replace("form-action 'none'", "form-action 'none'; frame-src blob: data: https:"),
    );
    expect(composeFrameDocument({ ...enabled, mode: "export" })).toBe(
      composeFrameDocument({ ...full, mode: "export" }),
    );
  });

  it("composes the export of a page with every part", () => {
    // Editor-only fields left in the input are ignored in export mode.
    expect(composeFrameDocument({ ...full, mode: "export" })).toMatchInlineSnapshot(`
      "<!doctype html>
      <html data-flag-beta="true" data-mode-theme="dark">
      <head>
      <meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <title>Pricing &amp; &lt;Plans&gt;</title>
      <meta name="description" content="Best &quot;plans&quot;">
      <meta name="og:image" content="https://render.virta.test/a/ogimg1?sig=s">
      <style>:where(*, *::before, *::after) { box-sizing: border-box; }
      :where(html) { -webkit-text-size-adjust: 100%; text-size-adjust: 100%; }
      :where(body) { margin: 0; }</style>
      <style>:root, [data-mode-theme="light"] { --color-bg: #fff; }</style>
      <style>.sl { color: red; }</style>
      <script type="module" src="https://cdn.example.com/sl.js"></script>
      <script type="module" src="https://render.virta.test/a/esm1"></script>
      <script type="module" src="https://other.test/x.js"></script>
      <style>.p-4 { padding: 1rem; }</style>
      <style>x-card { display: block; }</style>
      <script type="module">customElements.define('x-card', class extends HTMLElement {});</script>
      <style>.hero { background: url("https://render.virta.test/a/bg0001?sig=s"); }</style>
      <style>.virta-a1b2c3d4 { color: red; }</style>
      </head>
      <body><main><img src="https://render.virta.test/a/hero01?sig=s"></main><script type="module">console.info("\\x3C/script><script>alert(1)\\x3C/script>");</script></body></html>"
    `);
  });
});

describe("composeFrameDocument", () => {
  it("resolves the references of the component definitions it serializes, on copies", () => {
    const definition = {
      tag: "app-card",
      props: [],
      slots: [{ name: "icon", default: '<img src="asset://icon1">' }],
      template: '<img src="asset://tpl1"><slot name="icon"></slot>',
      css: ".card { background: url(asset://bg1) }",
    };
    const before = JSON.stringify(definition);
    const html = composeFrameDocument({
      ...minimal,
      source: { ...minimal.source, html: "<app-card></app-card>" },
      componentEngine: "window.VirtaComponents = {};",
      componentDefinitions: [definition],
      resolveAsset,
    });
    for (const id of ["tpl1", "icon1", "bg1"]) {
      expect(html).toContain(`https://render.virta.test/a/${id}?sig=s`);
      expect(html).not.toContain(`asset://${id}`);
    }
    expect(JSON.stringify(definition)).toBe(before);
  });

  it("keeps token attribute names with underscores and repeated dashes", () => {
    const html = composeFrameDocument({
      ...minimal,
      htmlAttributes: {
        "data-mode-color_scheme": "dark",
        "data-a--b": "on",
        "data-VIRTA-x": "reserved",
        "data-a b": "x",
      },
    });
    const root = elements(parse(html), "html")[0]!;
    expect(root.attrs.map((a) => a.name)).toEqual(["data-a--b", "data-mode-color_scheme"]);
  });

  it("is deterministic", () => {
    expect(composeFrameDocument({ ...full })).toBe(composeFrameDocument({ ...full }));
  });

  it("keeps </script> in user JS inside the page script element", () => {
    const js = [
      'const a = "</script><script>window.pwned = 1</script>";',
      "const b = `<!--<script>`;",
      "// </SCRIPT >",
      "const c = /<\\/script>/;",
    ].join("\n");
    const html = composeFrameDocument({ ...minimal, source: { ...minimal.source, js } });
    const document = parse(html);
    const scripts = elements(document, "script");
    // The runtime and the page module: nothing else, and nothing swallowed.
    expect(scripts).toHaveLength(2);
    expect(attr(scripts[0]!, "src")).toBe(runtimeUrl(minimal.renderOrigin, RUNTIME));
    expect(attr(scripts[1]!, "type")).toBe("module");
    expect(text(scripts[1]!)).not.toMatch(/<\/script|<!--/i);
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    const program = new Function(
      `${text(scripts[1]!)}\nreturn [a, b, c.source];`,
    ) as () => string[];
    const values = program();
    expect(values).toEqual([
      "</script><script>window.pwned = 1</script>",
      "<!--<script>",
      "<\\/script>",
    ]);
  });

  it("keeps </style> in user CSS inside its sheet", () => {
    const css = '.a::after { content: "</style><script>alert(1)</script>"; }';
    const html = composeFrameDocument({ ...minimal, source: { ...minimal.source, css } });
    const document = parse(html);
    expect(elements(document, "script")).toHaveLength(1);
    const page = elements(document, "style").find((s) => attr(s, "data-virta-sheet") === "page");
    expect(text(page!)).toBe('.a::after { content: "\\3c/style><script>alert(1)</script>"; }');
  });

  it("orders the head and body parts", () => {
    const document = parse(composeFrameDocument(full));
    const [head] = elements(document, "head");
    const order = head!.childNodes
      .filter((n): n is Element => "tagName" in n)
      .map(
        (e) =>
          attr(e, "data-virta-sheet") ??
          attr(e, "http-equiv") ??
          attr(e, "name") ??
          (attr(e, "src") === runtimeUrl(full.renderOrigin, RUNTIME) ? "runtime" : e.tagName),
      );
    expect(order).toEqual([
      "meta",
      "viewport",
      "Content-Security-Policy",
      "runtime",
      "title",
      "description",
      "og:image",
      "reset",
      "tokens",
      "library:imp1",
      "script",
      "script",
      "tailwind",
      "components",
      "script",
      "page",
      "managed",
    ]);
    const [body] = elements(document, "body");
    expect(body!.childNodes.map((n) => n.nodeName)).toEqual(["main", "script"]);
  });

  describe("with malformed page html", () => {
    const runtimeSrc = runtimeUrl(minimal.renderOrigin, RUNTIME);
    const cases: Record<string, string> = {
      "an unclosed comment": "<!-- open",
      "<plaintext>": "<plaintext>rest",
      "an unclosed <textarea>": "<textarea>rest",
      "an unclosed <style>": "<style>rest",
      "an unclosed <title>": "<title>rest",
      "an unclosed <xmp>": "<xmp>rest",
      "an unclosed <noscript>": "<noscript>rest",
      "an unclosed <iframe>": "<iframe>rest",
      "an unclosed <script>": "<script>var open = 1;",
    };

    it.each(Object.entries(cases))("parses the runtime once in <head> with %s", (_, html) => {
      const document = parse(
        composeFrameDocument({ ...minimal, source: { ...minimal.source, html, js: "run();" } }),
      );
      const runtimes = elements(document, "script").filter((s) => attr(s, "src") === runtimeSrc);
      expect(runtimes).toHaveLength(1);
      expect(runtimes[0]!.parentNode?.nodeName).toBe("head");
      expect(runtimes[0]!.childNodes).toHaveLength(0);
    });

    it("parses the runtime before any inline script in the page html", () => {
      const html = '<p>a</p><script>window.seen = localStorage.getItem("k");</script><p>b</p>';
      const document = parse(
        composeFrameDocument({ ...minimal, source: { ...minimal.source, html, js: "run();" } }),
      );
      const scripts = elements(document, "script");
      expect(scripts.map((s) => attr(s, "src") ?? text(s))).toEqual([
        runtimeSrc,
        'window.seen = localStorage.getItem("k");',
        "run();",
      ]);
      expect(attr(scripts[0]!, "type")).toBeUndefined();
      expect(attr(scripts[0]!, "async")).toBeUndefined();
      expect(attr(scripts[0]!, "defer")).toBeUndefined();
    });
  });

  it("keeps the page and managed sheets in the editor even when empty", () => {
    const sheets = elements(parse(composeFrameDocument(minimal)), "style").map((s) =>
      attr(s, "data-virta-sheet"),
    );
    expect(sheets).toEqual(["reset", "page", "managed"]);
  });

  it("links packaged styles in order and registers components before page scripts", () => {
    const stylesheets = ["../tokens/main.css", "../styles/a&b.css"];
    const componentsUrl = "../components/index.js";
    const doc = parse(
      composeFrameDocument({
        mode: "export",
        source: full.source,
        stylesheets,
        componentsUrl,
      }),
    );
    const head = elements(doc, "head")[0]!;
    expect(elements(head, "link").map((link) => [attr(link, "rel"), attr(link, "href")])).toEqual(
      stylesheets.map((url) => ["stylesheet", url]),
    );
    const scripts = elements(doc, "script");
    expect(scripts).toHaveLength(2);
    expect(attr(scripts[0]!, "type")).toBe("module");
    expect(attr(scripts[0]!, "src")).toBe(componentsUrl);
    expect(text(scripts[1]!)).toContain("console.info");
  });

  it("preserves data-vid on export with keepVids", () => {
    const html = composeFrameDocument({ mode: "export", source: minimal.source, keepVids: true });
    expect(html).toContain(minimal.source.html);
  });

  it("exports without runtime, CSP, vids or data-virta attributes", () => {
    const html = composeFrameDocument({ mode: "export", source: full.source });
    expect(html).not.toMatch(/data-vid|data-virta-|Content-Security-Policy|\/runtime\//);
    expect(html).toContain("<style>.virta-a1b2c3d4 { color: red; }</style>");
  });

  it("carries the snapshot to replay on <html>", () => {
    const snapshot = {
      seed: "snap0001",
      deterministic: true,
      actions: [{ t: "type" as const, target: { vid: "a1b2c3d4" }, text: '"</html> & <b>' }],
    };
    const [root] = elements(parse(composeFrameDocument({ ...minimal, snapshot })), "html");
    expect(JSON.parse(attr(root!, "data-virta-snapshot") ?? "")).toEqual(snapshot);
    expect(composeFrameDocument(minimal)).not.toContain("data-virta-snapshot");
  });

  const engine = { version: "0123456789abcdef", integrity: `sha384-${"A".repeat(64)}` };
  const snapshot = { seed: "snap0001", deterministic: false, actions: [] };
  const scripts = (html: string) =>
    elements(parse(html), "script").map((script) => [
      attr(script, "src"),
      attr(script, "integrity"),
      attr(script, "crossorigin"),
    ]);

  it("loads the snapshot engine before the runtime, with its integrity, only with a snapshot", () => {
    expect(scripts(composeFrameDocument({ ...minimal, snapshot, snapshotEngine: engine }))).toEqual(
      [
        [
          "https://render.virta.test/runtime/snapshot/0123456789abcdef.js",
          engine.integrity,
          "anonymous",
        ],
        [runtimeUrl(minimal.renderOrigin, RUNTIME), undefined, undefined],
      ],
    );
    expect(scripts(composeFrameDocument({ ...minimal, snapshotEngine: engine }))).toEqual([
      [runtimeUrl(minimal.renderOrigin, RUNTIME), undefined, undefined],
    ]);
    expect(composeFrameDocument({ mode: "export", source: minimal.source })).not.toContain(
      "/runtime/",
    );
  });

  it("marks a recording snapshot and leaves the flag out otherwise", () => {
    const [root] = elements(
      parse(composeFrameDocument({ ...minimal, snapshot: { ...snapshot, record: true } })),
      "html",
    );
    expect(JSON.parse(attr(root!, "data-virta-snapshot") ?? "")).toEqual({
      ...snapshot,
      record: true,
    });
    const [plain] = elements(
      parse(composeFrameDocument({ ...minimal, snapshot: { ...snapshot, record: false } })),
      "html",
    );
    expect(JSON.parse(attr(plain!, "data-virta-snapshot") ?? "")).toEqual(snapshot);
  });

  it("rejects an invalid snapshot engine version or integrity", () => {
    const compose = (snapshotEngine: typeof engine) =>
      composeFrameDocument({ ...minimal, snapshot, snapshotEngine });
    expect(() => compose({ ...engine, version: "../x" })).toThrow();
    expect(() => compose({ ...engine, integrity: "sha256-abc" })).toThrow();
    expect(() => compose({ ...engine, integrity: `${engine.integrity}"` })).toThrow();
  });

  it("rejects an invalid runtime version or render origin", () => {
    expect(() => composeFrameDocument({ ...minimal, runtimeVersion: "../x" })).toThrow();
    expect(() => composeFrameDocument({ ...minimal, renderOrigin: "render.virta.test" })).toThrow();
  });
});
