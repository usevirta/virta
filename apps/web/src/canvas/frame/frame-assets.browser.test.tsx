/**
 * `asset://` references in frames (M4-06) on the production path: the real frame environment
 * composes with `composeFrameDocument` and its CSP, and the signed URLs point at the configured
 * render origin, which answers with real images. The frame signs its references through the
 * project's asset URL store before loading, swaps resolved sheets in without reloading, waits out
 * pending assets and follows alias changes, while the page source keeps the references as written.
 */
import { addComponent, ComponentId, componentSourceDocId } from "@virta/schema";
import { useEffect, type ReactNode } from "react";
import { beforeAll, describe, expect, inject, it } from "vitest";
import { commands } from "vitest/browser";
import { resolveRenderOrigin } from "./frame-env";
import { PROJECT_DOC, renderFrame, SOURCE } from "./frame-test-utils";
import {
  AssetUrlStoreContext,
  createAssetUrlStore,
  useInvalidateAssetAliases,
  type AssetUrlEntry,
  type AssetUrlsAnswer,
  type AssetUrlsRequest,
} from "./useAssetResolver";

declare module "vitest/browser" {
  interface BrowserCommands {
    serveScripts: (host: string, files: Record<string, string | string[]>) => Promise<void>;
    serveFile: (host: string, path: string, base64: string, contentType: string) => Promise<void>;
  }
}

const RUNTIME_VERSION = "0123456789abcdef";
const LOGO = "6f9619ff-8b86-4011-b42d-00c04fc96401";
const HERO = "6f9619ff-8b86-4011-b42d-00c04fc96402";
const ICON = "6f9619ff-8b86-4011-b42d-00c04fc96403";
const CARD = ComponentId.parse("comp00000001");

const origin = resolveRenderOrigin(import.meta.env) ?? "";

/** A PNG of the given size, base64 encoded. */
function png(width: number, height: number): string {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas.toDataURL("image/png").slice("data:image/png;base64,".length);
}

/** Signed render origin URL as the API returns it, for an image served at `/a/<id>`. */
const signed = (assetId: string, sig = "s1") =>
  `${origin}/a/${assetId}?ws=w&exp=4102444800&kid=k1&sig=${sig}`;

const ready = (assetId: string, url = signed(assetId)): AssetUrlEntry => ({
  status: "ready",
  assetId,
  mime: "image/png",
  url,
  expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
});

beforeAll(async () => {
  const host = new URL(origin).host;
  await commands.serveScripts(host, {
    "/runtime/manifest.json": JSON.stringify({
      version: RUNTIME_VERSION,
      url: `/runtime/${RUNTIME_VERSION}.js`,
    }),
    [`/runtime/${RUNTIME_VERSION}.js`]: inject("runtimeBundle"),
  });
  await commands.serveFile(host, `/a/${LOGO}`, png(3, 2), "image/png");
  await commands.serveFile(host, `/a/${HERO}`, png(4, 4), "image/png");
  await commands.serveFile(host, `/a/${ICON}`, png(7, 5), "image/png");
});

/** Answers `probe` with what the page shows; `check` ticks the checkbox (interaction state). */
const PROBE_JS = `addEventListener("message", (event) => {
  if (event.data === "check") document.getElementById("box").checked = true;
  if (event.data !== "probe") return;
  const image = (id) => {
    const element = document.getElementById(id);
    return element ? { src: element.getAttribute("src"), width: element.complete ? element.naturalWidth : null } : null;
  };
  const hero = document.getElementById("hero");
  const card = document.querySelector("app-card");
  const icon = card && (card.shadowRoot || card).querySelector("img");
  parent.postMessage({
    probe: {
      logo: image("logo"),
      background: hero ? getComputedStyle(hero).backgroundImage : null,
      checked: document.getElementById("box")?.checked ?? null,
      icon: icon ? { src: icon.getAttribute("src"), width: icon.complete ? icon.naturalWidth : null } : null,
    },
  }, "*");
});`;

type Image = { src: string | null; width: number | null } | null;
type Probe = { logo: Image; background: string | null; checked: boolean | null; icon: Image };

type Answers = { ids?: Record<string, AssetUrlEntry>; aliases?: Record<string, AssetUrlEntry> };

/** Invalidates the aliases through the hook alias change handlers use, when asked to. */
function AliasChanges({
  children,
  onReady,
}: {
  children: ReactNode;
  onReady: (run: () => void) => void;
}) {
  const invalidate = useInvalidateAssetAliases();
  useEffect(() => {
    onReady(invalidate);
  }, [invalidate, onReady]);
  return children;
}

async function renderAssetFrame(
  answer: (request: AssetUrlsRequest) => Answers,
  fields: { html: string; managedCss?: string },
  setup?: Parameters<typeof renderFrame>[1],
) {
  const requests: AssetUrlsRequest[] = [];
  const store = createAssetUrlStore({
    fetchUrls: (request) => {
      requests.push(request);
      const { ids = {}, aliases = {} } = answer(request);
      const result: AssetUrlsAnswer = {
        ids: new Map(Object.entries(ids)),
        aliases: new Map(Object.entries(aliases)),
      };
      return Promise.resolve(result);
    },
  });
  let invalidateAliases: () => void = () => undefined;
  const rendered = await renderFrame({ x: 40, y: 120, w: 400, h: 200 }, (project, nodes) => (
    <AssetUrlStoreContext value={store}>
      <AliasChanges
        onReady={(run) => {
          invalidateAliases = run;
        }}
      >
        {setup ? setup(project, nodes) : nodes}
      </AliasChanges>
    </AssetUrlStoreContext>
  ));
  await expect.poll(() => rendered.collab.subdoc(SOURCE)).toBeDefined();
  rendered.write({ js: PROBE_JS, ...fields });
  const send = (message: string) => rendered.iframe()?.contentWindow?.postMessage(message, "*");
  const probe = async (): Promise<Probe> => {
    let result: Probe | null = null;
    const onMessage = (event: MessageEvent) => {
      const data: unknown = event.data;
      if (event.source !== rendered.iframe()?.contentWindow || !data || typeof data !== "object")
        return;
      if ("probe" in data) result = data.probe as Probe;
    };
    window.addEventListener("message", onMessage);
    try {
      await expect
        .poll(() => {
          send("probe");
          return result;
        })
        .not.toBeNull();
    } finally {
      window.removeEventListener("message", onMessage);
    }
    return result as unknown as Probe;
  };
  return {
    ...rendered,
    store,
    requests,
    probe,
    send,
    invalidateAliases: () => invalidateAliases(),
  };
}

describe("frame assets", () => {
  it('renders <img src="asset://…"> from the render origin, leaving the source as written', async () => {
    const html = `<img id="logo" src="asset://${LOGO}">`;
    const frame = await renderAssetFrame(() => ({ ids: { [LOGO]: ready(LOGO) } }), { html });
    await expect.poll(frame.probe).toMatchObject({ logo: { src: signed(LOGO), width: 3 } });
    expect(frame.requests).toEqual([{ ids: [LOGO], aliases: [] }]);
    expect(frame.iframe()?.srcdoc).toContain("Content-Security-Policy");
    expect(frame.collab.subdoc(SOURCE)?.getText("html").toJSON()).toBe(html);
  });

  it("settles a malformed reference locally and still signs the valid ones", async () => {
    const frame = await renderAssetFrame(() => ({ ids: { [LOGO]: ready(LOGO) } }), {
      html: `<img id="logo" src="asset://${LOGO}"><img src="asset://not-a-uuid"><img src="asset://@${"x".repeat(129)}">`,
    });
    await expect.poll(frame.probe).toMatchObject({ logo: { src: signed(LOGO), width: 3 } });
    expect(frame.requests).toEqual([{ ids: [LOGO], aliases: [] }]);
  });

  it("shows a pending asset as written, then reloads once it is ready", async () => {
    let attempts = 0;
    const frame = await renderAssetFrame(
      () =>
        attempts++ === 0
          ? { ids: { [LOGO]: { status: "pending", assetId: LOGO } } }
          : { ids: { [LOGO]: ready(LOGO) } },
      { html: `<img id="logo" alt="" src="asset://${LOGO}">` },
    );
    await expect.poll(frame.probe).toMatchObject({ logo: { src: `asset://${LOGO}` } });
    await expect
      .poll(frame.probe, { timeout: 8000 })
      .toMatchObject({ logo: { src: signed(LOGO), width: 3 } });
    expect(attempts).toBe(2);
  });

  it("swaps a background image of the managed sheet in without reloading, and follows alias changes", async () => {
    let target = signed(HERO, "first");
    const frame = await renderAssetFrame(() => ({ aliases: { hero: ready(HERO, target) } }), {
      html: '<div id="hero" style="width:10px;height:10px"></div><input id="box" type="checkbox">',
    });
    await expect.poll(frame.probe).toMatchObject({ background: "none", checked: false });
    frame.send("check");
    await expect.poll(frame.probe).toMatchObject({ checked: true });

    // As the Appearance panel writes it (M2-08): swapped into the loaded document.
    frame.write({ managedCss: '#hero { background-image: url("asset://@hero"); }' });
    await expect.poll(frame.probe).toMatchObject({ background: `url("${target}")`, checked: true });

    // An alias change, through the hook its event handler uses: still no reload.
    target = signed(HERO, "second");
    frame.invalidateAliases();
    await expect.poll(frame.probe).toMatchObject({ background: `url("${target}")`, checked: true });
    expect(frame.requests).toEqual([
      { ids: [], aliases: ["hero"] },
      { ids: [], aliases: ["hero"] },
    ]);
    expect(frame.collab.subdoc(SOURCE)?.getText("managedCss").toJSON()).toContain("asset://@hero");
  });

  it("signs an image used only inside a component", async () => {
    const frame = await renderAssetFrame(
      () => ({ ids: { [ICON]: ready(ICON) } }),
      { html: "<app-card></app-card>" },
      (project, nodes) => {
        addComponent(
          project,
          { id: CARD, tag: "app-card", name: "Card", props: [], slots: [], encapsulation: "light" },
          "system",
        );
        return nodes;
      },
    );
    const master = componentSourceDocId(PROJECT_DOC, CARD);
    await expect.poll(() => frame.collab.subdoc(master)).toBeDefined();
    const template = `<img src="asset://${ICON}">`;
    frame.collab.subdoc(master)?.getText("template").insert(0, template);
    await expect.poll(frame.probe).toMatchObject({ icon: { src: signed(ICON), width: 7 } });
    expect(frame.collab.subdoc(master)?.getText("template").toJSON()).toBe(template);
  });
});
