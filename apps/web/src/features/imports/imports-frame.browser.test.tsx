/**
 * External imports in frames (M5-15) on the production path: the real frame environment composes
 * the document, the bundle and the sheet come from the render origin through signed URLs, and the
 * browser checks them against the SHA-256 each import is pinned to.
 */
import { AssetId, ImportId } from "@virta/schema";
import { beforeAll, describe, expect, inject, it } from "vitest";
import { commands } from "vitest/browser";
import { resolveRenderOrigin } from "../../canvas/frame/frame-env";
import { renderFrame, SOURCE } from "../../canvas/frame/frame-test-utils";
import {
  AssetUrlStoreContext,
  createAssetUrlStore,
  type AssetUrlEntry,
} from "../../canvas/frame/useAssetResolver";

declare module "vitest/browser" {
  interface BrowserCommands {
    serveScripts: (host: string, files: Record<string, string | string[]>) => Promise<void>;
    serveFile: (host: string, path: string, base64: string, contentType: string) => Promise<void>;
  }
}

const RUNTIME_VERSION = "0123456789abcdef";
const BUNDLE = AssetId.parse("6f9619ff-8b86-4011-b42d-00c04fc96501");
const SHEET = AssetId.parse("6f9619ff-8b86-4011-b42d-00c04fc96502");
const ESM_IMPORT = ImportId.parse("imp000000001");
const CSS_IMPORT = ImportId.parse("imp000000002");

const BUNDLE_JS = `customElements.define("ext-badge", class extends HTMLElement {
  connectedCallback() {
    this.attachShadow({ mode: "open" }).innerHTML = "<span part=label>External</span>";
  }
});`;
const SHEET_CSS = "ext-badge { display: inline-block; width: 37px; }";

const origin = resolveRenderOrigin(import.meta.env) ?? "";
const signed = (assetId: string) => `${origin}/a/${assetId}?ws=w&exp=4102444800&kid=k1&sig=s`;
const ready = (assetId: string, mime: string): AssetUrlEntry => ({
  status: "ready",
  assetId,
  mime,
  url: signed(assetId),
  expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
});

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

beforeAll(async () => {
  const host = new URL(origin).host;
  await commands.serveScripts(host, {
    "/runtime/manifest.json": JSON.stringify({
      version: RUNTIME_VERSION,
      url: `/runtime/${RUNTIME_VERSION}.js`,
    }),
    [`/runtime/${RUNTIME_VERSION}.js`]: inject("runtimeBundle"),
    [`/a/${BUNDLE}`]: BUNDLE_JS,
  });
  await commands.serveFile(host, `/a/${SHEET}`, btoa(SHEET_CSS), "text/css");
});

/** Answers `probe` with whether the bundle ran and the sheet applied. */
const PROBE_JS = `addEventListener("message", (event) => {
  if (event.data !== "probe") return;
  const badge = document.getElementById("badge");
  parent.postMessage({ probe: {
    defined: Boolean(customElements.get("ext-badge")),
    label: badge?.shadowRoot?.textContent ?? null,
    width: badge ? getComputedStyle(badge).width : null,
  } }, "*");
});`;

type Probe = { defined: boolean; label: string | null; width: string | null };

async function renderWithImports(pins: { bundle: string; sheet: string }) {
  const store = createAssetUrlStore({
    fetchUrls: () =>
      Promise.resolve({
        ids: new Map([
          [BUNDLE, ready(BUNDLE, "text/javascript")],
          [SHEET, ready(SHEET, "text/css")],
        ]),
        aliases: new Map(),
      }),
  });
  const rendered = await renderFrame({ x: 40, y: 120, w: 400, h: 200 }, (project, nodes) => {
    project.imports.set(
      ESM_IMPORT,
      { kind: "esm", assetId: BUNDLE, name: "Kit", sha256: pins.bundle, registers: ["ext-badge"] },
      "system",
    );
    project.imports.set(
      CSS_IMPORT,
      { kind: "css", assetId: SHEET, name: "kit.css", sha256: pins.sheet },
      "system",
    );
    return <AssetUrlStoreContext value={store}>{nodes}</AssetUrlStoreContext>;
  });
  await expect.poll(() => rendered.collab.subdoc(SOURCE)).toBeDefined();
  rendered.write({ html: '<ext-badge id="badge"></ext-badge>', js: PROBE_JS });
  const probe = async (): Promise<Probe | null> => {
    let result: Probe | null = null;
    const onMessage = (event: MessageEvent) => {
      const data: unknown = event.data;
      if (event.source !== rendered.iframe()?.contentWindow || !data || typeof data !== "object")
        return;
      if ("probe" in data) result = data.probe as Probe;
    };
    window.addEventListener("message", onMessage);
    rendered.iframe()?.contentWindow?.postMessage("probe", "*");
    await new Promise((resolve) => setTimeout(resolve, 50));
    window.removeEventListener("message", onMessage);
    return result;
  };
  return { ...rendered, probe };
}

describe("external imports in frames", () => {
  it("runs an ESM bundle registering <ext-badge> and applies the CSS import, both pinned", async () => {
    const frame = await renderWithImports({
      bundle: await sha256(BUNDLE_JS),
      sheet: await sha256(SHEET_CSS),
    });
    await expect
      .poll(frame.probe, { timeout: 8000 })
      .toEqual({ defined: true, label: "External", width: "37px" });
    const srcdoc = frame.iframe()?.srcdoc ?? "";
    expect(srcdoc).toContain(
      `<script type="module" src="${signed(BUNDLE).replaceAll("&", "&amp;")}"`,
    );
    expect(srcdoc).toMatch(/integrity="sha256-[A-Za-z0-9+/]+=*" crossorigin="anonymous"/);
    // The bundle runs in the frame only, never in the editor.
    expect(customElements.get("ext-badge")).toBeUndefined();
  });

  it("does not run a file whose bytes differ from the pinned ones", async () => {
    const frame = await renderWithImports({
      bundle: await sha256("something else"),
      sheet: await sha256("something else"),
    });
    await expect.poll(frame.probe, { timeout: 8000 }).toMatchObject({ defined: false });
    // Long enough for the module to have run had it passed the check.
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(await frame.probe()).toEqual({ defined: false, label: null, width: "auto" });
  });
});
