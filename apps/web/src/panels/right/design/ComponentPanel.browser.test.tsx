import { deriveVid } from "@virta/components";
import { ComponentId, componentSourceDocId, createComponent, DocId } from "@virta/schema";
import { afterEach, describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";
import { jsonResponse } from "../../../test/fake-fetch";
import { FRAME, GRANT, LOCK_PATH, renderDesignTab } from "./design-test-utils";

const PROJECT_DOC = DocId.parse("dddddddd-dddd-4ddd-8ddd-dddddddddddd");
const BUTTON = ComponentId.parse("comp00000001");
const BUTTON_SOURCE = componentSourceDocId(PROJECT_DOC, BUTTON);
const TEMPLATE =
  '<button class="btn virta-r0000001" data-vid="r0000001"><span class="virta-r0000002" data-vid="r0000002"><slot></slot></span></button>';
const MASTER_CSS = ".virta-r0000002 {\n  font-weight: 700;\n}\n";
const HTML =
  '<main data-vid="mc8r3t2n"><v-button variant="primary" block data-vid="ck9p2vte">Go to checkout</v-button></main>';
const RECT = { x: 0, y: 0, width: 300, height: 40 };

let cleanup: (() => void) | null = null;
afterEach(() => {
  cleanup?.();
  cleanup = null;
});

async function setup() {
  const tab = await renderDesignTab(
    { [`POST ${LOCK_PATH}`]: jsonResponse(GRANT) },
    { projectDocId: PROJECT_DOC },
  );
  cleanup = () => tab.locks.stop();
  tab.project.library.y.set("prefix", "v");
  const created = createComponent(
    tab.project,
    {
      id: BUTTON,
      tag: "v-button",
      name: "Button",
      props: [
        { id: "p1", name: "block", type: "boolean" },
        { id: "p2", name: "label", type: "string" },
      ],
      slots: [{ id: "s1", name: "" }],
      variants: [{ id: "x1", name: "variant", values: ["primary", "secondary"] }],
    },
    {},
    "user",
  );
  expect(created.ok).toBe(true);
  await tab.edit();
  tab.source().getText("html").insert(0, HTML);
  const html = () => tab.source().getText("html").toJSON();
  /** Selects an element; the first selection opens the master, which gets its sources then. */
  const select = async (vid: string, tag: string) => {
    tab.modes.selectElement(FRAME, { vid, tag, rect: RECT });
    await expect.element(tab.screen.getByText("Locked by you")).toBeVisible();
    await expect.poll(() => tab.collab.subdoc(BUTTON_SOURCE) !== undefined).toBe(true);
    const master = tab.collab.subdoc(BUTTON_SOURCE)!;
    if (master.getText("template").length === 0) {
      master.getText("template").insert(0, TEMPLATE);
      master.getText("css").insert(0, MASTER_CSS);
    }
    await expect.element(tab.screen.getByTestId("design-component")).toBeVisible();
  };
  return { ...tab, html, select };
}

describe("ComponentPanel", () => {
  it("writes the variant and props of the instance as attributes", async () => {
    const { screen, html, select } = await setup();
    await select("ck9p2vte", "v-button");
    await expect.element(screen.getByText("Button", { exact: true })).toBeVisible();
    const variant = screen.getByRole("combobox", { name: "variant" });
    await expect.element(variant).toHaveValue("primary");
    await variant.selectOptions("secondary");
    expect(html()).toContain('<v-button variant="secondary" block data-vid="ck9p2vte">');

    await screen.getByRole("switch", { name: "block" }).click({ force: true });
    await expect.poll(html).toContain('<v-button variant="secondary" data-vid="ck9p2vte">');

    await userEvent.fill(screen.getByRole("textbox", { name: "label" }), "Pay now");
    await userEvent.keyboard("{Enter}");
    expect(html()).toContain('label="Pay now"');
  });

  it("edits the default slot text of the host", async () => {
    const { screen, html, select } = await setup();
    await select("ck9p2vte", "v-button");
    await userEvent.fill(screen.getByRole("textbox", { name: "default" }), "Checkout");
    await userEvent.keyboard("{Enter}");
    expect(html()).toContain('data-vid="ck9p2vte">Checkout</v-button>');
  });

  it("resolves an expanded element to its instance host", async () => {
    const { screen, html, select } = await setup();
    await select(deriveVid("ck9p2vte", "r0000002"), "span");
    await expect.element(screen.getByText("Inside an instance of <v-button>")).toBeVisible();
    await expect.element(screen.getByText(/Part of <v-button>/)).toBeVisible();
    await screen.getByRole("combobox", { name: "variant" }).selectOptions("secondary");
    expect(html()).toContain('variant="secondary"');
  });

  it("detaches the instance, once confirmed, into self-contained markup with the master's rules", async () => {
    const { screen, html, select, source } = await setup();
    // The master's template has reached the page once its parts resolve.
    await select(deriveVid("ck9p2vte", "r0000002"), "span");
    await expect.element(screen.getByText("Inside an instance of <v-button>")).toBeVisible();
    await select("ck9p2vte", "v-button");
    await screen.getByRole("button", { name: "Detach instance" }).click();
    // The detach asks first (07 · Edit from instance), with nothing to apply to the master.
    const dialog = screen.getByRole("dialog", { name: "Edit component from instance" });
    await expect.element(dialog.getByRole("radio", { name: /Apply to component/ })).toBeDisabled();
    await dialog.getByRole("button", { name: "Detach instance" }).click();
    const label = deriveVid("ck9p2vte", "r0000002");
    await expect
      .poll(html)
      .toBe(
        `<main data-vid="mc8r3t2n"><button class="btn virta-ck9p2vte" data-vid="ck9p2vte"><span class="virta-${label}" data-vid="${label}">Go to checkout</span></button></main>`,
      );
    expect(source().getText("managedCss").toJSON()).toContain(`.virta-${label}`);
    await expect.element(screen.getByTestId("design-component")).not.toBeInTheDocument();
  });
});
