import fontUrl from "@fontsource/instrument-serif/files/instrument-serif-latin-400-normal.woff2?url";
import { AssetId, newId } from "@virta/schema";
import { editFontFace } from "@virta/schema/ops";
import { MemoryRouter } from "react-router";
import { expect, it } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { AssetUrlStoreContext } from "../../../canvas/frame/useAssetResolver";
import { createSelectionStore } from "../../../canvas/selection/selection-store";
import { tokenFixture } from "../../../features/tokens/test-fixture";
import { openPanel } from "../../../shell/panels/registry";
import { Shell } from "../../../shell/Shell";
import { UiPrefsProvider } from "../../../shell/UiPrefsProvider";
import { jsonResponse } from "../../../test/fake-fetch";
import { ThemeProvider, ToastProvider } from "../../../ui";
import { LeftPanelContext, type LeftPanelValue } from "../left-context";
import { ProjectAssetsContext } from "./assets-store";
import { assetFixture, fakeProjectAssets, PROJECT } from "./assets-test-utils";
import { ASSETS_PANEL } from "./AssetsPanel";

for (const mode of ["classic", "focus"] as const) {
  for (const theme of ["light", "dark"] as const) {
    it(`shows font details and the icon grid in the ${mode} ${theme} drawer`, async () => {
      await page.viewport(1440, 900);
      const { project } = tokenFixture();
      const font = assetFixture({
        id: crypto.randomUUID(),
        kind: "font",
        mime: "font/woff2",
        name: "Display.woff2",
      });
      editFontFace(project, font.id, "Display", {}, "user");
      const id = newId<"IconSetId">();
      project.library
        .record("iconSets")!
        .set(
          id,
          { id, name: "ui", icons: { "arrow-right": AssetId.parse(crypto.randomUUID()) } },
          "user",
        );
      const arrow =
        "data:image/svg+xml," +
        encodeURIComponent(
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path stroke="gray" stroke-width="2" fill="none" d="M3 12h17m-6-6 6 6-6 6"/></svg>',
        );
      const { store } = fakeProjectAssets({
        assets: [font],
        routes: {
          [`POST /projects/${PROJECT}/asset-urls`]: (call) => {
            const { ids } = call.body as { ids: string[] };
            return jsonResponse({
              aliases: {},
              ids: Object.fromEntries(
                ids.map((assetId) => [
                  assetId,
                  {
                    status: "ready",
                    assetId,
                    mime: assetId === font.id ? font.mime : "image/svg+xml",
                    url: assetId === font.id ? fontUrl : arrow,
                    expiresAt: new Date(Date.now() + 3600000).toISOString(),
                  },
                ]),
              ),
            });
          },
        },
      });
      store.start();
      try {
        const panel = {
          project,
          selection: createSelectionStore(),
          pageOps: { role: "editor" },
          boards: [],
        } as unknown as LeftPanelValue;
        await render(
          <ThemeProvider>
            <ToastProvider>
              <UiPrefsProvider saved={{ mode, theme }}>
                <MemoryRouter>
                  <LeftPanelContext value={panel}>
                    <AssetUrlStoreContext value={store.previews}>
                      <ProjectAssetsContext value={store}>
                        <Shell
                          aria-label="Project editor"
                          workspace={{ name: "Studio", href: "/" }}
                          projectName="Typography"
                          boards={[]}
                          boardId={null}
                        >
                          <div />
                        </Shell>
                      </ProjectAssetsContext>
                    </AssetUrlStoreContext>
                  </LeftPanelContext>
                </MemoryRouter>
              </UiPrefsProvider>
            </ToastProvider>
          </ThemeProvider>,
        );
        openPanel(ASSETS_PANEL, { assetId: font.id });
        await expect.element(page.getByText("Available in text styles")).toBeVisible();
        await expect.element(page.getByText("Registered family")).toBeVisible();
        const section = page.getByRole("region", { name: "Font family" }).element();
        expect(section.closest(".v-drawer")).toBeTruthy();
        expect(document.documentElement.dataset.theme).toBe(theme);
        expect(document.documentElement.dataset.mode).toBe(mode);
        await expect
          .poll(() =>
            Array.from(document.fonts).some(
              (face) => face.family.includes(font.id) && face.status === "loaded",
            ),
          )
          .toBe(true);
        section.scrollIntoView({ block: "center" });
        await page.screenshot({ path: `test-results/fonts-${mode}-${theme}.png` });
        await page.getByRole("button", { name: "All assets", exact: true }).click();
        await page.getByRole("button", { name: /Icon sets/ }).click();
        await page.getByRole("button", { name: "ui", exact: true }).click();
        await expect.element(page.getByText("arrow-right", { exact: true })).toBeVisible();
        await page.screenshot({ path: `test-results/icons-${mode}-${theme}.png` });
      } finally {
        store.stop();
      }
    });
  }
}
