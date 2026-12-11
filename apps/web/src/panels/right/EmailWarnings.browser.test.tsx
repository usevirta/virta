import { PageId } from "@virta/schema";
import { createCollection, createVariable, setValue } from "@virta/tokens";
import { afterEach, describe, expect, it } from "vitest";
import "../../editor/code/CodePanel";
import { setPanelController, type PanelDef } from "../../shell/panels/registry";
import { renderDesignTab } from "./design/design-test-utils";
import { EMAIL_PANEL, EmailWarningsPanel } from "./EmailWarnings";

const PAGE = PageId.parse("page00000001");
const HTML = [
  '<table data-vid="tb1a2b3c"><tr><td style="position: relative">Hi</td></tr></table>',
  '<acme-card data-vid="ac1a2b3c"></acme-card>',
].join("\n");

let cleanup: (() => void) | null = null;
afterEach(() => {
  cleanup?.();
  cleanup = null;
  setPanelController(null);
});

async function setup(kind: "screen" | "email", withPanel = false) {
  const tab = await renderDesignTab(
    {},
    {
      kind,
      extra: withPanel ? (
        <EmailWarningsPanel
          params={{ pageId: PAGE }}
          placement="drawer"
          mode="classic"
          close={() => undefined}
        />
      ) : null,
    },
  );
  cleanup = () => tab.locks.stop();
  const { collectionId, modeId } = createCollection(
    tab.project,
    { name: "Brand", modeName: "Value" },
    "user",
  );
  const ink = createVariable(
    tab.project,
    collectionId,
    { name: "color/ink", type: "color" },
    "user",
  );
  setValue(tab.project, collectionId, ink.id, modeId, "#111111", "user");
  // The page source opens for the check alone, without edit mode.
  await expect.poll(() => tab.source(), { timeout: 5000 }).toBeTruthy();
  return tab;
}

describe("EmailWarnings", () => {
  it("counts the unsupported constructs of an email page and opens the review", async () => {
    const opened: [string, unknown][] = [];
    setPanelController({
      open: (def: PanelDef, params: unknown) => {
        opened.push([def.id, params]);
      },
      close: () => undefined,
      isOpen: () => false,
    });
    const { screen, source } = await setup("email");
    await expect.element(screen.getByText("No email client warnings")).toBeVisible();
    source().getText("html").insert(0, HTML);
    await expect.element(screen.getByText("2 email client warnings")).toBeVisible();
    await expect.element(screen.getByText("Custom elements, Position")).toBeVisible();
    // A project variable is resolved at export; an unknown one is reported.
    source().getText("css").insert(0, "td { color: var(--color-ink); }");
    await expect.element(screen.getByText("2 email client warnings")).toBeVisible();
    source().getText("css").insert(0, "p { color: var(--nope); }\n");
    await expect.element(screen.getByText("3 email client warnings")).toBeVisible();
    await screen.getByRole("button", { name: "Review" }).click();
    expect(opened).toEqual([[EMAIL_PANEL, { pageId: PAGE }]]);
  });

  it("shows nothing for pages other than email", async () => {
    const { screen, source } = await setup("screen");
    source().getText("html").insert(0, HTML);
    await expect.element(screen.getByRole("combobox", { name: "Type" })).toBeVisible();
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(screen.getByTestId("email-health").query()).toBeNull();
  });

  it("lists each check with its places and the checks passed", async () => {
    const opened: [string, unknown][] = [];
    setPanelController({
      open: (def: PanelDef, params: unknown) => {
        opened.push([def.id, params]);
      },
      close: () => undefined,
      isOpen: () => false,
    });
    const { screen, source } = await setup("email", true);
    const drawer = screen.getByTestId("email-warnings");
    await expect.element(drawer.getByText("All clear")).toBeVisible();
    source().getText("html").insert(0, HTML);
    source().getText("js").insert(0, "go();");
    await expect.element(drawer.getByText("3 to review")).toBeVisible();
    await expect.element(drawer.getByText("Custom elements")).toBeVisible();
    await expect.element(drawer.getByText("Position")).toBeVisible();
    await expect.element(drawer.getByText("JavaScript", { exact: true })).toBeVisible();
    await expect.element(drawer.getByText("No CSS grid")).toBeVisible();
    await expect.element(drawer.getByText("No JavaScript")).not.toBeInTheDocument();
    await drawer.getByRole("button", { name: "Show JS · line 1 in code" }).click();
    expect(opened).toEqual([["code.editor", { tab: "js" }]]);
  });
});
