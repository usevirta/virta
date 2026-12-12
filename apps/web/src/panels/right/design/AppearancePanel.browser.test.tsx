import {
  createCollection,
  createEffectStyle,
  createVariable,
  setScopes,
  setValue,
} from "@virta/tokens";
import { afterEach, describe, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import { sourceUndo } from "../../../editor/code/source-undo";
import { jsonResponse } from "../../../test/fake-fetch";
import { assetFixture, fakeProjectAssets } from "../../left/assets/assets-test-utils";
import { FRAME, GRANT, LOCK_PATH, renderDesignTab } from "./design-test-utils";
import type { ElementInfo } from "@virta/runtime/protocol";
import type { ProjectDocAccessor } from "@virta/schema";

const HTML = '<main data-vid="mc8r3t2n"><div class="card" data-vid="cd4r8s2x">Hi</div></main>';
const RECT = { x: 0, y: 0, width: 200, height: 80 };
const CARD: ElementInfo = {
  vid: "cd4r8s2x",
  tag: "div",
  attributes: [{ name: "class", value: "card" }],
  text: "Hi",
  textOnly: true,
  styles: {
    "background-color": "rgb(255, 255, 255)",
    "background-image": "none",
    "border-top-width": "0px",
    "border-top-style": "none",
    "border-top-color": "rgb(0, 0, 0)",
    "border-top-left-radius": "0px",
    "border-top-right-radius": "0px",
    "border-bottom-right-radius": "0px",
    "border-bottom-left-radius": "0px",
    opacity: "1",
    "box-shadow": "rgba(0, 0, 0, 0.2) 0px 2px 8px 0px",
  },
  rect: RECT,
  parent: { tag: "main", display: "block", flexDirection: "row" },
};

let cleanup: (() => void) | null = null;
afterEach(() => {
  cleanup?.();
  cleanup = null;
});

function seedTokens(project: ProjectDocAccessor) {
  const { collectionId, modeId } = createCollection(
    project,
    { name: "Brand", modeName: "Value" },
    "user",
  );
  const brand = createVariable(
    project,
    collectionId,
    { name: "color/brand", type: "color" },
    "user",
  );
  setValue(project, collectionId, brand.id, modeId, "#8C78FF", "user");
  const radius = createVariable(
    project,
    collectionId,
    { name: "radius/md", type: "number" },
    "user",
  );
  setValue(project, collectionId, radius.id, modeId, 12, "user");
  setScopes(project, collectionId, radius.id, ["radius"], "user");
}

async function setup(options: Parameters<typeof renderDesignTab>[1] = {}) {
  const tab = await renderDesignTab({ [`POST ${LOCK_PATH}`]: jsonResponse(GRANT) }, options);
  cleanup = () => {
    tab.locks.stop();
    options.assets?.stop();
  };
  seedTokens(tab.project);
  await tab.edit();
  tab.source().getText("html").insert(0, HTML);
  tab.modes.selectElement(FRAME, { vid: "cd4r8s2x", tag: "div", rect: RECT });
  tab.modes.setInspected(FRAME, { vid: "cd4r8s2x", info: CARD });
  await expect.element(tab.screen.getByTestId("design-appearance")).toBeVisible();
  await expect.element(tab.screen.getByText("Locked by you")).toBeVisible();
  const css = () => tab.source().getText("managedCss").toJSON();
  const commit = async (name: string, value: string) => {
    await userEvent.fill(tab.screen.getByRole("textbox", { name, exact: true }), value);
    await userEvent.keyboard("{Enter}");
  };
  return { ...tab, css, commit };
}

/** A native input's `change` event, as the system picker or a released slider sends it. */
async function change(label: string, value: string) {
  const input = page.getByLabelText(label, { exact: true }).element() as HTMLInputElement;
  input.value = value;
  input.dispatchEvent(new Event("change", { bubbles: true }));
  await Promise.resolve();
}

describe("AppearancePanel", () => {
  it("writes the fill typed, picked or bound to a variable", async () => {
    const { screen, css, commit } = await setup();
    await expect.element(screen.getByRole("textbox", { name: "Fill" })).toHaveValue("#FFFFFF");
    await commit("Fill", "#f00");
    expect(css()).toContain("background-color: #f00;");
    await change("Pick fill color", "#00ff00");
    await expect.poll(css).toContain("background-color: #00FF00;");

    await screen.getByRole("button", { name: "Bind fill to a variable" }).click();
    // Only colors are offered for a fill.
    await expect.element(page.getByRole("button", { name: /radius\/md/ })).not.toBeInTheDocument();
    await page.getByRole("button", { name: /color\/brand/ }).click();
    expect(css()).toContain("background-color: var(--color-brand);");
    await expect.element(screen.getByRole("textbox", { name: "Fill" })).toHaveValue("color/brand");

    // Detached, the fill keeps the variable's value as a literal.
    await screen.getByRole("button", { name: "Bind fill to a variable" }).click();
    await page.getByRole("button", { name: "Detach color/brand" }).click();
    expect(css()).toContain("background-color: #8C78FF;");
  });

  it("binds a unitless number to a length through calc(), showing it in pixels", async () => {
    const { screen, css, project } = await setup();
    const { collectionId, modeId } = createCollection(
      project,
      { name: "Strokes", modeName: "Value" },
      "user",
    );
    const stroke = createVariable(
      project,
      collectionId,
      { name: "stroke/1", type: "number" },
      "user",
    );
    setValue(project, collectionId, stroke.id, modeId, 2, "user");
    setScopes(project, collectionId, stroke.id, ["stroke"], "user");

    await screen.getByRole("button", { name: "Bind Border width to a variable" }).click();
    const row = page.getByRole("button", { name: /stroke\/1/ });
    await expect.element(row).toBeVisible();
    expect(row.element().querySelector("code")?.textContent).toBe("2px");
    await row.click();
    // `border-width: var(--stroke-1)` with `--stroke-1: 2` would not be a length.
    expect(css()).toContain("border-width: calc(var(--stroke-1) * 1px);");
    await expect
      .element(screen.getByRole("textbox", { name: "Border width", exact: true }))
      .toHaveValue("stroke/1");

    // A shadow length too; the shadow stays readable and its other lengths editable.
    const blur = createVariable(project, collectionId, { name: "fx/blur", type: "number" }, "user");
    setValue(project, collectionId, blur.id, modeId, 10, "user");
    setScopes(project, collectionId, blur.id, ["effect"], "user");
    await screen.getByRole("button", { name: "Bind Shadow 1 blur to a variable" }).click();
    await page.getByRole("button", { name: /fx\/blur/ }).click();
    expect(css()).toContain(
      "box-shadow: 0px 2px calc(var(--fx-blur) * 1px) 0px rgba(0, 0, 0, 0.2);",
    );
    await expect
      .element(screen.getByRole("textbox", { name: "Shadow 1 blur", exact: true }))
      .toHaveValue("fx/blur");
  });

  it("applies an effect style as its class", async () => {
    const { screen, project, source } = await setup();
    createEffectStyle(
      project,
      {
        name: "Card",
        effects: [{ type: "drop-shadow", x: 0, y: 4, blur: 12, spread: 0, color: "#00000040" }],
      },
      "user",
    );
    const select = screen.getByRole("combobox", { name: "Effect style" });
    await userEvent.selectOptions(select, "Effect · Card");
    expect(source().getText("html").toJSON()).toContain('class="card fx-card"');
    await userEvent.selectOptions(select, "No effect style");
    expect(source().getText("html").toJSON()).toContain('class="card"');
  });

  it("writes the background image as a url()", async () => {
    const { css, commit } = await setup();
    await commit("Background image", "asset://hero");
    expect(css()).toContain('background-image: url("asset://hero");');
  });

  it("writes a picked asset as the background image", async () => {
    const assetId = "c0c0c0c0-0000-4000-8000-000000000001";
    const { store } = fakeProjectAssets({
      assets: [assetFixture({ id: assetId, name: "hero.png" })],
    });
    store.start();
    const { screen, css } = await setup({ assets: store });
    await screen
      .getByTestId("design-appearance")
      .getByRole("button", { name: "Choose from assets" })
      .click();
    await page.getByRole("dialog").getByRole("listitem").getByText("hero.png").click();
    await expect.poll(css).toContain(`background-image: url("asset://${assetId}");`);
  });

  it("writes the radius linked, bound or per corner", async () => {
    const { screen, css, commit } = await setup();
    await commit("Corner radius", "8");
    expect(css()).toContain("border-radius: 8px;");
    await screen.getByRole("button", { name: "Bind radius to a variable" }).click();
    await page.getByRole("button", { name: /radius\/md/ }).click();
    expect(css()).toContain("border-radius: var(--radius-md);");
    await expect
      .element(screen.getByRole("textbox", { name: "Corner radius" }))
      .toHaveValue("radius/md");

    await screen.getByRole("button", { name: "Radius per corner" }).click();
    await commit("Bottom left radius", "20");
    expect(css()).toContain("border-bottom-left-radius: 20px;");
  });

  it("writes the border of all sides, then of one side", async () => {
    const { screen, css, commit } = await setup();
    await commit("Border width", "2");
    await screen.getByRole("combobox", { name: "Border style" }).selectOptions("solid");
    await commit("Border", "#000");
    expect(css()).toContain("border-width: 2px;");
    expect(css()).toContain("border-style: solid;");
    expect(css()).toContain("border-color: #000;");

    await screen.getByRole("radio", { name: "Left" }).click();
    await commit("Border width", "4");
    await screen.getByRole("combobox", { name: "Border style" }).selectOptions("dashed");
    expect(css()).toContain("border-left-width: 4px;");
    expect(css()).toContain("border-left-style: dashed;");
  });

  it("binds a shadow color to a variable and keeps the list editable", async () => {
    const { screen, css } = await setup();
    await screen.getByRole("button", { name: "Bind shadow 1 color to a variable" }).click();
    await page.getByRole("button", { name: /color\/brand/ }).click();
    expect(css()).toContain("box-shadow: 0px 2px 8px 0px var(--color-brand);");
  });

  it("shows a color bound on every side as bound under All", async () => {
    const { screen, source } = await setup();
    const sides = ["top", "right", "bottom", "left"]
      .map((side) => `    border-${side}-color: var(--color-brand);\n`)
      .join("");
    source()
      .getText("managedCss")
      .insert(0, `@media (max-width: 390px) {\n  .virta-cd4r8s2x {\n${sides}  }\n}\n`);
    await expect
      .element(screen.getByRole("textbox", { name: "Border", exact: true }))
      .toHaveValue("color/brand");
  });

  it("writes the opacity once for a burst of key presses", async () => {
    const { css, source } = await setup();
    let writes = 0;
    source()
      .getText("managedCss")
      .observe(() => {
        writes += 1;
      });
    (page.getByLabelText("Opacity", { exact: true }).element() as HTMLInputElement).focus();
    await userEvent.keyboard("{ArrowLeft>3}");
    expect(writes).toBe(0);
    await userEvent.keyboard("{/ArrowLeft}");
    await expect.poll(css).toContain("opacity: 0.97;");
    expect(writes).toBe(1);
    // One undo step for the burst.
    const history = sourceUndo(source().getText("html"));
    expect(history.manager.undoStack).toHaveLength(1);
    history.undo();
    expect(css()).not.toContain("opacity");
  });

  it("writes the opacity when the slider is released", async () => {
    const { css } = await setup();
    await expect.element(page.getByText("100%")).toBeVisible();
    await change("Opacity", "40");
    await expect.poll(css).toContain("opacity: 0.4;");
  });

  it("edits, adds and removes shadows", async () => {
    const { screen, css, commit } = await setup();
    await expect.element(screen.getByRole("textbox", { name: "Shadow 1 blur" })).toHaveValue("8");
    await commit("Shadow 1 blur", "16");
    expect(css()).toContain("box-shadow: 0px 2px 16px 0px rgba(0, 0, 0, 0.2);");

    await screen.getByRole("button", { name: "Add shadow" }).click();
    expect(css()).toContain(
      "box-shadow: 0px 2px 16px 0px rgba(0, 0, 0, 0.2), 0px 4px 12px 0px rgba(0, 0, 0, 0.15);",
    );
    await screen.getByRole("checkbox", { name: "Inset" }).nth(1).click();
    expect(css()).toContain(", inset 0px 4px 12px 0px rgba(0, 0, 0, 0.15);");

    await screen.getByRole("button", { name: "Remove shadow 1" }).click();
    await screen.getByRole("button", { name: "Remove shadow 1" }).click();
    // none, not removed: the page's own shadow would come back.
    expect(css()).toContain("box-shadow: none;");
  });
});
