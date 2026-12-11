import { afterEach, describe, expect, it } from "vitest";
import { jsonResponse } from "../../../test/fake-fetch";
import { Button, Section } from "../../../ui";
import {
  defineDesignSection,
  removeDesignSection,
  type DesignSectionProps,
} from "./design-sections";
import {
  FRAME,
  GRANT,
  LOCK_PATH as PATH,
  renderDesignTab as setup,
  SINCE,
} from "./design-test-utils";
import type { ApplyResult } from "../../../editor/visual/apply";
import type { ElementInfo } from "@virta/runtime/protocol";

const HTML =
  '<main class="cart" data-vid="mc8r3t2n"><section class="items" data-vid="it4m9s1q">' +
  '<h1 class="title" data-vid="tl2y8c4r">Your cart</h1></section></main>';
const TITLE = { vid: "tl2y8c4r", tag: "h1", rect: { x: 0, y: 0, width: 300, height: 40 } };
const INFO: ElementInfo = {
  vid: "tl2y8c4r",
  tag: "h1",
  attributes: [{ name: "class", value: "title" }],
  text: "Your cart",
  textOnly: true,
  styles: { display: "block", "font-size": "28px" },
  rect: { x: 0, y: 0, width: 300, height: 40 },
  parent: { tag: "section", display: "flex", flexDirection: "column" },
};

/** What the fixture panel's last edit returned. */
let lastResult: ApplyResult | null = null;

/** A property panel as M2-04..09 build them: reads the selection, writes through `apply`. */
function FixturePanel({ element }: DesignSectionProps) {
  return (
    <Section title="Fixture" data-testid="fixture-panel">
      <p data-testid="fixture-computed">{element.computed?.styles.display ?? "unknown"}</p>
      <p data-testid="fixture-parent">{element.computed?.parent?.display ?? "unknown"}</p>
      <p data-testid="fixture-declared">{element.declarations?.["font-size"] ?? "none"}</p>
      <Button
        disabled={!element.editable}
        onClick={() => {
          lastResult = element.apply({ type: "style", decls: { "font-size": "32px" } });
        }}
      >
        Make bigger
      </Button>
    </Section>
  );
}

let cleanup: (() => void) | null = null;
afterEach(() => {
  cleanup?.();
  cleanup = null;
  removeDesignSection("fixture");
  lastResult = null;
});

describe("DesignTab", () => {
  it("shows the panels for the selected element and hides them when it is deselected", async () => {
    defineDesignSection({ id: "fixture", order: 10, component: FixturePanel });
    const { screen, locks, modes, source, edit } = await setup({
      [`POST ${PATH}`]: jsonResponse(GRANT),
    });
    cleanup = () => locks.stop();
    // Board mode: the frame's own properties.
    await expect.element(screen.getByTestId("fixture-panel")).not.toBeInTheDocument();

    await edit();
    await expect.element(screen.getByTestId("design-pick")).toBeVisible();
    source().getText("html").insert(0, HTML);

    modes.selectElement(FRAME, TITLE);
    await expect.element(screen.getByTestId("fixture-panel")).toBeVisible();
    await expect.element(screen.getByTestId("design-element-vid")).toHaveTextContent("tl2y8c4r");
    await expect.element(screen.getByText("Locked by you")).toBeVisible();
    const breakpointText = () => screen.getByTestId("design-breakpoint").element().textContent;
    await expect.poll(breakpointText).toBe("Styles apply to Mobile@media (max-width: 390px)");
    await expect.element(screen.getByRole("button", { name: "Select main.cart" })).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Select section.items" }))
      .toBeVisible();
    // Computed values arrive from the frame's runtime.
    await expect.element(screen.getByTestId("fixture-computed")).toHaveTextContent("unknown");
    modes.setInspected(FRAME, { vid: "tl2y8c4r", info: INFO });
    await expect.element(screen.getByTestId("fixture-computed")).toHaveTextContent("block");
    await expect.element(screen.getByTestId("fixture-parent")).toHaveTextContent("flex");

    // A panel edit lands in managedCss at the frame's breakpoint, and reads back as declared.
    await screen.getByRole("button", { name: "Make bigger" }).click();
    expect(lastResult).toEqual({ status: "applied" });
    expect(source().getText("managedCss").toJSON()).toContain("@media (max-width: 390px)");
    expect(source().getText("html").toJSON()).toContain('class="title virta-tl2y8c4r"');
    await expect.element(screen.getByTestId("fixture-declared")).toHaveTextContent("32px");

    // Breadcrumbs select an ancestor.
    await screen.getByRole("button", { name: "Select section.items" }).click();
    expect(modes.getSnapshot().element?.vid).toBe("it4m9s1q");

    modes.selectElement(FRAME, null);
    await expect.element(screen.getByTestId("fixture-panel")).not.toBeInTheDocument();
    await expect.element(screen.getByTestId("design-pick")).toBeVisible();
    modes.exit();
    await expect.element(screen.getByTestId("design-pick")).not.toBeInTheDocument();
  });

  it("is view only, and writes nothing, while someone else holds the lock", async () => {
    defineDesignSection({ id: "fixture", order: 10, component: FixturePanel });
    const locked = () =>
      jsonResponse(
        {
          error: {
            code: "locked",
            message: "Locked",
            details: { holder: "Maya Lin", since: SINCE },
          },
        },
        { status: 423 },
      );
    const { screen, locks, modes, source, edit } = await setup({
      [`POST ${PATH}`]: locked,
      [`GET ${PATH}`]: jsonResponse({
        holder: {
          actorId: "22222222-2222-4222-8222-222222222222",
          actorKind: "user",
          actorName: "Maya Lin",
          since: SINCE,
        },
      }),
    });
    cleanup = () => locks.stop();
    await edit();
    await expect.element(screen.getByTestId("design-pick")).toBeVisible();
    source().getText("html").insert(0, HTML);
    modes.selectElement(FRAME, TITLE);
    await expect.element(screen.getByText("View only")).toBeVisible();
    await expect.element(screen.getByText(/Maya Lin holds the lock on this page/)).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Make bigger" })).toBeDisabled();
    expect(source().getText("managedCss").toJSON()).toBe("");
  });

  it("explains that an element created by page script cannot be edited", async () => {
    defineDesignSection({ id: "fixture", order: 10, component: FixturePanel });
    const { screen, locks, modes } = await setup({ [`POST ${PATH}`]: jsonResponse(GRANT) });
    cleanup = () => locks.stop();
    modes.enter(FRAME, "edit");
    modes.selectElement(FRAME, { ...TITLE, vid: null, tag: "div" });
    await expect.element(screen.getByText(/created by page script/i)).toBeVisible();
    await expect.element(screen.getByTestId("fixture-panel")).not.toBeInTheDocument();
  });
});
