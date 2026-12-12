/**
 * The project's token sheet in frames (M3-06) on the production path: the real frame environment
 * composes the tokens sheet and the `<html>` mode attributes, a token edit is swapped into the
 * live frame without reloading, and "Change variable mode" sets `data-mode-*` on its `<html>`.
 */
import {
  NodeId,
  type CollectionId,
  type FrameNode,
  type ModeId,
  type ProjectDocAccessor,
} from "@virta/schema";
import { setFrameModes } from "@virta/schema/ops";
import { BOARD, frame } from "@virta/schema/ops/test-utils";
import {
  addMode,
  createCollection,
  createVariable,
  htmlAttributes,
  readTokenSet,
  setCssName,
  setValue,
} from "@virta/tokens";
import { beforeAll, describe, expect, inject, it } from "vitest";
import { commands, type Locator } from "vitest/browser";
import { FrameModes } from "../../panels/right/FrameModes";
import { ThemeProvider, useTheme } from "../../ui";
import { resolveRenderOrigin } from "./frame-env";
import { FRAME, PAGE, renderFrames, SOURCE } from "./frame-test-utils";

declare module "vitest/browser" {
  interface BrowserCommands {
    serveScripts: (host: string, files: Record<string, string | string[]>) => Promise<void>;
  }
}

const RUNTIME_VERSION = "0123456789abcdef";
const origin = resolveRenderOrigin(import.meta.env) ?? "";

beforeAll(async () => {
  await commands.serveScripts(new URL(origin).host, {
    "/runtime/manifest.json": JSON.stringify({
      version: RUNTIME_VERSION,
      url: `/runtime/${RUNTIME_VERSION}.js`,
    }),
    [`/runtime/${RUNTIME_VERSION}.js`]: inject("runtimeBundle"),
  });
});

/**
 * Answers `probe` with the box color, the mode attribute, every `data-*` attribute of `<html>`
 * but the runtime's own, and the checkbox (interaction state, lost on a reload).
 */
const PROBE_JS = `addEventListener("message", (event) => {
  if (event.data === "check") document.getElementById("box").checked = true;
  if (event.data !== "probe") return;
  const root = document.documentElement;
  parent.postMessage({
    probe: {
      color: getComputedStyle(document.getElementById("swatch")).backgroundColor,
      mode: root.getAttribute("data-mode-theme"),
      attributes: Object.fromEntries(root.getAttributeNames()
        .filter((name) => name.startsWith("data-") && !name.startsWith("data-virta-"))
        .map((name) => [name, root.getAttribute(name)])),
      checked: document.getElementById("box").checked,
    },
  }, "*");
});`;

type Probe = {
  color: string;
  mode: string | null;
  attributes: Record<string, string>;
  checked: boolean;
};

const SECOND = NodeId.parse("frame0000002");

/** Clicks a control the frames may cover on the test page (the board is not laid out). */
function press(locator: Locator) {
  (locator.element() as HTMLElement).click();
}

/** Switches the interface theme, as the theme menu does. */
function UiTheme() {
  const { setTheme } = useTheme();
  return (
    <>
      <button type="button" onClick={() => setTheme("dark")}>
        Interface dark
      </button>
      <button type="button" onClick={() => setTheme("light")}>
        Interface light
      </button>
    </>
  );
}

function seedTokens(project: ProjectDocAccessor) {
  const { collectionId, modeId } = createCollection(
    project,
    { name: "Theme", modeName: "Light" },
    "user",
  );
  const dark = addMode(project, collectionId, "Dark", "user");
  const brand = createVariable(
    project,
    collectionId,
    { name: "color/brand/primary", type: "color" },
    "user",
  );
  setValue(project, collectionId, brand.id, modeId, "#ff0000", "user");
  setValue(project, collectionId, brand.id, dark, "#0000ff", "user");
  return { collectionId, light: modeId, dark, brand: brand.id };
}

const FIRST_FRAME = frame(FRAME, { name: "Home", pageId: PAGE, x: 40, y: 120, w: 400, h: 200 });

async function renderTokenFrame(frames: FrameNode[] = [FIRST_FRAME]) {
  const rendered = await renderFrames(frames, (project, nodes) => (
    <ThemeProvider defaultTheme="light">
      {nodes}
      <FrameModes project={project} boardId={BOARD} frameId={FRAME} />
      <UiTheme />
    </ThemeProvider>
  ));
  const tokens = seedTokens(rendered.project);
  await expect.poll(() => rendered.collab.subdoc(SOURCE)).toBeDefined();
  rendered.write({
    js: PROBE_JS,
    html: '<div id="swatch" style="width:10px;height:10px;background:var(--color-brand-primary)"></div><input id="box" type="checkbox">',
  });
  const iframeOf = (id: NodeId) =>
    document.querySelector<HTMLIFrameElement>(`[data-node-id=${id}] iframe`);
  const sendTo = (id: NodeId, message: string) =>
    iframeOf(id)?.contentWindow?.postMessage(message, "*");
  const send = (message: string) => sendTo(FRAME, message);
  const probeOf = async (id: NodeId): Promise<Probe> => {
    let result: Probe | null = null;
    const onMessage = (event: MessageEvent) => {
      const data: unknown = event.data;
      if (event.source !== iframeOf(id)?.contentWindow || !data || typeof data !== "object") return;
      if ("probe" in data) result = data.probe as Probe;
    };
    window.addEventListener("message", onMessage);
    try {
      await expect
        .poll(() => {
          sendTo(id, "probe");
          return result;
        })
        .not.toBeNull();
    } finally {
      window.removeEventListener("message", onMessage);
    }
    return result as unknown as Probe;
  };
  const probe = () => probeOf(FRAME);
  return { ...rendered, tokens, send, sendTo, probe, probeOf };
}

describe("frame tokens", () => {
  it("swaps a color variable edit into the live frame without reloading", async () => {
    const frame = await renderTokenFrame();
    await expect.poll(frame.probe).toMatchObject({ color: "rgb(255, 0, 0)", mode: null });
    expect(frame.iframe()?.srcdoc).toContain('data-virta-sheet="tokens"');
    frame.send("check");
    await expect.poll(frame.probe).toMatchObject({ checked: true });

    const { collectionId, light, brand } = frame.tokens;
    setValue(frame.project, collectionId, brand, light, "#00ff00", "user");
    await expect.poll(frame.probe).toMatchObject({ color: "rgb(0, 255, 0)", checked: true });
  });

  it('choosing "Dark" sets data-mode-theme="dark" on the frame <html>, and "Auto" removes it', async () => {
    const frame = await renderTokenFrame();
    await expect.poll(frame.probe).toMatchObject({ color: "rgb(255, 0, 0)" });
    frame.send("check");
    await expect.poll(frame.probe).toMatchObject({ checked: true });

    const modes = frame.screen.getByRole("radiogroup", { name: "Theme mode" });
    await modes.getByRole("radio", { name: "Dark" }).click();
    await expect
      .poll(frame.probe)
      .toMatchObject({ mode: "dark", color: "rgb(0, 0, 255)", checked: true });
    expect(Object.keys(frame.node.toJSON().modes as object)).toEqual([frame.tokens.collectionId]);
    // The interface theme is not the frame's: the editor's <html> keeps its own attributes.
    expect(document.documentElement.hasAttribute("data-mode-theme")).toBe(false);

    await modes.getByRole("radio", { name: "Auto" }).click();
    await expect.poll(frame.probe).toMatchObject({ mode: null, color: "rgb(255, 0, 0)" });
    expect(frame.node.toJSON().modes).toBeUndefined();
  });

  it("leaves the frame modes alone when the interface theme changes", async () => {
    const frame = await renderTokenFrame();
    await expect.poll(frame.probe).toMatchObject({ mode: null, color: "rgb(255, 0, 0)" });
    frame.send("check");

    // Auto follows the board preview, not the interface: still the default mode.
    press(frame.screen.getByRole("button", { name: "Interface dark" }));
    await expect.poll(() => document.documentElement.dataset["theme"]).toBe("dark");
    await expect.poll(frame.probe).toMatchObject({ mode: null, color: "rgb(255, 0, 0)" });

    press(
      frame.screen
        .getByRole("radiogroup", { name: "Theme mode" })
        .getByRole("radio", { name: "Dark" }),
    );
    await expect.poll(frame.probe).toMatchObject({ mode: "dark", color: "rgb(0, 0, 255)" });
    press(frame.screen.getByRole("button", { name: "Interface light" }));
    await expect.poll(() => document.documentElement.dataset["theme"]).toBe("light");
    await expect
      .poll(frame.probe)
      .toMatchObject({ mode: "dark", color: "rgb(0, 0, 255)", checked: true });
  });

  it("keeps two frames in different modes apart", async () => {
    const second = frame(SECOND, { name: "Copy", pageId: PAGE, x: 500, y: 120, w: 400, h: 200 });
    const frames = await renderTokenFrame([FIRST_FRAME, second]);
    const { collectionId, dark } = frames.tokens;
    // Two frames boot side by side: slower than one on a busy machine.
    const BOOT = { timeout: 10_000 };
    await expect.poll(() => frames.probeOf(SECOND), BOOT).toMatchObject({ mode: null });
    await expect.poll(frames.probe, BOOT).toMatchObject({ mode: null });

    setFrameModes(frames.project, BOARD, SECOND, { [collectionId]: dark });
    await expect
      .poll(() => frames.probeOf(SECOND))
      .toMatchObject({ mode: "dark", color: "rgb(0, 0, 255)" });
    await expect.poll(frames.probe).toMatchObject({ mode: null, color: "rgb(255, 0, 0)" });

    press(
      frames.screen
        .getByRole("radiogroup", { name: "Theme mode" })
        .getByRole("radio", { name: "Light" }),
    );
    await expect.poll(frames.probe).toMatchObject({ mode: "light", color: "rgb(255, 0, 0)" });
    await expect
      .poll(() => frames.probeOf(SECOND))
      .toMatchObject({ mode: "dark", color: "rgb(0, 0, 255)" });
  });

  it("sends every attribute name a token set gives into the live frame", async () => {
    const frame = await renderTokenFrame();
    await expect.poll(frame.probe).toMatchObject({ attributes: {} });
    frame.send("check");
    await expect.poll(frame.probe).toMatchObject({ checked: true });

    // Underscores and repeated dashes (slugs, CSS name overrides), and a collection whose name
    // has no slug, selected by its id.
    const { project } = frame;
    const scheme = createCollection(project, { name: "Color_Scheme", modeName: "Day" }, "user");
    const night = addMode(project, scheme.collectionId, "Night", "user");
    const flag = createVariable(
      project,
      scheme.collectionId,
      { name: "my_flag", type: "boolean" },
      "user",
    );
    setValue(project, scheme.collectionId, flag.id, scheme.modeId, true, "user");
    const label = createVariable(
      project,
      scheme.collectionId,
      { name: "label", type: "string" },
      "user",
    );
    setValue(project, scheme.collectionId, label.id, scheme.modeId, "on", "user");
    setCssName(project, scheme.collectionId, label.id, "--Label--Main_", "user");
    const unnamed = createCollection(project, { name: "★", modeName: "A" }, "user");
    const second = addMode(project, unnamed.collectionId, "B", "user");

    const modes: Partial<Record<CollectionId, ModeId>> = {
      [scheme.collectionId]: night,
      [unnamed.collectionId]: second,
    };
    setFrameModes(project, BOARD, FRAME, modes);
    const expected = Object.fromEntries(
      Object.entries(htmlAttributes(readTokenSet(project).tokens, modes)).map(([name, value]) => [
        name.toLowerCase(),
        value,
      ]),
    );
    expect(Object.keys(expected)).toEqual(
      expect.arrayContaining([
        "data-mode-color_scheme",
        "data-my_flag",
        "data-label--main_",
        `data-mode-${unnamed.collectionId.toLowerCase()}`,
      ]),
    );
    await expect.poll(frame.probe).toMatchObject({ attributes: expected, checked: true });

    // A live mode change on the underscore name, then back to Auto: no reload.
    press(
      frame.screen
        .getByRole("radiogroup", { name: "Color_Scheme mode" })
        .getByRole("radio", { name: "Day" }),
    );
    await expect.poll(frame.probe).toMatchObject({
      attributes: { "data-mode-color_scheme": "day" },
      checked: true,
    });
    press(
      frame.screen
        .getByRole("radiogroup", { name: "Color_Scheme mode" })
        .getByRole("radio", { name: "Auto" }),
    );
    await expect
      .poll(async () => (await frame.probe()).attributes["data-mode-color_scheme"] ?? null)
      .toBeNull();
    expect((await frame.probe()).checked).toBe(true);
  });
});
