import { addPage, DocId, NodeId, PageId, type ProjectDocAccessor } from "@virta/schema";
import { addPageMetaTag, removePageMetaTag, type PageOpsContext } from "@virta/schema/ops";
import { BOARD, frame, projectWith } from "@virta/schema/ops/test-utils";
import { describe, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { ThemeProvider } from "../../ui";
import { PageProperties } from "./PageProperties";

const PAGE = PageId.parse("page00000001");
const A = NodeId.parse("frame0000001");

function setupProject(): ProjectDocAccessor {
  const project = projectWith([frame(A, { pageId: PAGE, name: "Cart" })]);
  addPage(
    project,
    {
      id: PAGE,
      name: "Cart",
      sourceDocId: DocId.parse(crypto.randomUUID()),
      meta: { title: "Cart · Acme", tags: [{ name: "description", content: "Your cart" }] },
      attachments: [],
      datasets: {},
      kind: "screen",
      deterministic: true,
    },
    "system",
  );
  return project;
}

async function setup(readOnly = false) {
  const project = setupProject();
  const pageOps: PageOpsContext = {
    projectId: "p",
    role: readOnly ? "viewer" : "editor",
    project,
    api: {
      create: () => Promise.reject(new Error()),
      duplicate: () => Promise.reject(new Error()),
    },
  };
  await render(
    <ThemeProvider>
      <PageProperties
        project={project}
        boardId={BOARD}
        frameId={A}
        pageOps={pageOps}
        readOnly={readOnly}
      />
    </ThemeProvider>,
  );
  const stored = () => project.pages.get(PAGE);
  /** Tags as name and content pairs, in order. */
  const tags = () => stored()?.meta.tags.map(({ name, content }) => ({ name, content }));
  return { project, stored, tags, pageOps };
}

const field = (name: string) => page.getByRole("textbox", { name, exact: true });

describe("PageProperties", () => {
  it("renames the page on Enter", async () => {
    const { stored } = await setup();
    await userEvent.fill(field("Name"), "Basket");
    await userEvent.keyboard("{Enter}");
    expect(stored()?.name).toBe("Basket");
  });

  it("changes the page type", async () => {
    const { stored } = await setup();
    await userEvent.selectOptions(page.getByRole("combobox", { name: "Type" }), "email");
    expect(stored()?.kind).toBe("email");
  });

  it("writes and clears the document title on blur", async () => {
    const { stored } = await setup();
    await expect.element(field("Title")).toHaveValue("Cart · Acme");
    await userEvent.fill(field("Title"), "Checkout");
    await userEvent.click(field("Name"));
    expect(stored()?.meta.title).toBe("Checkout");
    await userEvent.fill(field("Title"), "");
    await userEvent.keyboard("{Enter}");
    expect(stored()?.meta.title).toBeUndefined();
  });

  it("adds, edits and removes meta tags", async () => {
    const { stored, tags } = await setup();
    await userEvent.click(page.getByRole("button", { name: "Add meta tag" }));
    expect(stored()?.meta.tags).toHaveLength(2);
    await userEvent.fill(field("Meta tag 2 name"), "robots");
    await userEvent.keyboard("{Enter}");
    await userEvent.fill(field("Meta tag 2 content"), "noindex");
    await userEvent.keyboard("{Enter}");
    expect(tags()).toEqual([
      { name: "description", content: "Your cart" },
      { name: "robots", content: "noindex" },
    ]);
    await userEvent.click(page.getByRole("button", { name: "Remove meta tag 1" }));
    expect(tags()).toEqual([{ name: "robots", content: "noindex" }]);
    expect(stored()?.meta.title).toBe("Cart · Acme");
  });

  it("edits the tag being typed in even when others are added or removed meanwhile", async () => {
    const { project, tags, pageOps } = await setup();
    const remote = { ...pageOps, role: "editor" as const, project };
    const first = project.pages.get(PAGE)?.meta.tags[0]?.id;
    addPageMetaTag(remote, PAGE, { name: "robots", content: "noindex" });
    await userEvent.fill(field("Meta tag 2 content"), "noindex, nofollow");
    // While the user types, a peer adds a tag at the end and removes the first one.
    addPageMetaTag(remote, PAGE, { name: "author", content: "Acme" });
    removePageMetaTag(remote, PAGE, first!);
    await userEvent.keyboard("{Enter}");
    expect(tags()).toEqual([
      { name: "robots", content: "noindex, nofollow" },
      { name: "author", content: "Acme" },
    ]);
  });

  it("turns deterministic replay off", async () => {
    const { stored } = await setup();
    await page.getByRole("switch", { name: "Deterministic" }).click({ force: true });
    expect(stored()?.deterministic).toBe(false);
  });

  it("explains the permission and writes it only while enabled", async () => {
    const { stored } = await setup();
    const toggle = page.getByRole("switch", { name: "Allow embedded frames" });
    await expect.element(toggle).not.toBeChecked();
    await expect.element(toggle).toHaveAccessibleDescription(/Page content can reach those sites/);
    await toggle.click({ force: true });
    expect(stored()?.allowFrames).toBe(true);
    await expect.element(toggle).toBeChecked();
    await toggle.click({ force: true });
    expect(stored()).not.toHaveProperty("allowFrames");
  });

  it("follows a change made elsewhere and puts the stored value back on Escape", async () => {
    const { project, stored } = await setup();
    project.pages.at(PAGE)?.set("name", "Bag", "system");
    await expect.element(field("Name")).toHaveValue("Bag");
    await userEvent.fill(field("Name"), "Draft");
    await userEvent.keyboard("{Escape}");
    await expect.element(field("Name")).toHaveValue("Bag");
    expect(stored()?.name).toBe("Bag");
  });

  it("is read only for viewers", async () => {
    await setup(true);
    await expect.element(field("Name")).toBeDisabled();
    await expect.element(page.getByRole("combobox", { name: "Type" })).toBeDisabled();
    await expect
      .element(page.getByRole("switch", { name: "Allow embedded frames" }))
      .toBeDisabled();
    expect(page.getByRole("button", { name: "Add meta tag" }).query()).toBeNull();
  });
});
