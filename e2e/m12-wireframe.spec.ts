import { expect, type Locator, type Page } from "@playwright/test";
import { test } from "./helpers/editor";
import { callTool, callToolError, connectAgent, type ToolResult } from "./helpers/mcp";
import { readConnectors, readPages } from "./helpers/project-doc";

test.use({ locale: "en-US", viewport: { width: 1920, height: 1080 }, actionTimeout: 15_000 });

type BoardNode = {
  id: string;
  type: string;
  role?: string;
  parentId?: string;
  x: number;
  y: number;
  w: number;
  h: number;
  text?: string;
  semantic?: string;
  screen?: { key: string; breakpointId: string };
  proposalId?: string;
  dashed?: boolean;
  start?: { nodeId?: string };
  end?: { nodeId?: string };
  pageId?: string;
};
type Proposal = {
  id: string;
  label: string;
  status: "active" | "adopted" | "archived";
  pages: { screenKey: string; pageId: string }[];
};
type Generated = {
  proposalId: string;
  label: string;
  pages: { screenKey: string; pageId: string; frameIds: string[] }[];
  flowIds: string[];
  unlinkedConnectorIds: string[];
};
type Sketch = {
  id: string;
  kind: string;
  semantic?: string;
  layout?: { kind: string; gap?: number };
  repeat?: number;
  text?: string;
  placeholders?: string[];
  notes?: string[];
  component?: { tag: string; attrs: Record<string, string>; missing?: true };
  children?: Sketch[];
};
type ReadModel = {
  section: { id: string; name: string };
  brief: string;
  dataset?: Record<string, unknown>;
  breakpoints: { id: string; name: string; width: number }[];
  screens: { key: string; sketches: { breakpointId: string; root: Sketch }[] }[];
  links: {
    connectorId: string;
    from: { screenKey: string; blockId: string };
    toScreenKey: string;
    trigger: string;
  }[];
  notes: string[];
  components: { tag: string }[];
  proposals: Proposal[];
};

/** Clicks near a node's top-left corner; the selection overlay covers the node itself. */
async function clickNode(page: Page, id: string) {
  const box = await page.locator(`[data-node-id="${id}"]`).boundingBox();
  if (!box) throw new Error(`Node ${id} is not on screen`);
  await page.mouse.click(box.x + 8, box.y + 8);
}

/** Replaces the content of a Monaco editor. Pasted, not typed: typing auto-closes brackets. */
async function setEditorText(editor: Locator, text: string) {
  await expect(editor.locator(".view-lines")).toBeVisible({ timeout: 30_000 });
  await expect(editor.getByRole("textbox")).not.toHaveAttribute("aria-readonly", "true");
  await editor.click();
  await editor.page().keyboard.press("ControlOrMeta+a");
  await editor.page().evaluate(`(() => {
    const target = document.activeElement;
    if (!target) throw new Error("The code editor has no focus");
    const data = new DataTransfer();
    data.setData("text/plain", ${JSON.stringify(text)});
    target.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
    );
  })()`);
}

const flatten = (node: Sketch): Sketch[] => [node, ...(node.children ?? []).flatMap(flatten)];

/** The HTML an agent would write for one screen: the data-wf marker sits on the link source. */
function screenHtml(model: ReadModel, key: string, tag: string) {
  const link = model.links.find((item) => item.from.screenKey === key);
  const button = link ? `<button data-wf="${link.from.blockId}">${key} link</button>` : "";
  const cards = Array.from({ length: 6 }, () => `<article class="card">{{title}}</article>`).join(
    "",
  );
  return `<main><h1>${key}</h1><section class="row">${cards}</section><${tag}>${key}</${tag}>${button}</main>`;
}
const SCREEN_CSS = `.row{display:flex;gap:16px}.card{padding:8px;border:1px solid var(--color-brand)}`;

test("agentic wireframe: template, MCP read and generate, detach, paste, compare and adopt", async ({
  page,
  context,
  newProject,
}) => {
  test.setTimeout(600_000);
  await newProject("Wireframe");
  const projectId = /\/p\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  const { client } = await connectAgent(page.request, ["read", "write", "lock", "wireframe"]);
  const shell = page.getByRole("region", { name: "Project editor" });
  const saved = shell.getByRole("status").filter({ hasText: "Saved" });

  const board = async (types?: string[]) => {
    const { boards } = await callTool<{ boards: { id: string }[] }>(client, "project.get", {
      projectId,
    });
    return {
      boardId: boards[0]!.id,
      nodes: async () =>
        (
          await callTool<{ nodes: BoardNode[] }>(client, "board.get", {
            projectId,
            boardId: boards[0]!.id,
            limit: 500,
            ...(types ? { types } : {}),
          })
        ).nodes,
    };
  };
  const read = async (sectionId: string) =>
    callTool<ReadModel>(client, "wireframe.read", { projectId, sectionId });
  const generate = (args: Record<string, unknown>) =>
    callTool<Generated>(client, "wireframe.generate", { projectId, ...args });
  const origins = (pageIds?: string[]) => async () =>
    Object.fromEntries(
      (await readPages(projectId))
        .filter((entry) => !pageIds || pageIds.includes(entry.id))
        .map((entry) => [entry.id, entry.origin]),
    );

  // The template screens are drawn at the project's default breakpoint: make it mobile so that
  // the desktop breakpoint can be added to a screen afterwards.
  await callTool(client, "breakpoint.update", { projectId, op: "setDefault", id: "mobile" });
  const { boardId, nodes } = await board();

  await test.step("Insert the list and detail starter template", async () => {
    await page.getByRole("button", { name: "Wireframe" }).first().click();
    await page.getByRole("button", { name: "New wireframe from template" }).click();
    await page.getByRole("button", { name: /List and detail/ }).click();
    await expect.poll(async () => (await nodes()).filter((n) => n.screen).length).toBe(2);
    const all = await nodes();
    expect(all.find((n) => n.type === "section")).toMatchObject({ role: "wireframe" });
    expect(
      all
        .filter((n) => n.screen)
        .map((n) => `${n.screen!.key}:${n.screen!.breakpointId}`)
        .sort(),
    ).toEqual(["Catalog:mobile", "Product:mobile"]);
  });
  const initial = await nodes();
  const sectionId = initial.find((n) => n.type === "section")!.id;
  const catalog = initial.find((n) => n.screen?.key === "Catalog")!;

  await test.step("Add the desktop breakpoint to the list screen", async () => {
    await clickNode(page, catalog.id);
    const panel = page.getByRole("complementary").last();
    await panel.getByLabel("Copy to").selectOption({ label: "Desktop · 1440" });
    await panel.getByRole("button", { name: "Add breakpoint" }).click();
    await expect
      .poll(async () =>
        (await nodes())
          .filter((n) => n.screen)
          .map((n) => `${n.screen!.key}:${n.screen!.breakpointId}`)
          .sort(),
      )
      .toEqual(["Catalog:desktop", "Catalog:mobile", "Product:mobile"]);
  });

  let cardId = "";
  await test.step("Describe the list screen: row, repeated cards, placeholder, component and notes", async () => {
    const { componentId } = await callTool<{ componentId: string }>(client, "component.create", {
      projectId,
      tag: "app-badge",
      name: "App badge",
      sources: { template: `<span class="badge"><slot></slot></span>`, css: ".badge{padding:2px}" },
    });
    const base = { rotation: 0, locked: false, fill: "#ffffff", stroke: "#222222", strokeWidth: 1 };
    const create = async (node: Record<string, unknown>) =>
      (await callTool<{ nodeId: string }>(client, "node.create", { projectId, boardId, node }))
        .nodeId;
    const row = await create({
      ...base,
      type: "shape",
      shape: "rect",
      name: "Cards",
      parentId: catalog.id,
      x: catalog.x + 24,
      y: catalog.y + 640,
      w: 342,
      h: 120,
      text: "",
      layout: { kind: "row", gap: 16, padding: 8 },
    });
    cardId = await create({
      ...base,
      type: "shape",
      shape: "rect",
      parentId: row,
      x: catalog.x + 32,
      y: catalog.y + 648,
      w: 100,
      h: 100,
      text: "{{title}}",
      semantic: "card",
      repeat: 6,
    });
    await create({
      ...base,
      type: "shape",
      shape: "rect",
      parentId: row,
      x: catalog.x + 160,
      y: catalog.y + 648,
      w: 100,
      h: 40,
      text: "Badge",
      component: { libraryId: projectId, componentId, attrs: { variant: "primary" } },
    });
    // A post-it attached to the card, and a loose one that stays a section note.
    await create({
      type: "sticky",
      rotation: 0,
      locked: false,
      parentId: sectionId,
      x: catalog.x + 400,
      y: catalog.y + 648,
      w: 160,
      h: 100,
      text: "Opens a quick view",
      color: "#FFF4B8",
      annotates: cardId,
    });
    await create({
      type: "sticky",
      rotation: 0,
      locked: false,
      parentId: sectionId,
      x: catalog.x,
      y: catalog.y - 60,
      w: 160,
      h: 60,
      text: "Keep the list calm",
      color: "#FFF4B8",
    });
  });

  /** Selects the section through its title; a selected section already has the overlay on top. */
  const selectSection = async () => {
    const brief = page.getByRole("button", { name: "Wireframe brief" });
    if (await brief.isVisible()) return;
    // A selection overlay may cover the title: clear it first.
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Zoom to fit" }).click();
    // Zoom to fit animates: click only once the section stopped moving.
    let box = (await page.locator(`[data-node-id="${sectionId}"]`).boundingBox())!;
    await expect
      .poll(async () => {
        const next = await page.locator(`[data-node-id="${sectionId}"]`).boundingBox();
        const settled = !!next && JSON.stringify(next) === JSON.stringify(box);
        if (next) box = next;
        return settled;
      })
      .toBe(true);
    // Several points inside the section: the top left may sit below the floating toolbar.
    for (const [dx, dy] of [
      [8, 8],
      [4, box.height / 2],
      [box.width / 2, 4],
      [8, box.height - 8],
      [box.width - 8, box.height - 8],
      [box.width - 8, 8],
    ] as const) {
      await page.mouse.click(box.x + dx, box.y + dy);
      // The inspector renders after the click: wait briefly before trying the next point.
      if (
        await brief.waitFor({ timeout: 1500 }).then(
          () => true,
          () => false,
        )
      )
        return;
    }
    await expect(brief).toBeVisible();
  };
  await test.step("Write the brief and the sample dataset in the section panel", async () => {
    await selectSection();
    const panel = page.getByRole("complementary").last();
    await panel.getByRole("textbox", { name: "Brief" }).fill("A calm catalog with a product page.");
    await panel.getByRole("button", { name: "Wireframe brief" }).click();
    // The drawer carries the rest of the brief: dataset, proposals, Paste HTML and Compare.
    await page
      .getByRole("textbox", { name: "Sample dataset (JSON)" })
      .fill(JSON.stringify({ title: "Sample product" }));
    await expect(saved).toBeVisible();
  });

  let model!: ReadModel;
  await test.step("wireframe.read returns the tree, links, notes, components and a PNG", async () => {
    let raw!: ToolResult;
    await expect
      .poll(
        async () => {
          raw = await client.callTool({
            name: "wireframe.read",
            arguments: { projectId, sectionId },
          });
          return raw.isError ?? false;
        },
        { message: "the PNG render sees the persisted board", timeout: 45_000 },
      )
      .toBe(false);
    model = raw.structuredContent as ReadModel;
    const image = raw.content.find((block) => block.type === "image");
    expect(image?.mimeType).toBe("image/png");
    expect([...Buffer.from(image?.data ?? "", "base64").subarray(0, 4)]).toEqual([137, 80, 78, 71]);

    expect(model.section.id).toBe(sectionId);
    expect(model.brief).toBe("A calm catalog with a product page.");
    expect(model.dataset).toEqual({ title: "Sample product" });
    expect(model.screens.map((s) => s.key).sort()).toEqual(["Catalog", "Product"]);
    const catalogScreen = model.screens.find((s) => s.key === "Catalog")!;
    expect(catalogScreen.sketches.map((s) => s.breakpointId).sort()).toEqual(["desktop", "mobile"]);
    const mobile = flatten(catalogScreen.sketches.find((s) => s.breakpointId === "mobile")!.root);
    expect(mobile.find((n) => n.layout?.kind === "row")?.layout).toMatchObject({ gap: 16 });
    const card = mobile.find((n) => n.semantic === "card");
    expect(card).toMatchObject({
      repeat: 6,
      placeholders: ["title"],
      notes: ["Opens a quick view"],
    });
    expect(mobile.find((n) => n.component)?.component).toMatchObject({
      tag: "app-badge",
      attrs: { variant: "primary" },
    });
    expect(model.components.map((c) => c.tag)).toContain("app-badge");
    expect(
      model.links.map((l) => `${l.from.screenKey}>${l.toScreenKey}:${l.trigger}`).sort(),
    ).toEqual(["Catalog>Product:click", "Product>Catalog:click"]);
    expect(model.notes).toEqual(["Keep the list calm"]);
    expect(model.proposals).toEqual([]);
  });
  const tag = "app-badge";

  let a!: Generated;
  let b!: Generated;
  await test.step("wireframe.generate side by side creates proposals A and B", async () => {
    const pages = (offset: string) =>
      model.screens.map(({ key }) => ({
        screenKey: key,
        html: screenHtml(model, key, tag).replace("<h1>", `<h1 data-note="${offset}">`),
        css: SCREEN_CSS,
      }));
    a = await generate({ sectionId, mode: "side-by-side", pages: pages("a") });
    b = await generate({ sectionId, mode: "side-by-side", pages: pages("b") });
    for (const [proposal, label] of [
      [a, "A"],
      [b, "B"],
    ] as const) {
      expect(proposal.label).toBe(label);
      expect(proposal.unlinkedConnectorIds).toEqual([]);
      expect(proposal.pages.map((p) => p.screenKey).sort()).toEqual(["Catalog", "Product"]);
      // One frame per drawn breakpoint: Catalog is drawn twice, Product once.
      expect(proposal.pages.find((p) => p.screenKey === "Catalog")!.frameIds).toHaveLength(2);
      expect(proposal.pages.find((p) => p.screenKey === "Product")!.frameIds).toHaveLength(1);
      expect(proposal.flowIds).toHaveLength(2);
    }
    expect(b.proposalId).not.toBe(a.proposalId);

    const after = await read(sectionId);
    expect(after.proposals.map((p) => `${p.label}:${p.status}`)).toEqual(["A:active", "B:active"]);
    for (const proposal of [a, b]) {
      const frames = proposal.pages.flatMap((p) => p.frameIds);
      await expect
        .poll(async () => (await nodes()).filter((n) => frames.includes(n.id)).length)
        .toBe(3);
      // A dashed connector ties the section to the first frame of the proposal.
      await expect
        .poll(async () =>
          (await readConnectors(projectId)).filter((n) => n.proposalId === proposal.proposalId),
        )
        .toEqual([
          expect.objectContaining({
            dashed: true,
            from: sectionId,
            to: proposal.pages[0]!.frameIds[0],
          }),
        ]);
      const { flows } = await callTool<{ flows: { id: string }[] }>(client, "flow.list", {
        projectId,
        boardId,
      });
      expect(flows.map((f) => f.id)).toEqual(expect.arrayContaining(proposal.flowIds));
    }
    const generated = [a, b].flatMap((proposal) =>
      proposal.pages.map((p) => [p.pageId, proposal.proposalId, p.screenKey] as const),
    );
    await expect
      .poll(origins(generated.map(([id]) => id)), { message: "origins record the generation" })
      .toMatchObject(
        Object.fromEntries(
          generated.map(([id, proposalId, screenKey]) => [
            id,
            { wireframeSectionId: sectionId, proposalId, screenKey, detached: false },
          ]),
        ),
      );
  });

  const drawer = () => page.getByRole("textbox", { name: "Sample dataset (JSON)" });
  const statuses = async () =>
    (await read(sectionId)).proposals.map((p) => `${p.label}:${p.status}`);
  const pageOf = (proposal: Generated, key: string) =>
    proposal.pages.find((p) => p.screenKey === key)!;
  /** Opens the brief drawer of the section. */
  const openDrawer = async () => {
    if (await drawer().isVisible()) return;
    await selectSection();
    await page.getByRole("button", { name: "Wireframe brief" }).click();
    await expect(drawer()).toBeVisible();
  };
  const revealFrame = async (proposal: Generated, key: string) => {
    // The proposals list in the brief drawer scrolls the board to a frame and selects it.
    await openDrawer();
    const row = page
      .locator(".wf-proposal")
      .filter({ has: page.locator(".wf-letter", { hasText: new RegExp(`^${proposal.label}$`) }) })
      .first();
    await row
      .getByRole("button", { name: new RegExp(`^${key} 390`) })
      .first()
      .click();
  };

  await test.step("The generated flow runs in the prototype viewer", async () => {
    await revealFrame(a, "Catalog");
    const [viewer] = await Promise.all([
      context.waitForEvent("page"),
      shell.getByRole("button", { name: "Present", exact: true }).first().click(),
    ]);
    await expect(viewer).toHaveURL(/\/proto\//);
    const current = viewer.frameLocator("[data-current] iframe");
    await expect(current.getByRole("heading", { name: "Catalog", exact: true })).toBeVisible({
      timeout: 30_000,
    });
    await current.getByRole("button", { name: "Catalog link" }).click();
    await expect(current.getByRole("heading", { name: "Product", exact: true })).toBeVisible({
      timeout: 20_000,
    });
    await current.getByRole("button", { name: "Product link" }).click();
    await expect(current.getByRole("heading", { name: "Catalog", exact: true })).toBeVisible();
    await viewer.close();
    await page.bringToFront();
  });

  await test.step("Replacing proposal A keeps its pages, frames and linked origin", async () => {
    const before = await readPages(projectId);
    const stamp = (id: string) => before.find((entry) => entry.id === id)!.origin!.generatedAt;
    const replaced = await generate({
      sectionId,
      mode: "replace",
      proposalId: a.proposalId,
      pages: model.screens.map(({ key }) => ({
        screenKey: key,
        html: screenHtml(model, key, tag).replace("<h1>", '<h1 data-note="a2">'),
        css: SCREEN_CSS,
      })),
    });
    expect(replaced.proposalId).toBe(a.proposalId);
    expect(replaced.label).toBe("A");
    expect(replaced.pages).toEqual(a.pages);
    expect(replaced.unlinkedConnectorIds).toEqual([]);
    expect(replaced.flowIds).toHaveLength(2);
    a = replaced;
    expect(await statuses()).toEqual(["A:active", "B:active"]);
    await expect
      .poll(async () => {
        const now = (await readPages(projectId)).find(
          (entry) => entry.id === pageOf(a, "Product").pageId,
        );
        return (
          now?.origin?.generatedAt !== stamp(pageOf(a, "Product").pageId) &&
          now?.origin?.detached === false
        );
      })
      .toBe(true);
  });

  await test.step("Editing a generated page by hand detaches only that page", async () => {
    await revealFrame(a, "Product");
    await page.getByRole("tab", { name: "Code", exact: true }).click();
    await page.getByRole("tab", { name: "HTML", exact: true }).click();
    await setEditorText(
      page.getByTestId("code-editor"),
      screenHtml(model, "Product", tag).replace("<h1>", '<h1 data-note="hand">'),
    );
    await page.getByRole("tab", { name: "Design", exact: true }).click();
    await expect(saved).toBeVisible();
    const detail = pageOf(a, "Product").pageId;
    await expect
      .poll(
        async () =>
          (await readPages(projectId)).find((entry) => entry.id === detail)?.origin?.detached,
      )
      .toBe(true);
    const flags = Object.fromEntries(
      (await readPages(projectId)).map((entry) => [entry.id, entry.origin?.detached]),
    );
    expect(flags[pageOf(a, "Catalog").pageId]).toBe(false);
    expect(flags[pageOf(b, "Product").pageId]).toBe(false);
    expect(flags[pageOf(b, "Catalog").pageId]).toBe(false);
    // Detaching does not change the proposal itself.
    expect(await statuses()).toEqual(["A:active", "B:active"]);
  });

  await test.step("Replacing A needs force once a page is detached", async () => {
    const args = {
      projectId,
      sectionId,
      mode: "replace",
      proposalId: a.proposalId,
      pages: model.screens.map(({ key }) => ({
        screenKey: key,
        html: screenHtml(model, key, tag),
        css: SCREEN_CSS,
      })),
    };
    // Close the editor tab so that the page is not locked by this client.
    await page.getByRole("tab", { name: "Design", exact: true }).click();
    const error = await callToolError(client, "wireframe.generate", args);
    expect(error.code).toBe("conflict");
    expect(error.message).toContain("side-by-side");
    const detail = pageOf(a, "Product").pageId;
    expect(
      (await readPages(projectId)).find((entry) => entry.id === detail)?.origin?.detached,
    ).toBe(true);
    expect(await statuses()).toEqual(["A:active", "B:active"]);

    // The page was just edited in the UI: its edit lock is released once the editor lets go.
    await page.keyboard.press("Escape");
    let forced!: Generated;
    await expect
      .poll(
        async () => {
          const result = (await client.callTool({
            name: "wireframe.generate",
            arguments: { ...args, force: true },
          })) as ToolResult;
          if (!result.isError) forced = result.structuredContent as Generated;
          return result.isError ? (result.structuredContent as { code: string }).code : "ok";
        },
        { message: "the forced replace waits for the edit lock", timeout: 30_000 },
      )
      .toBe("ok");
    expect(forced.proposalId).toBe(a.proposalId);
    expect(forced.pages).toEqual(a.pages);
    await expect
      .poll(
        async () =>
          (await readPages(projectId)).find((entry) => entry.id === detail)?.origin?.detached,
      )
      .toBe(false);
  });

  let c!: Proposal;
  await test.step("Paste HTML side by side adds proposal C from the UI", async () => {
    await openDrawer();
    await page.getByRole("button", { name: "Paste HTML…" }).click();
    const form = page.getByRole("group", { name: "Paste HTML…" });
    for (const key of ["Catalog", "Product"]) {
      await form.getByRole("tab", { name: key, exact: true }).click();
      const link = model.links.find((item) => item.from.screenKey === key)!;
      await setEditorText(
        form.getByTestId("code-editor").first(),
        `<main><h1>${key}</h1><button data-wf="${link.from.blockId}">${key} link</button></main>`,
      );
    }
    await form.getByRole("button", { name: "Add proposal" }).click();
    await expect(form).toBeHidden();
    await expect.poll(statuses).toEqual(["A:active", "B:active", "C:active"]);
    c = (await read(sectionId)).proposals.find((p) => p.label === "C")!;
    expect(c.pages.map((p) => p.screenKey).sort()).toEqual(["Catalog", "Product"]);
    await expect
      .poll(async () =>
        (await readPages(projectId))
          .filter((entry) => c.pages.some((p) => p.pageId === entry.id))
          .map((entry) => ({ ...entry.origin, generatedAt: undefined })),
      )
      .toEqual(
        expect.arrayContaining(
          c.pages.map(
            (p) =>
              expect.objectContaining({
                wireframeSectionId: sectionId,
                proposalId: c.id,
                screenKey: p.screenKey,
                detached: false,
              }) as unknown,
          ),
        ),
      );
    // Three proposals, each with one flow pair on the board.
    const { flows } = await callTool<{ flows: { id: string }[] }>(client, "flow.list", {
      projectId,
      boardId,
    });
    expect(flows.length).toBeGreaterThanOrEqual(6);
  });

  await test.step("Compare, adopt B and archive the others", async () => {
    await page.getByRole("button", { name: "Compare", exact: true }).click();
    await page.getByRole("button", { name: "Adopt proposal B" }).click();
    const confirm = page.getByRole("dialog", { name: "Adopt proposal B?" });
    await expect(confirm.getByRole("radio", { name: "Archive" })).toBeChecked();
    await confirm.getByRole("button", { name: "Adopt and archive others" }).click();
    await expect(confirm).toBeHidden();
    await expect.poll(statuses).toEqual(["A:archived", "B:adopted", "C:archived"]);

    // Archived proposals leave the board but their pages stay in the project.
    const kept = new Set((await readPages(projectId)).map((entry) => entry.id));
    for (const entry of [...a.pages, ...c.pages]) expect(kept.has(entry.pageId)).toBe(true);
    await expect
      .poll(async () => {
        const frames = (await nodes()).filter((n) => n.type === "frame").map((n) => n.pageId);
        return [
          ...a.pages.map((p) => frames.includes(p.pageId)),
          ...c.pages.map((p) => frames.includes(p.pageId)),
          ...b.pages.map((p) => frames.includes(p.pageId)),
        ];
      })
      .toEqual([false, false, false, false, true, true]);
    await expect
      .poll(async () =>
        (await readConnectors(projectId)).flatMap((n) => (n.proposalId ? [n.proposalId] : [])),
      )
      .toEqual([b.proposalId]);
    const final = await read(sectionId);
    expect(final.proposals.find((p) => p.label === "B")?.pages).toEqual(
      b.pages.map(({ screenKey, pageId }) => ({ screenKey, pageId })),
    );
    // The origin of every generated page is untouched by adoption.
    expect(
      Object.values(await origins([...a.pages, ...b.pages, ...c.pages].map((p) => p.pageId))()).map(
        (origin) => origin?.wireframeSectionId,
      ),
    ).toEqual(Array(6).fill(sectionId));
  });
});
