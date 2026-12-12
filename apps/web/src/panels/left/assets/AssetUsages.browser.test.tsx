import { afterEach, describe, expect, it } from "vitest";
import { render } from "vitest-browser-react";
import { setPanelController, type PanelDef } from "../../../shell/panels/registry";
import { errorResponse } from "../../../test/fake-fetch";
import { ThemeProvider, ToastProvider } from "../../../ui";
import { LeftPanelContext, type LeftPanelValue } from "../left-context";
import { ProjectAssetsContext, type ProjectAssets } from "./assets-store";
import { assetFixture, fakeProjectAssets } from "./assets-test-utils";
import { AssetsDrawer } from "./AssetsPanel";
import type { AssetUsage } from "./assets-api";

const HERO = "c0c0c0c0-0000-4000-8000-000000000001";
const SPARE = "c0c0c0c0-0000-4000-8000-000000000002";
const BOARD = "board0000001";
const FRAME = "frame0000001";
const IMAGE = "image0000001";
const COMPONENT = "comp00000001";

const USAGES: Record<string, AssetUsage[]> = {
  [HERO]: [
    {
      kind: "page",
      pageId: "page00000001",
      name: "Home",
      frame: { boardId: BOARD, nodeId: FRAME },
      via: ["@hero"],
    },
    { kind: "page", pageId: "page00000002", name: "Draft", frame: null, via: ["id"] },
    { kind: "component", componentId: COMPONENT, name: "Card", via: ["id"] },
    { kind: "image", boardId: BOARD, boardName: "Flow", nodeId: IMAGE, via: ["id"] },
  ],
};

let stores: ProjectAssets[] = [];
afterEach(() => {
  for (const store of stores) store.stop();
  stores = [];
  setPanelController(null);
});

async function renderDrawer(
  setup: ReturnType<typeof fakeProjectAssets>,
  params: object | undefined = { assetId: HERO },
) {
  const revealed: { boardId: string; nodeId: string }[] = [];
  const opened: { id: string; params: unknown }[] = [];
  const closed: string[] = [];
  setPanelController({
    open: (def: PanelDef, panelParams: unknown) => opened.push({ id: def.id, params: panelParams }),
    close: (def: PanelDef) => closed.push(def.id),
    isOpen: () => true,
  });
  const left = {
    reveal: (target: { boardId: string; nodeId: string }) => revealed.push(target),
  } as unknown as LeftPanelValue;
  setup.store.start();
  stores.push(setup.store);
  const screen = await render(
    <ThemeProvider defaultTheme="light">
      <ToastProvider>
        <ProjectAssetsContext value={setup.store}>
          <LeftPanelContext value={left}>
            <div style={{ width: 560 }}>
              <AssetsDrawer params={params} placement="drawer" mode="classic" close={() => {}} />
            </div>
          </LeftPanelContext>
        </ProjectAssetsContext>
      </ToastProvider>
    </ThemeProvider>,
  );
  return { ...setup, screen, revealed, opened, closed };
}

const assets = [
  assetFixture({ id: HERO, name: "hero.png" }),
  assetFixture({ id: SPARE, name: "spare.png", sha256: "b".repeat(64) }),
];

describe("asset usages", () => {
  it("lists where an asset is used and shows the page frame when a usage is clicked", async () => {
    const { screen, revealed, closed } = await renderDrawer(
      fakeProjectAssets({ assets, usages: USAGES }),
    );
    const tab = screen.getByRole("tab", { name: /Where used/ });
    await expect.element(tab.getByText("4", { exact: true })).toBeVisible();
    await tab.click();
    await expect.element(screen.getByRole("heading", { name: "Used in 4 places" })).toBeVisible();
    await expect.element(screen.getByText("@hero")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: /Draft/ })).toBeDisabled();

    await screen.getByRole("button", { name: /Home/ }).click();
    expect(revealed).toEqual([{ boardId: BOARD, nodeId: FRAME }]);
    expect(closed).toEqual(["assets.panel"]);
  });

  it("shows image nodes on their board and opens components in their editor", async () => {
    const { screen, revealed, opened } = await renderDrawer(
      fakeProjectAssets({ assets, usages: USAGES }),
    );
    await screen.getByRole("tab", { name: /Where used/ }).click();
    await screen.getByRole("button", { name: /Image on Flow/ }).click();
    expect(revealed).toEqual([{ boardId: BOARD, nodeId: IMAGE }]);
    await screen.getByRole("button", { name: /Card/ }).click();
    expect(opened).toEqual([{ id: "component.editor", params: { componentId: COMPONENT } }]);
  });

  it("reads the usages once per opening, whatever is browsed meanwhile", async () => {
    const { screen, calls } = await renderDrawer(fakeProjectAssets({ assets, usages: USAGES }), {});
    const reads = () => calls.filter((call) => call.url.endsWith("/asset-usages")).length;
    await expect
      .element(screen.getByRole("listitem").nth(0).getByText("412 kB · 4 uses"))
      .toBeVisible();
    await screen.getByRole("listitem").nth(0).click();
    await screen.getByRole("tab", { name: /Where used/ }).click();
    await expect.element(screen.getByText("Used in 4 places")).toBeVisible();
    await screen.getByRole("button", { name: "All assets" }).click();
    await screen.getByRole("listitem").nth(1).click();
    await expect.element(screen.getByRole("tab", { name: /Where used/ })).toBeVisible();
    expect(reads()).toBe(1);
  });

  it("does not offer to delete a library asset", async () => {
    const shared = assetFixture({
      id: SPARE,
      name: "brand-mark.svg",
      projectId: null,
      libraryId: "e0e0e0e0-0000-4000-8000-000000000001",
    });
    const { screen } = await renderDrawer(fakeProjectAssets({ assets: [shared], usages: USAGES }), {
      assetId: SPARE,
    });
    await expect.element(screen.getByRole("button", { name: "Delete asset" })).toBeDisabled();
  });

  it("says when nothing uses the asset", async () => {
    const { screen } = await renderDrawer(fakeProjectAssets({ assets, usages: USAGES }), {
      assetId: SPARE,
    });
    await screen.getByRole("tab", { name: /Where used/ }).click();
    await expect.element(screen.getByText("Not used yet")).toBeVisible();
  });

  it("counts the uses on the cards and marks unused assets", async () => {
    const { screen } = await renderDrawer(fakeProjectAssets({ assets, usages: USAGES }), {});
    const cards = screen.getByRole("listitem");
    await expect.element(cards.nth(0).getByText("412 kB · 4 uses")).toBeVisible();
    await expect.element(cards.nth(1).getByText("Unused")).toBeVisible();
    expect(cards.nth(0).getByText("Unused").query()).toBeNull();
  });

  it("warns that a used asset is referenced before deleting it", async () => {
    const { screen, calls } = await renderDrawer(
      fakeProjectAssets({
        assets,
        usages: USAGES,
        routes: { [`DELETE /assets/${HERO}`]: new Response(null, { status: 204 }) },
      }),
    );
    await screen.getByRole("button", { name: "Delete asset" }).click();
    const alert = screen.getByRole("alert");
    await expect.element(alert.getByText("Delete hero.png?")).toBeVisible();
    await expect
      .element(
        alert.getByText(
          /It is used in 4 places, those references will show a missing asset placeholder\./,
        ),
      )
      .toBeVisible();
    await screen.getByRole("button", { name: "Cancel" }).click();
    expect(calls.some((call) => call.method === "DELETE")).toBe(false);

    await screen.getByRole("button", { name: "Delete asset" }).click();
    await screen.getByRole("button", { name: "Delete", exact: true }).click();
    await expect.element(screen.getByText("Asset deleted")).toBeVisible();
    expect(calls.filter((call) => call.method === "DELETE").map((call) => call.url)).toEqual([
      `/assets/${HERO}`,
    ]);
    // Back to the list, without the deleted asset.
    await expect.element(screen.getByRole("listitem").getByText("spare.png")).toBeVisible();
  });

  it("keeps the asset when the delete is refused", async () => {
    const { screen } = await renderDrawer(
      fakeProjectAssets({
        assets,
        usages: USAGES,
        routes: { [`DELETE /assets/${SPARE}`]: errorResponse(403, "forbidden") },
      }),
      { assetId: SPARE },
    );
    await screen.getByRole("button", { name: "Delete asset" }).click();
    await expect
      .element(screen.getByRole("alert").getByText(/Nothing references it\./))
      .toBeVisible();
    await screen.getByRole("button", { name: "Delete", exact: true }).click();
    await expect.element(screen.getByText("The asset could not be deleted.")).toBeVisible();
    await expect.element(screen.getByText("spare.png", { exact: true }).first()).toBeVisible();
  });

  it("offers a retry when the usages cannot be read", async () => {
    const { screen, calls } = await renderDrawer(
      fakeProjectAssets({
        assets,
        routes: {
          "GET /projects/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/asset-usages": errorResponse(
            503,
            "unavailable",
          ),
        },
      }),
    );
    await screen.getByRole("tab", { name: /Where used/ }).click();
    await expect.element(screen.getByText("Usages could not be loaded")).toBeVisible();
    const before = calls.filter((call) => call.url.endsWith("/asset-usages")).length;
    await screen.getByRole("button", { name: "Try again" }).click();
    await expect
      .poll(() => calls.filter((call) => call.url.endsWith("/asset-usages")).length)
      .toBeGreaterThan(before);
  });
});
