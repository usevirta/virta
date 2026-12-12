import { describe, expect, it } from "vitest";
import { composeFrameDocument } from "./compose";
import {
  importElements,
  sha256Integrity,
  type FrameImport,
  type ImportOriginRule,
} from "./imports";
import type { AssetResolver } from "./assets";

/** SHA-256 of a few texts, hex and base64 (`sha256sum`, `openssl dgst -binary | base64`). */
const DIGESTS: Record<string, [hex: string, base64: string]> = {
  "": [
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    "47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=",
  ],
  a: [
    "ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb",
    "ypeBEsobvcr6wjGzmiPcTaeG7/gUfE5yuYB3ha/uSLs=",
  ],
  "hello world": [
    "b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9",
    "uU0nuZNNPgilLlLX2n2r+sSE7+N6U4DukIj3rOLvzek=",
  ],
  "a{}": [
    "5f546eb4606b5c2b7d2a449a5cc2bbb477ed5a246c7051ce871b12f2dbfc8419",
    "X1RutGBrXCt9KkSaXMK7tHftWiRscFHOhxsS8tv8hBk=",
  ],
  "customElements.define()": [
    "08d14a79657f12723eae3dcb1009cdcc238a7742d805c4400b591dc4d79efd4e",
    "CNFKeWV/EnI+rj3LEAnNzCOKd0LYBcRAC1kdxNee/U4=",
  ],
};
const hex = (text: string) => DIGESTS[text]![0];
const b64 = (text: string) => DIGESTS[text]![1];

const resolveAsset: AssetResolver = (reference) =>
  reference.kind === "id" && reference.id !== "missing"
    ? `https://render.virta.test/a/${reference.id}?sig=s&x=1`
    : undefined;

const css = (): FrameImport => ({
  id: "imp000000002",
  kind: "css",
  assetId: "css1",
  sha256: hex("a{}"),
});
const esm = (): FrameImport => ({
  id: "imp000000001",
  kind: "esm",
  assetId: "esm1",
  sha256: hex("customElements.define()"),
  origins: ["https://fonts.example.com"],
});

describe("sha256Integrity", () => {
  it("encodes the hex digest as the base64 of an integrity attribute", () => {
    for (const text of Object.keys(DIGESTS)) {
      expect(sha256Integrity(hex(text))).toBe(`sha256-${b64(text)}`);
    }
    expect(sha256Integrity("ABC")).toBeNull();
    expect(sha256Integrity("A".repeat(64))).toBeNull();
  });
});

describe("importElements", () => {
  const origins = new Set(["https://render.virta.test"]);

  it("links sheets and loads bundles by id, with integrity and anonymous CORS", () => {
    expect(importElements([css(), esm()], { resolveAsset, allowedOrigins: origins })).toEqual([
      `<script type="module" src="https://render.virta.test/a/esm1?sig=s&amp;x=1" integrity="sha256-${b64("customElements.define()")}" crossorigin="anonymous"></script>`,
      `<link rel="stylesheet" href="https://render.virta.test/a/css1?sig=s&amp;x=1" integrity="sha256-${b64("a{}")}" crossorigin="anonymous">`,
    ]);
  });

  it("leaves out imports without a pinned hash, an answer or an allowed origin", () => {
    const options = { resolveAsset, allowedOrigins: origins };
    expect(importElements([{ ...css(), sha256: "nothex" }], options)).toEqual([]);
    expect(importElements([{ ...css(), assetId: "missing" }], options)).toEqual([]);
    expect(importElements([css()], { allowedOrigins: origins })).toEqual([]);
    expect(
      importElements([css()], {
        resolveAsset: () => "https://evil.test/x.css",
        allowedOrigins: origins,
      }),
    ).toEqual([]);
  });
});

describe("composeFrameDocument with imports", () => {
  const source = { html: "<ext-badge></ext-badge>", css: "", js: "", managedCss: "" };

  it("loads them after the libraries in the editor, in a stable order", () => {
    const html = composeFrameDocument({
      mode: "editor",
      renderOrigin: "https://render.virta.test",
      runtimeVersion: "0123456789abcdef",
      source,
      imports: [css(), esm()],
      libraries: [{ id: "lib", css: ".lib{}" }],
      tailwindCss: ".tw{}",
      resolveAsset,
    });
    const at = (needle: string) => html.indexOf(needle);
    expect(at('data-virta-sheet="library:lib"')).toBeLessThan(at("/a/esm1"));
    expect(at("/a/esm1")).toBeLessThan(at("/a/css1"));
    expect(at("/a/css1")).toBeLessThan(at('data-virta-sheet="tailwind"'));
    // The same imports always compose the same document, whatever their order.
    expect(
      composeFrameDocument({
        mode: "editor",
        renderOrigin: "https://render.virta.test",
        runtimeVersion: "0123456789abcdef",
        source,
        imports: [esm(), css()],
        libraries: [{ id: "lib", css: ".lib{}" }],
        tailwindCss: ".tw{}",
        resolveAsset,
      }),
    ).toBe(html);
  });

  /** The frame CSP of `imports` under `allowlist`, one directive per key. */
  const policy = (imports: FrameImport[], allowlist: ImportOriginRule[] = []) => {
    const html = composeFrameDocument({
      mode: "editor",
      renderOrigin: "https://render.virta.test",
      runtimeVersion: "0123456789abcdef",
      source,
      imports,
      importAllowlist: allowlist,
      resolveAsset,
    });
    const content = /http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(html)?.[1] ?? "";
    return Object.fromEntries(
      content.split("; ").map((directive) => {
        const [name = "", ...sources] = directive.split(" ");
        return [name, sources.join(" ")];
      }),
    );
  };

  it("never lets an origin an editor wrote widen the CSP on its own", () => {
    // A CRDT write any editor can make: a made-up asset, any hash, an attacker's origin.
    const hostile: FrameImport = {
      id: "imp000000009",
      kind: "esm",
      assetId: "00000000-0000-4000-8000-00000000dead",
      sha256: "f".repeat(64),
      origins: [
        "https://attacker.example",
        "https://a.com; script-src *",
        "https://x.test 'unsafe-eval'",
        "http://plain.example",
        "https://*.example",
        "data:",
      ],
    };
    const unlisted = policy([hostile]);
    expect(policy([])).toEqual(unlisted);
    expect(JSON.stringify(unlisted)).not.toMatch(/attacker|a\.com|x\.test|plain|\*|unsafe-eval/);
    // Listed for another workspace's needs, the same strings still change nothing.
    expect(
      policy([hostile], [{ origin: "https://fonts.example.com", allowConnect: true }]),
    ).toEqual(unlisted);
  });

  it("widens only styles, fonts, images and media for an allowed origin, and connect when allowed", () => {
    const base = policy([]);
    const fonts = policy([esm()], [{ origin: "https://fonts.example.com", allowConnect: false }]);
    const widened = "https://render.virta.test https://fonts.example.com";
    expect(fonts).toEqual({
      ...base,
      "style-src": `${widened} 'unsafe-inline'`,
      "img-src": `${widened} data: blob:`,
      "font-src": `${widened} data:`,
      "media-src": `${widened} data: blob:`,
    });
    expect(fonts["script-src"]).toBe("https://render.virta.test 'unsafe-inline'");
    expect(fonts["connect-src"]).toBe("https://render.virta.test");
    const api = policy([esm()], [{ origin: "https://fonts.example.com", allowConnect: true }]);
    expect(api).toEqual({ ...fonts, "connect-src": widened });
    // An allowed origin no import declares widens nothing.
    expect(policy([css()], [{ origin: "https://fonts.example.com", allowConnect: true }])).toEqual(
      base,
    );
  });

  it("keeps them in exports, from the files next to the page", () => {
    const html = composeFrameDocument({
      mode: "export",
      source,
      imports: [css()],
      resolveAsset: (reference) =>
        reference.kind === "id" ? `assets/${reference.id}.css` : undefined,
    });
    expect(html).toContain(
      `<link rel="stylesheet" href="assets/css1.css" integrity="sha256-${b64("a{}")}" crossorigin="anonymous">`,
    );
    expect(html).not.toContain("Content-Security-Policy");
  });
});
