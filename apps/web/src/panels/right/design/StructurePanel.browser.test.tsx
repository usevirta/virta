import { afterEach, describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";
import { pageOrphansOf, resetLostVids } from "../../../doc/orphans";
import { sourceUndo } from "../../../editor/code/source-undo";
import { jsonResponse, type FakeResponse } from "../../../test/fake-fetch";
import { FRAME, GRANT, LOCK_PATH, renderDesignTab, SINCE } from "./design-test-utils";

const HTML =
  '<main data-vid="mc8r3t2n"><div class="cards" data-vid="cd4r8s2x">' +
  '<p data-vid="pa1b2c3d">One</p><p data-vid="pb2c3d4e">Two <b data-vid="bb1b2c3d">!</b></p>' +
  "</div></main>";
const LIST =
  '<ul data-vid="ul1u2u3u"><li data-vid="li1l2l3l">One</li><li data-vid="li2l3l4l">Two</li></ul>';
const RECT = { x: 0, y: 0, width: 390, height: 40 };

let cleanup: (() => void) | null = null;
afterEach(() => {
  cleanup?.();
  cleanup = null;
  resetLostVids();
});

async function setup(
  vid = "pa1b2c3d",
  routes: Record<string, FakeResponse> = { [`POST ${LOCK_PATH}`]: jsonResponse(GRANT) },
  content = HTML,
  tag = "p",
) {
  const tab = await renderDesignTab(routes);
  cleanup = () => tab.locks.stop();
  await tab.edit();
  tab.source().getText("html").insert(0, content);
  tab.modes.selectElement(FRAME, { vid, tag, rect: RECT });
  await expect.element(tab.screen.getByTestId("design-structure")).toBeVisible();
  const html = () => tab.source().getText("html").toJSON();
  const selected = () => tab.modes.getSnapshot().element?.vid ?? null;
  const order = () =>
    [...html().matchAll(/<(\w+) (?:class="\w+" )?data-vid="(\w+)"/g)].map((m) => m[2]);
  return { ...tab, html, selected, order };
}

describe("StructurePanel", () => {
  it("moves the element down and up among its siblings", async () => {
    const { screen, order } = await setup();
    await expect.element(screen.getByRole("button", { name: "Move up" })).toBeDisabled();
    await screen.getByRole("button", { name: "Move down" }).click();
    expect(order()).toEqual(["mc8r3t2n", "cd4r8s2x", "pb2c3d4e", "bb1b2c3d", "pa1b2c3d"]);
    await expect.element(screen.getByRole("button", { name: "Move down" })).toBeDisabled();
    await screen.getByRole("button", { name: "Move up" }).click();
    expect(order()).toEqual(["mc8r3t2n", "cd4r8s2x", "pa1b2c3d", "pb2c3d4e", "bb1b2c3d"]);
  });

  it("duplicates and wraps, selecting what the action made", async () => {
    const { screen, html, selected } = await setup();
    await screen.getByRole("button", { name: "Duplicate" }).click();
    const copy = selected();
    expect(copy).not.toBe("pa1b2c3d");
    expect(html()).toContain(`<p data-vid="pa1b2c3d">One</p><p data-vid="${copy}">One</p>`);

    await screen.getByRole("button", { name: "Wrap in container" }).click();
    const wrapper = selected();
    expect(html()).toContain(`<div data-vid="${wrapper}"><p data-vid="${copy}">One</p></div>`);
  });

  it("selects the parent", async () => {
    const { screen, selected } = await setup("bb1b2c3d");
    await screen.getByRole("button", { name: "Select parent" }).click();
    expect(selected()).toBe("pb2c3d4e");
  });

  it("deletes the element, clears the selection and reports the vids it removed", async () => {
    const { screen, html, selected } = await setup("pb2c3d4e");
    await screen.getByRole("button", { name: "Delete" }).click();
    expect(html()).not.toContain("pb2c3d4e");
    expect(selected()).toBeNull();
    expect([...pageOrphansOf("page00000001").lost].sort()).toEqual(["bb1b2c3d", "pb2c3d4e"]);
  });

  it("inserts a common element after the selection", async () => {
    const { screen, html, selected } = await setup();
    await screen.getByRole("button", { name: "Insert" }).click();
    await screen.getByRole("menuitem", { name: "Heading" }).click();
    await userEvent.keyboard("{ArrowRight}");
    await screen.getByRole("menuitem", { name: "Heading 2" }).click();
    const heading = selected();
    expect(html()).toContain(
      `<p data-vid="pa1b2c3d">One</p><h2 data-vid="${heading}">New heading</h2>`,
    );
    await expect.element(screen.getByTestId("design-structure")).toBeVisible();

    await screen.getByRole("button", { name: "Insert" }).click();
    await screen.getByRole("menuitem", { name: "Button" }).click();
    expect(html()).toContain(
      `New heading</h2><button data-vid="${selected()}" type="button">Button</button>`,
    );
  });

  it("disables the actions that write without the lock", async () => {
    const { screen, html } = await setup("pa1b2c3d", {
      [`POST ${LOCK_PATH}`]: () =>
        jsonResponse(
          {
            error: {
              code: "locked",
              message: "Locked",
              details: { holder: "Maya Lin", since: SINCE },
            },
          },
          { status: 423 },
        ),
      [`GET ${LOCK_PATH}`]: jsonResponse({
        holder: {
          actorId: "22222222-2222-4222-8222-222222222222",
          actorKind: "user",
          actorName: "Maya Lin",
          since: SINCE,
        },
      }),
    });
    for (const name of ["Move down", "Duplicate", "Wrap in container", "Delete", "Insert"]) {
      await expect.element(screen.getByRole("button", { name })).toBeDisabled();
    }
    await expect.element(screen.getByRole("button", { name: "Select parent" })).toBeEnabled();
    expect(html()).toBe(HTML);
  });

  it("offers only list items next to a list item, and does not wrap it", async () => {
    const { screen, html, selected } = await setup("li1l2l3l", undefined, LIST, "li");
    await expect.element(screen.getByRole("button", { name: "Wrap in container" })).toBeDisabled();
    await screen.getByRole("button", { name: "Insert" }).click();
    await expect.element(screen.getByRole("menuitem", { name: "List item" })).toBeVisible();
    for (const name of ["Paragraph", "List", "Container", "Heading"]) {
      await expect
        .element(screen.getByRole("menuitem", { name, exact: true }))
        .not.toBeInTheDocument();
    }
    await screen.getByRole("menuitem", { name: "List item" }).click();
    expect(html()).toContain(`>One</li><li data-vid="${selected()}">List item</li><li`);
  });

  it("undoes a move and a delete one step each", async () => {
    const { screen, html, source } = await setup();
    const history = sourceUndo(source().getText("html"));
    await screen.getByRole("button", { name: "Move down" }).click();
    const moved = html();
    await screen.getByRole("button", { name: "Delete" }).click();
    expect(html()).not.toContain("pa1b2c3d");
    history.undo();
    expect(html()).toBe(moved);
    history.undo();
    expect(html()).toBe(HTML);
  });

  it("leaves nothing selected once the copy it selected is undone", async () => {
    const { screen, html, selected, source } = await setup();
    await screen.getByRole("button", { name: "Duplicate" }).click();
    const copy = selected();
    expect(copy).not.toBe("pa1b2c3d");
    await expect.element(screen.getByText(copy!, { exact: true })).toBeVisible();
    sourceUndo(source().getText("html")).undo();
    expect(html()).toBe(HTML);
    await expect.poll(selected).toBeNull();
    await expect.element(screen.getByTestId("design-structure")).not.toBeInTheDocument();
  });
});
