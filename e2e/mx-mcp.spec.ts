import { createHash, randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { unzipSync } from "fflate";
import { fakeGithub } from "./helpers/fake-github";
import {
  ALL_SCOPES,
  openRoom,
  readResource,
  type Actor,
  type McpCaller,
  type Room,
} from "./helpers/mcp-client";
import { embeddedPage } from "./helpers/page-frames";

test.use({ locale: "en-US" });

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);

type Project = { id: string; name: string };
type ProjectDetail = {
  id: string;
  role: string;
  boards: { id: string; name: string }[];
  pages: { id: string; name: string }[];
  libraries: { id: string }[];
  breakpoints: { id: string; name: string; width: number }[];
};

/** A short digest of the PNG a render tool returned. */
function pngDigest(result: { content: { type: string; data?: string }[] }) {
  const image = result.content.find((block) => block.type === "image");
  const bytes = Buffer.from(image?.data ?? "", "base64");
  expect([...bytes.subarray(0, 4)]).toEqual([137, 80, 78, 71]);
  return createHash("sha256").update(bytes).digest("hex");
}

function vidOf(html: string, id: string) {
  const tag = new RegExp(`<[^>]*id="${id}"[^>]*>`).exec(html)?.[0] ?? "";
  const vid = /data-vid="([0-9a-z]{8})"/.exec(tag)?.[1];
  if (!vid) throw new Error(`Missing vid for #${id}`);
  return vid;
}

test.describe("MX full MCP coverage", () => {
  let room: Room;
  test.afterEach(async () => {
    await room?.close();
  });

  test("page_render paints a blob iframe after page_updateMeta enables frames", async ({
    playwright,
    page,
  }) => {
    test.setTimeout(180_000);
    room = await openRoom(playwright, "frames", {});
    const mcp = room.admin.mcp;
    const { projectId } = await mcp.call<{ projectId: string }>("project_create", {
      name: `Embedded frames ${room.run}`,
    });
    const { pageId } = await mcp.call<{ pageId: string }>("page_create", {
      projectId,
      name: "Embed",
      sources: embeddedPage,
    });
    const target = { projectId, pageId };
    expect(await mcp.call("page_get", target)).toMatchObject({ allowFrames: false });
    await mcp.call("page_updateMeta", { ...target, allowFrames: true });
    expect(await mcp.call("page_get", target)).toMatchObject({ allowFrames: true });

    // The worker can see the new page before the metadata change reaches storage.
    await expect
      .poll(
        async () => {
          const result = await mcp.persistedRaw("page_render", {
            ...target,
            viewport: { width: 320, height: 200 },
          });
          const image = result.content.find((block) => block.type === "image");
          expect(image?.mimeType).toBe("image/png");
          return page.evaluate(async (data) => {
            const png = new Image();
            png.src = "data:image/png;base64," + data;
            await png.decode();
            const canvas = document.createElement("canvas");
            canvas.width = canvas.height = 1;
            const ctx = canvas.getContext("2d")!;
            ctx.drawImage(png, 160, 100, 1, 1, 0, 0, 1, 1);
            return [...ctx.getImageData(0, 0, 1, 1).data];
          }, image!.data);
        },
        { timeout: 60_000 },
      )
      .toEqual([0, 255, 0, 255]);
  });

  test("a whole project lifecycle through the MCP server", async ({
    playwright,
    browser,
    baseURL,
  }) => {
    test.setTimeout(900_000);
    room = await openRoom(playwright, "life", {
      editor: { role: "editor" },
      reviewer: { role: "viewer" },
    });
    const admin = room.admin;
    const editor = room.members["editor"]!;
    const reviewer = room.members["reviewer"]!;
    const a = admin.mcp;
    const e = editor.mcp;
    const v = reviewer.mcp;
    const ws = room.workspaceId;
    let projectId = "";
    let boardId = "";
    let pinnedRender = "";

    await test.step("Identities and the workspace, as each role", async () => {
      const whoami = await a.call<{ role: string; scopes: string[]; credentialKind: string }>(
        "session.whoami",
        {},
      );
      expect(whoami).toMatchObject({ role: "admin", credentialKind: "api_token" });
      expect(whoami.scopes).toEqual(expect.arrayContaining([...ALL_SCOPES]));
      const editorScopes = await e.call<{ role: string; scopes: string[] }>("session.whoami", {});
      expect(editorScopes.role).toBe("editor");
      expect(editorScopes.scopes).toContain("libraryPublish");
      expect(editorScopes.scopes).not.toContain("members");
      expect(editorScopes.scopes).not.toContain("overrides");
      const viewerScopes = await v.call<{ role: string; scopes: string[] }>("session.whoami", {});
      expect(viewerScopes).toMatchObject({ role: "viewer", scopes: ["read", "comment", "export"] });

      expect(await a.call("workspace.get", {})).toMatchObject({
        id: ws,
        role: "admin",
        name: `MX life ${room.run}`,
      });
      const paged = await a.call<{
        members: { userId: string; email: string; role: string }[];
        nextCursor: string | null;
      }>("member.list", { limit: 2 });
      expect(paged.members).toHaveLength(2);
      expect(paged.nextCursor).not.toBeNull();
      const rest = await a.call<{
        members: { userId: string; role: string }[];
        nextCursor: string | null;
      }>("member.list", { limit: 2, cursor: paged.nextCursor });
      expect(rest.nextCursor).toBeNull();
      const everyone = [...paged.members, ...rest.members];
      expect(everyone.map((m) => m.userId).sort()).toEqual(
        [admin.userId, editor.userId, reviewer.userId].sort(),
      );
      expect(everyone.find((m) => m.userId === reviewer.userId)?.role).toBe("viewer");
      expect(await v.call("member.list", {})).toMatchObject({ members: expect.any(Array) });

      const workspaces = await readResource(a.client, "virta://workspaces");
      expect(JSON.stringify(workspaces)).toContain(ws);
    });

    await test.step("Create a project, rename it and read it back", async () => {
      const created = await a.call<{ projectId: string; slug: string }>("project.create", {
        name: `Lifecycle ${room.run}`,
      });
      projectId = created.projectId;
      expect(projectId).toMatch(uuid);
      expect(
        await a.call("project.update", { projectId, name: `Lifecycle ${room.run} v2` }),
      ).toEqual({ id: projectId, name: `Lifecycle ${room.run} v2` });
      const list = await e.call<{ projects: Project[] }>("project.list", {});
      expect(list.projects.map((p) => p.id)).toContain(projectId);
      const detail = await e.call<ProjectDetail>("project.get", { projectId });
      expect(detail.role).toBe("editor");
      expect(detail.boards).toHaveLength(1);
      boardId = detail.boards[0]!.id;
      expect(detail.breakpoints.length).toBeGreaterThan(0);
      // Editors cannot create projects without the scope their role does not allow; viewers see it.
      expect((await v.call<{ role: string }>("project.get", { projectId })).role).toBe("viewer");
    });

    await test.step("Configure guest and member access", async () => {
      const guestEmail = `mx-guest-${room.run}@example.com`;
      const invited = await a.call<{ userId: string; permission: string; invited: boolean }>(
        "guest.invite",
        { projectId, email: guestEmail, permission: "edit" },
      );
      expect(invited).toMatchObject({ permission: "edit", invited: true });
      expect(
        (
          await a.call<{ guests: { userId: string; permission: string }[] }>("guest.list", {
            projectId,
          })
        ).guests,
      ).toEqual([expect.objectContaining({ userId: invited.userId, permission: "edit" })]);
      expect(
        await a.call("guest.update", { projectId, userId: invited.userId, permission: "comment" }),
      ).toMatchObject({ userId: invited.userId, permission: "comment" });
      expect(await a.call("guest.remove", { projectId, userId: invited.userId })).toEqual({
        removed: true,
      });
      expect(
        (await a.call<{ guests: unknown[] }>("guest.list", { projectId })).guests,
      ).toHaveLength(0);

      const memberEmail = `mx-extra-${room.run}@example.com`;
      const added = await a.call<{ userId: string; role: string }>("member.add", {
        email: memberEmail,
        role: "viewer",
      });
      expect(added.role).toBe("viewer");
      expect(await a.call("member.setRole", { userId: added.userId, role: "editor" })).toEqual({
        userId: added.userId,
        role: "editor",
      });
      expect(
        await a.call("override.set", { projectId, userId: added.userId, role: "viewer" }),
      ).toEqual({ userId: added.userId, role: "viewer" });
      expect(
        (await a.call<{ overrides: unknown[] }>("override.list", { projectId })).overrides,
      ).toEqual([{ userId: added.userId, role: "viewer" }]);
      expect(await a.call("override.remove", { projectId, userId: added.userId })).toEqual({
        removed: true,
      });
      expect(await a.call("member.remove", { userId: added.userId, confirm: true })).toEqual({
        removed: true,
      });
    });

    const sticky = (text: string, x: number) => ({
      type: "sticky",
      rotation: 0,
      locked: false,
      x,
      y: 400,
      w: 160,
      h: 100,
      text,
      color: "#FFF4B8",
    });
    let home!: { pageId: string; frameId: string };
    let detail!: { pageId: string; frameId: string };

    await test.step("Build boards, pages, frames, nodes, flows and settings", async () => {
      const flows = await e.call<{ boardId: string }>("board.create", { projectId, name: "Flows" });
      await e.call("board.update", {
        projectId,
        boardId: flows.boardId,
        name: "Journeys",
        position: 0,
      });
      const detailBoards = await e.call<ProjectDetail>("project.get", { projectId });
      expect(detailBoards.boards.map((b) => b.name)).toEqual([
        "Journeys",
        detailBoards.boards[1]!.name,
      ]);
      expect(detailBoards.boards[1]!.id).toBe(boardId);

      home = await e.call("page.create", {
        projectId,
        name: "Home",
        frame: { boardId, x: 0, y: 0 },
        sources: {
          html: `<main><h1>Home</h1><button id="go">Open detail</button><button id="more">More</button></main>`,
          css: "h1{margin:0}",
        },
      });
      detail = await e.call("page.create", {
        projectId,
        name: "Detail",
        frame: { boardId, x: 1600, y: 0 },
        sources: { html: `<main><h1>Detail</h1></main>` },
      });
      const source = await e.call<{ html: string }>("page.get", { projectId, pageId: home.pageId });
      const flow = await e.call<{ flowId: string }>("flow.create", {
        projectId,
        boardId,
        flow: {
          from: { frameId: home.frameId, vid: vidOf(source.html, "go") },
          trigger: "click",
          to: { frameId: detail.frameId },
        },
      });
      await e.call("flow.update", {
        projectId,
        boardId,
        flowId: flow.flowId,
        flow: { trigger: "hover" },
      });
      const flowList = await e.call<{ flows: { id: string; trigger: string }[] }>("flow.list", {
        projectId,
        boardId,
      });
      expect(flowList.flows).toEqual([
        expect.objectContaining({ id: flow.flowId, trigger: "hover" }),
      ]);

      const note = await e.call<{ nodeId: string }>("node.create", {
        projectId,
        boardId,
        node: sticky("Review the copy", 0),
      });
      const copy = await e.call<{ nodeIds: string[] }>("node.duplicate", {
        projectId,
        boardId,
        nodeIds: [note.nodeId],
      });
      expect(copy.nodeIds).toHaveLength(1);
      await e.call("node.move", { projectId, boardId, nodeId: copy.nodeIds[0]!, x: 300, y: 500 });
      await e.call("node.reorder", { projectId, boardId, nodeId: note.nodeId, to: "front" });
      await e.call("node.update", {
        projectId,
        boardId,
        nodeId: note.nodeId,
        node: { text: "Copy reviewed" },
      });
      const nodes = await e.call<{ nodes: { id: string; type: string; text?: string }[] }>(
        "board.get",
        {
          projectId,
          boardId,
          types: ["sticky"],
        },
      );
      expect(nodes.nodes.find((n) => n.id === note.nodeId)?.text).toBe("Copy reviewed");
      expect(nodes.nodes).toHaveLength(2);

      await e.call("startingPoint.update", {
        projectId,
        boardId,
        op: "create",
        frameId: home.frameId,
        name: "Main",
      });
      const points = await e.call<{ breakpoints: { id: string; name: string }[] }>(
        "breakpoint.update",
        {
          projectId,
          op: "add",
          id: "wide",
          name: "Wide",
          width: 1920,
        },
      );
      expect(points.breakpoints.map((b) => b.name)).toContain("Wide");
      expect(await e.call("project.setSettings", { projectId, writeTailwind: true })).toMatchObject(
        {
          visualEditor: { writeTailwind: true },
        },
      );
      await e.call("page.updateMeta", { projectId, pageId: detail.pageId, title: "Detail screen" });
      const copyPage = await e.call<{ pageId: string }>("page.duplicate", {
        projectId,
        pageId: detail.pageId,
        name: "Detail copy",
      });
      expect(
        (await e.call<ProjectDetail>("project.get", { projectId })).pages.map((p) => p.name),
      ).toEqual(expect.arrayContaining(["Home", "Detail", "Detail copy"]));
      expect(await e.call("page.delete", { projectId, pageId: copyPage.pageId })).toMatchObject({
        deleted: true,
      });
    });

    await test.step("Destructive deletions are refused until forced", async () => {
      const refused = await e.fail("page.delete", { projectId, pageId: detail.pageId });
      expect(refused.code).toBe("orphaned_refs");
      const unchanged = await e.call<ProjectDetail>("project.get", { projectId });
      expect(unchanged.pages.map((p) => p.id)).toContain(detail.pageId);
      const boardRefused = await e.fail("board.delete", { projectId, boardId });
      expect(boardRefused.code).toBe("orphaned_refs");
      expect(
        (await e.call<ProjectDetail>("project.get", { projectId })).boards.map((b) => b.id),
      ).toContain(boardId);
    });

    const CARD_V1 = {
      template: `<article class="card"><slot>card</slot></article>`,
      css: `.card{display:block;width:120px;height:80px;background:var(--mx-brand,#0a7a5c);color:#fff}`,
    };
    let libraryId = "";
    let componentId = "";
    let versionOne = "";
    let usagePage!: { pageId: string; frameId: string };
    const rendered = async (client: McpCaller) =>
      pngDigest(
        await client.persistedRaw("page.render", {
          projectId,
          pageId: usagePage.pageId,
          viewport: { width: 320, height: 200 },
        }),
      );

    await test.step("Create a global library, add a component and tokens, publish v1", async () => {
      const created = await a.call<{ libraryId: string }>("library.create", {
        name: `Kit ${room.run}`,
        prefix: "mx",
      });
      libraryId = created.libraryId;
      expect(libraryId).toMatch(uuid);
      componentId = (
        await a.call<{ componentId: string }>("library.addComponent", {
          libraryId,
          tag: "mx-card",
          name: "Card",
          sources: { template: CARD_V1.template, css: ".card{display:block}" },
        })
      ).componentId;
      await a.call("component.update", {
        libraryId,
        componentId,
        sources: { css: CARD_V1.css },
      });
      const collection = await a.call<{ collectionId: string; modeId: string }>("tokens.update", {
        libraryId,
        operation: { action: "collection.create", name: "Brand" },
      });
      const variable = await a.call<{ variableId: string }>("tokens.update", {
        libraryId,
        operation: {
          action: "variable.create",
          collectionId: collection.collectionId,
          name: "brand",
          type: "color",
        },
      });
      await a.call("tokens.update", {
        libraryId,
        operation: {
          action: "variable.set",
          collectionId: collection.collectionId,
          variableId: variable.variableId,
          modeId: collection.modeId,
          value: "#0a7a5c",
        },
      });
      const tokens = await a.call<{ variables: { name: string }[] }>("tokens.get", { libraryId });
      expect(tokens.variables.map((entry) => entry.name)).toContain("brand");
      const draft = await a.call<{ hasDraftChanges: boolean | null; latestVersion: number | null }>(
        "library.get",
        { libraryId, draft: true },
      );
      expect(draft).toMatchObject({ hasDraftChanges: true, latestVersion: null });

      const published = await a.call<{ versionId: string; number: number; changes: unknown[] }>(
        "library.publish",
        { libraryId, notes: "First release" },
      );
      expect(published.number).toBe(1);
      expect(published.changes.length).toBeGreaterThan(0);
      versionOne = published.versionId;
      // The draft has nothing new to publish.
      expect((await a.fail("library.publish", { libraryId })).code).toBe("conflict");
      const listed = await e.call<{ libraries: { id: string; latestVersion: number }[] }>(
        "library.list",
        {},
      );
      expect(listed.libraries).toEqual([
        expect.objectContaining({ id: libraryId, latestVersion: 1 }),
      ]);
    });

    await test.step("Link and pin the library, place an instance and verify its render", async () => {
      await e.call("library.link", { projectId, libraryId });
      expect(
        await e.call("library.pin", { projectId, libraryId, versionId: versionOne }),
      ).toMatchObject({ pinned: { id: versionOne, number: 1 } });
      usagePage = await e.call("page.create", {
        projectId,
        name: "Kit usage",
        frame: { boardId, x: 0, y: 1200 },
        sources: { html: `<main style="margin:0"><mx-card>Hello</mx-card></main>` },
      });
      const detail = await e.call<ProjectDetail>("project.get", { projectId });
      expect(detail.libraries.map((entry) => entry.id)).toContain(libraryId);
      const components = await readResource(e.client, `virta://libraries/${libraryId}/components`);
      expect(JSON.stringify(components)).toContain("mx-card");
      const dom = await e.persisted<{ nodes: { vid: string; text: string }[] }>("page.dom", {
        projectId,
        pageId: usagePage.pageId,
        viewport: { width: 320, height: 200 },
      });
      expect(dom.nodes.length).toBeGreaterThan(0);
      expect(dom.nodes.some((node) => node.text.includes("Hello"))).toBe(true);
      pinnedRender = await rendered(e);
    });

    await test.step("Publish v2: the pin holds, unpinning and accepting updates the instance", async () => {
      await a.call("component.update", {
        libraryId,
        componentId,
        sources: { css: CARD_V1.css.replace("#0a7a5c", "#b3261e") },
      });
      const draft = await a.call<{ hasDraftChanges: boolean }>("library.get", {
        libraryId,
        draft: true,
      });
      expect(draft.hasDraftChanges).toBe(true);
      // Project reads stay on the published checkpoint until v2 exists.
      expect(await rendered(e)).toBe(pinnedRender);
      const second = await a.call<{ number: number; versionId: string }>("library.publish", {
        libraryId,
        notes: "Red card",
      });
      expect(second.number).toBe(2);
      const updates = await e.call<{
        updates: {
          pinned: { number: number } | null;
          latest: { number: number };
          following: boolean;
        };
        usage: { instances: number };
      }>("library.updates", { projectId, libraryId });
      expect(updates.updates).toMatchObject({
        pinned: { number: 1 },
        latest: { number: 2 },
        following: false,
      });
      expect(updates.usage.instances).toBeGreaterThan(0);
      // Still pinned: the instance renders as before.
      expect(await rendered(e)).toBe(pinnedRender);

      await e.call("library.pin", { projectId, libraryId, versionId: null });
      await e.call("library.acceptUpdate", { projectId, libraryId, componentId });
      await expect
        .poll(async () => (await rendered(e)) !== pinnedRender, {
          message: "the instance renders the accepted v2",
          timeout: 45_000,
        })
        .toBe(true);
      const accepted = await e.call<{ source: { css: string } }>("component.get", {
        projectId,
        library: libraryId,
        componentId,
      });
      expect(accepted.source.css).toContain("#b3261e");
    });

    const LOGO = `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="#0a7a5c"/></svg>`;
    const THEME = "@theme { --color-brand: #0a7a5c; --spacing-gap: 12px; }";

    await test.step("Upload an asset, alias and attach it, then import tokens and Tailwind", async () => {
      const upload = await e.call<{ assetId: string }>("asset.upload", {
        projectId,
        name: "logo.svg",
        kind: "image",
        mime: "image/svg+xml",
        data: { type: "base64", value: Buffer.from(LOGO).toString("base64") },
      });
      // The worker sanitizes the SVG before anyone can use it.
      await e.eventually<{ status: string }>(
        "asset.get",
        { projectId, assetId: upload.assetId },
        (asset) => asset.status === "ready",
      );
      expect(
        await e.call("asset.alias", {
          projectId,
          op: "set",
          alias: "logo",
          assetId: upload.assetId,
        }),
      ).toMatchObject({ alias: "logo" });
      await e.call("page.attach", { projectId, pageId: home.pageId, assetId: upload.assetId });
      expect(
        (await e.call<{ assets: { id: string }[] }>("asset.list", { projectId })).assets.map(
          (a) => a.id,
        ),
      ).toContain(upload.assetId);
      expect(
        JSON.stringify(await e.call("asset.usages", { projectId, assetId: upload.assetId })),
      ).toContain("page");
      // A used asset is kept unless the deletion is forced.
      const kept = await e.call<{ deleted: boolean }>("asset.delete", {
        projectId,
        assetId: upload.assetId,
      });
      expect(kept.deleted).toBe(false);
      expect(
        (await e.call<{ assets: unknown[] }>("asset.list", { projectId })).assets.length,
      ).toBeGreaterThan(0);

      const before = await e.call<{ total: number }>("tokens.get", { projectId });
      const preview = await e.call<{ applied: boolean }>("tokens.import", {
        projectId,
        format: "tailwind",
        mode: "merge",
        content: THEME,
        dryRun: true,
      });
      expect(preview.applied).toBe(false);
      expect((await e.call<{ total: number }>("tokens.get", { projectId })).total).toBe(
        before.total,
      );
      const applied = await e.call<{ applied: boolean }>("tokens.import", {
        projectId,
        format: "tailwind",
        mode: "merge",
        content: THEME,
      });
      expect(applied.applied).toBe(true);
      expect((await e.call<{ total: number }>("tokens.get", { projectId })).total).toBeGreaterThan(
        before.total,
      );
      const imported = await e.call<{ importId: string }>("import.add", {
        projectId,
        kind: "tailwind",
        css: THEME,
        version: "4",
      });
      await e.call("import.update", { projectId, importId: imported.importId, enabled: false });
      await e.call("import.update", { projectId, importId: imported.importId, enabled: true });
      // An origin outside the workspace allowlist is refused before anything is written.
      const refused = await e.raw("import.add", {
        projectId,
        kind: "esm",
        origins: ["https://unlisted.example"],
        registers: ["x-widget"],
        assetId: upload.assetId,
      });
      expect(refused.isError).toBe(true);
    });

    let model!: {
      screens: { key: string }[];
      links: { from: { screenKey: string; blockId: string }; toScreenKey: string }[];
      proposals: { id: string; label: string; status: string }[];
    };
    await test.step("Generate wireframe proposals, adopt one and discard the other", async () => {
      const section = await a.call<{ sectionId: string }>("wireframe.edit", {
        projectId,
        op: "template",
        payload: { template: "listDetail", x: 0, y: 2400, boardId, locale: "en" },
      });
      await a.call("wireframe.update", {
        projectId,
        boardId,
        sectionId: section.sectionId,
        metadata: { enabled: true, brief: "A calm catalog with a product page." },
      });
      const read = () =>
        a.persistedRaw("wireframe.read", { projectId, sectionId: section.sectionId });
      const first = await read();
      expect(first.content.some((block) => block.type === "image")).toBe(true);
      model = first.structuredContent as typeof model;
      expect(model.screens.map((screen) => screen.key).sort()).toEqual(["Catalog", "Product"]);
      const pages = (note: string) =>
        model.screens.map(({ key }) => {
          const link = model.links.find((item) => item.from.screenKey === key);
          const button = link ? `<button data-wf="${link.from.blockId}">${key} link</button>` : "";
          return {
            screenKey: key,
            html: `<main><h1 data-note="${note}">${key}</h1>${button}</main>`,
            css: "h1{margin:0}",
          };
        });
      const one = await a.call<{
        proposalId: string;
        label: string;
        pages: { screenKey: string }[];
      }>("wireframe.generate", {
        projectId,
        sectionId: section.sectionId,
        mode: "side-by-side",
        pages: pages("a"),
      });
      const two = await a.call<{ proposalId: string; label: string }>("wireframe.generate", {
        projectId,
        sectionId: section.sectionId,
        mode: "side-by-side",
        pages: pages("b"),
      });
      expect([one.label, two.label]).toEqual(["A", "B"]);
      expect(one.pages.map((page) => page.screenKey).sort()).toEqual(["Catalog", "Product"]);
      const compared = (await read()).structuredContent as typeof model;
      expect(compared.proposals.map((proposal) => `${proposal.label}:${proposal.status}`)).toEqual([
        "A:active",
        "B:active",
      ]);
      // Adopting archives the other proposals, so it asks for a review first.
      const adoption = {
        projectId,
        sectionId: section.sectionId,
        proposalId: one.proposalId,
        action: "adopt",
      };
      const review = await a.fail("wireframe.adopt", { ...adoption, confirm: true });
      expect(review.code).toBe("conflict");
      const reviewId = (review as unknown as { reviewId: string }).reviewId;
      expect(reviewId).toBeTruthy();
      expect(
        await a.call("wireframe.adopt", { ...adoption, confirm: true, reviewId }),
      ).toMatchObject({
        proposalId: one.proposalId,
        status: "adopted",
      });
      const after = (await read()).structuredContent as typeof model;
      expect(after.proposals.find((proposal) => proposal.id === one.proposalId)?.status).toBe(
        "adopted",
      );
      expect(after.proposals.find((proposal) => proposal.id === two.proposalId)?.status).toBe(
        "archived",
      );
    });

    await test.step("Record, show and rename a snapshot state", async () => {
      const source = await e.call<{ html: string }>("page.get", { projectId, pageId: home.pageId });
      const snapshot = await e.persisted<{ snapshotId: string }>("snapshot.create", {
        projectId,
        pageId: home.pageId,
        name: "More clicked",
        actions: [{ t: "click", target: { vid: vidOf(source.html, "more") } }],
      });
      expect(
        (
          await e.call<{ snapshots: { id: string }[] }>("snapshot.list", {
            projectId,
            pageId: home.pageId,
          })
        ).snapshots.map((entry) => entry.id),
      ).toContain(snapshot.snapshotId);
      await e.call("snapshot.show", {
        projectId,
        boardId,
        frameIds: [home.frameId],
        snapshotId: snapshot.snapshotId,
      });
      await e.call("snapshot.update", {
        projectId,
        snapshotId: snapshot.snapshotId,
        name: "More opened",
      });
      expect(
        await e.call("snapshot.get", { projectId, snapshotId: snapshot.snapshotId }),
      ).toMatchObject({ name: "More opened" });
      await e.call("snapshot.show", {
        projectId,
        boardId,
        frameIds: [home.frameId],
        snapshotId: null,
      });
    });

    const text = (value: string) => ({ nodes: [{ type: "text", text: value }] });

    await test.step("Comments, notifications and preferences across two owners", async () => {
      // A viewer may comment: roles follow the app.
      const thread = await v.call<{ threadId: string; commentId: string; authorKind: string }>(
        "comment.create",
        {
          projectId,
          anchor: { kind: "board", boardId, x: 120, y: 120 },
          body: text("The header looks off"),
        },
      );
      expect(thread.authorKind).toBe("agent");
      const reply = await a.call<{ commentId: string }>("comment.reply", {
        projectId,
        threadId: thread.threadId,
        body: {
          nodes: [
            { type: "text", text: "On it, " },
            { type: "mention", userId: editor.userId },
          ],
        },
      });
      await a.call("comment.react", {
        projectId,
        threadId: thread.threadId,
        commentId: thread.commentId,
        emoji: "👍",
        on: true,
      });
      await v.call("comment.update", {
        projectId,
        threadId: thread.threadId,
        commentId: thread.commentId,
        body: text("The header looks off on mobile"),
      });
      // Nobody edits comments written by someone else, even an administrator.
      expect(
        (
          await a.fail("comment.update", {
            projectId,
            threadId: thread.threadId,
            commentId: thread.commentId,
            body: text("Rewritten"),
          })
        ).code,
      ).toBe("forbidden");
      const people = await e.call<{ people: { id: string }[] }>("comment.people", { projectId });
      expect(people.people.map((person) => person.id)).toContain(admin.userId);
      expect(await a.call("comment.resolve", { projectId, threadId: thread.threadId })).toEqual({
        threadId: thread.threadId,
        status: "resolved",
      });
      expect(
        (await a.call<{ threads: unknown[] }>("comment.list", { projectId, status: "open" }))
          .threads,
      ).toHaveLength(0);
      expect(
        await a.call("comment.reopen", { projectId, threadId: thread.threadId }),
      ).toMatchObject({
        status: "open",
      });
      const detail = await e.call<{ comments: { id: string; authorKind: string }[] }>(
        "comment.get",
        {
          projectId,
          threadId: thread.threadId,
        },
      );
      expect(detail.comments.map((entry) => entry.id)).toEqual(
        expect.arrayContaining([thread.commentId, reply.commentId]),
      );
      expect(await e.call("comment.markRead", { projectId, threadId: thread.threadId })).toEqual({
        read: true,
      });

      // The mentioned owner has a notification to read.
      const unread = await e.eventually<{ items: { id: string }[] }>(
        "notification.list",
        { unread: true },
        (page) => page.items.length > 0,
      );
      expect(unread.items.length).toBeGreaterThan(0);
      const marked = await e.call<{ updated: number }>("notification.read", { all: true });
      expect(marked.updated).toBeGreaterThan(0);
      expect(
        (await e.call<{ items: unknown[] }>("notification.list", { unread: true })).items,
      ).toHaveLength(0);

      const prefs = await e.call<{ notifications: { mentionEmail: boolean } }>(
        "preferences.update",
        {
          locale: "it",
          notifications: { mentionEmail: false },
        },
      );
      expect(prefs.notifications.mentionEmail).toBe(false);
      expect(await e.call("preferences.get", {})).toMatchObject({
        locale: "it",
        notifications: { mentionEmail: false },
      });
      await e.call("preferences.update", { locale: "en", notifications: { mentionEmail: true } });
    });

    await test.step("Vote and run a shared timer on the board", async () => {
      const stickies = await e.call<{ nodes: { id: string }[] }>("board.get", {
        projectId,
        boardId,
        types: ["sticky"],
      });
      const ids = stickies.nodes.map((node) => node.id);
      expect(ids.length).toBeGreaterThanOrEqual(2);
      await e.call("workshop.vote", {
        projectId,
        boardId,
        action: "start",
        selectedIds: ids,
        votesPerUser: 3,
      });
      await e.call("workshop.vote", {
        projectId,
        boardId,
        action: "vote",
        nodeId: ids[0]!,
        delta: 1,
      });
      await a.call("workshop.vote", {
        projectId,
        boardId,
        action: "vote",
        nodeId: ids[0]!,
        delta: 1,
      });
      const tally = await e.call("workshop.vote", { projectId, boardId, action: "end" });
      expect(JSON.stringify(tally)).toContain(ids[0]!);
      const timer = await e.call<{ state?: unknown }>("workshop.timer", {
        projectId,
        boardId,
        action: "start",
        seconds: 60,
      });
      expect(JSON.stringify(timer)).toContain("60");
      await a.call("workshop.timer", { projectId, boardId, action: "pause" });
      await e.call("workshop.timer", { projectId, boardId, action: "stop" });
    });

    await test.step("Create and revoke a share link", async () => {
      const link = await a.call<{ url: string; warning?: string }>("shareLink.create", {
        projectId,
        permission: "view",
      });
      expect(link.url).toMatch(/^https?:\/\//);
      expect(link.warning).toBeUndefined();
      const listed = await a.call<{ links: { id: string; allowAnonymous: boolean }[] }>(
        "shareLink.list",
        { projectId },
      );
      expect(listed.links).toHaveLength(1);
      expect(listed.links[0]!.allowAnonymous).toBe(false);
      expect(JSON.stringify(listed)).not.toContain(link.url);
      await a.call("shareLink.revoke", { projectId, linkId: listed.links[0]!.id });
      expect(
        (await a.call<{ links: unknown[] }>("shareLink.list", { projectId })).links,
      ).toHaveLength(0);
    });

    await test.step("Hand a page lock over between two agents", async () => {
      await a.call("page.lock", { projectId, pageId: home.pageId });
      const locks = await a.call<{
        locks: { objectId: string; holder: { actorId: string; actorName: string } }[];
      }>("lock.list", { projectId });
      expect(locks.locks).toHaveLength(1);
      const objectId = locks.locks[0]!.objectId;
      expect(locks.locks[0]!.holder.actorName).toContain(admin.name);
      const blocked = await e.fail("page.update", {
        projectId,
        pageId: home.pageId,
        mode: "replace",
        sources: { css: "h1{margin:4px}" },
      });
      expect(blocked).toMatchObject({ code: "locked" });
      expect(JSON.stringify(blocked)).toContain(admin.name);
      expect(
        await e.call("lock.request", {
          projectId,
          objectId,
          action: "request",
          message: "May I edit?",
        }),
      ).toMatchObject({ status: "requested" });
      // Requests are answered by people. An agent holder hands the lock over by releasing it.
      const unanswered = await a.fail("lock.request", {
        projectId,
        objectId,
        action: "accept",
        requesterId: editor.userId,
      });
      expect(unanswered.code).toBe("forbidden");
      expect(
        (await a.call<{ locks: { holder: { actorName: string } }[] }>("lock.list", { projectId }))
          .locks[0]!.holder.actorName,
      ).toContain(admin.name);
      await a.call("page.unlock", { projectId, pageId: home.pageId });
      await e.call("page.lock", { projectId, pageId: home.pageId });
      await a.eventually<{ locks: { holder: { actorName: string } }[] }>(
        "lock.list",
        { projectId },
        (state) => state.locks.some((lock) => lock.holder.actorName.includes(editor.name)),
      );
      await e.call("page.update", {
        projectId,
        pageId: home.pageId,
        mode: "replace",
        sources: { css: "h1{margin:4px}" },
      });
      await e.call("page.unlock", { projectId, pageId: home.pageId });
      expect((await e.call<{ locks: unknown[] }>("lock.list", { projectId })).locks).toHaveLength(
        0,
      );
      // Only administrators release somebody else's lock.
      await e.call("page.lock", { projectId, pageId: home.pageId });
      expect(
        (await e.denied("lock.forceRelease", { projectId, objectId, confirm: true })).via,
      ).toBe("http");
      expect(await a.call("lock.forceRelease", { projectId, objectId, confirm: true })).toEqual({
        released: true,
      });
      expect((await a.call<{ locks: unknown[] }>("lock.list", { projectId })).locks).toHaveLength(
        0,
      );
    });

    await test.step("Name a version, edit, restore it and read the project again", async () => {
      const baseline = await a.call<{ versionId: string }>("version.create", {
        projectId,
        name: "Before redesign",
        description: "Baseline",
      });
      expect(baseline.versionId).toMatch(uuid);
      await e.call("page.update", {
        projectId,
        pageId: detail.pageId,
        mode: "replace",
        sources: { html: `<main><h1>Redesigned</h1></main>` },
      });
      const redesigned = await e.call<{ html: string; baseHash: string }>("page.get", {
        projectId,
        pageId: detail.pageId,
      });
      expect(redesigned.html).toContain("Redesigned");
      expect(
        await a.call("version.get", { projectId, versionId: baseline.versionId }),
      ).toMatchObject({ versionId: baseline.versionId });
      await a.call("version.update", {
        projectId,
        versionId: baseline.versionId,
        name: "Before the redesign",
        description: null,
      });

      const requestId = randomUUID();
      const restored = await a.call<{ status: string; safetyVersionId: string }>(
        "version.restore",
        {
          projectId,
          versionId: baseline.versionId,
          confirm: true,
          requestId,
          wait: true,
        },
      );
      expect(restored.status).toBe("ok");
      expect(restored.safetyVersionId).toMatch(uuid);
      expect(await a.call("version.restoreStatus", { projectId, requestId })).toMatchObject({
        status: "ok",
        safetyVersionId: restored.safetyVersionId,
      });

      // Every open session ended: a write against the pre-restore hash is stale.
      const stale = await e.fail("page.update", {
        projectId,
        pageId: detail.pageId,
        mode: "patch",
        baseHash: redesigned.baseHash,
        sources: { html: "--- a\n+++ b\n@@ -1 +1 @@\n-x\n+y\n" },
      });
      expect(stale.code).toBe("conflict");
      const reopened = await a.call<{ html: string }>("page.get", {
        projectId,
        pageId: detail.pageId,
      });
      expect(reopened.html).toContain("<h1");
      expect(reopened.html).toContain("Detail");
      expect(reopened.html).not.toContain("Redesigned");
      const versions = await a.call("version.list", { projectId });
      expect(JSON.stringify(versions)).toContain(restored.safetyVersionId);
      // The safety version still holds the redesign.
      expect(
        await a.call("version.get", { projectId, versionId: restored.safetyVersionId }),
      ).toMatchObject({ versionId: restored.safetyVersionId });
    });

    await test.step("Export a static ZIP and its tokens", async () => {
      const job = await a.call<{ jobId: string; status: string; downloadUrl?: string }>(
        "export.run",
        {
          projectId,
          profile: "static",
        },
      );
      const done =
        job.downloadUrl !== undefined
          ? job
          : await a.eventually<{ status: string; downloadUrl?: string }>(
              "export.get",
              { projectId, jobId: job.jobId },
              (state) => state.status === "succeeded" && state.downloadUrl !== undefined,
              90_000,
            );
      const response = await fetch(done.downloadUrl!);
      expect(response.ok).toBe(true);
      const files = unzipSync(new Uint8Array(await response.arrayBuffer()));
      expect(Object.keys(files)).toEqual(
        expect.arrayContaining([
          "index.html",
          "pages/home.html",
          "pages/detail.html",
          "tokens/tokens.css",
          "virta.json",
        ]),
      );
      expect(decode(files["pages/detail.html"])).toContain("Detail");
      expect(decode(files["pages/detail.html"])).not.toContain("Redesigned");
      expect(decode(files["tokens/tokens.css"])).toContain("--color-brand");
      expect(JSON.stringify(await a.call("tokens.export", { projectId, format: "css" }))).toContain(
        "--color-brand",
      );
    });

    await test.step("Install the GitHub App in the browser, then connect and push through MCP", async () => {
      const github = fakeGithub();
      const repo = `acme/mx-${Date.now()}`;
      await github.reset(repo);
      // GitHub App installation stays a browser step; the grant it leaves is what git.get reads.
      const context = await browser.newContext({
        baseURL,
        locale: "en-US",
        viewport: { width: 1440, height: 900 },
      });
      try {
        await context.addCookies((await admin.http.storageState()).cookies);
        const page = await context.newPage();
        await page.goto(`/p/${projectId}`);
        await page.getByRole("button", { name: "Main menu" }).click();
        await page.getByRole("menuitem", { name: "Git connection" }).click();
        const dialog = page.getByRole("dialog", { name: "Git connection" });
        const popup = context.waitForEvent("page");
        await dialog.getByRole("button", { name: "Install GitHub App" }).last().click();
        await (await popup).waitForEvent("close");
        await expect(
          dialog.getByText("Finish installation and authorization on GitHub"),
        ).toBeVisible();
        await dialog.getByRole("button", { name: "Load repositories" }).click();
        await expect(dialog.getByRole("combobox", { name: /^Repository/ })).toHaveValue(repo);
      } finally {
        await context.close();
      }

      const info = await a.call<{
        connection: unknown;
        repositories: { repo: string; branch: string }[];
      }>("git.get", { projectId });
      expect(info.connection).toBeNull();
      expect(info.repositories.map((entry) => entry.repo)).toContain(repo);
      const connection = await a.call<{ repo: string; pathPrefix: string; exportProfile: string }>(
        "git.connect",
        {
          projectId,
          repo,
          branch: "main",
          path: "site",
          profile: "static",
          autoSync: false,
        },
      );
      expect(connection).toMatchObject({ repo, pathPrefix: "site", exportProfile: "static" });
      const pushed = await a.call<{ status: string; commitUrl?: string }>("git.push", {
        projectId,
        message: "MX first sync",
        expected: connection,
      });
      expect(pushed.status).toBe("succeeded");
      expect(pushed.commitUrl).toBeTruthy();
      const state = await github.repo(repo);
      expect(state.commits[0]).toMatchObject({ message: "MX first sync" });
      expect(Object.keys(state.files)).toEqual(
        expect.arrayContaining(["site/index.html", "site/pages/home.html", "site/virta.json"]),
      );

      // A commit made outside Virta blocks direct pushes; a pull request is the way through.
      await github.externalCommit(repo, "site/notes.txt", "edited elsewhere", "Hand edit");
      const blocked = await a.fail("git.push", {
        projectId,
        message: "Blocked sync",
        expected: connection,
      });
      expect(blocked.code).toBe("conflict");
      expect((await github.repo(repo)).commits[0]).toMatchObject({ message: "Hand edit" });
      const proposed = await a.call<{ prUrl?: string }>("git.push", {
        projectId,
        message: "Review replacement",
        expected: connection,
        openPullRequest: true,
      });
      expect(proposed.prUrl).toBeTruthy();
      expect((await github.repo(repo)).pulls).toHaveLength(1);

      expect(await a.call("git.disconnect", { projectId, confirm: true })).toEqual({
        disconnected: true,
      });
      expect(
        (await a.call<{ connection: unknown }>("git.get", { projectId })).connection,
      ).toBeNull();
    });

    await test.step("Inspect the audit trail", async () => {
      // The newest entries are session noise, so look each action up by its filter.
      for (const action of [
        "project.create",
        "project.rename",
        "permission.project_override_set",
        "permission.guest_invite",
        "library.publish",
        "version.create",
        "version.restore",
        "git.connect",
        "git.disconnect",
        "export.create",
      ]) {
        const found = await a.call<{ entries: { action: string }[] }>("audit.list", {
          action,
          limit: 5,
        });
        expect(found.entries.length, action).toBeGreaterThan(0);
        expect(found.entries.every((entry) => entry.action === action)).toBe(true);
      }
      const mine = await a.call<{ entries: { actorId: string | null }[] }>("audit.list", {
        actorId: admin.userId,
      });
      expect(mine.entries.every((entry) => entry.actorId === admin.userId)).toBe(true);
      const first = await a.call<{ entries: unknown[]; nextCursor: string | null }>("audit.list", {
        limit: 1,
      });
      expect(first.entries).toHaveLength(1);
      expect(first.nextCursor).not.toBeNull();
      expect((await e.denied("audit.list", {})).via).toBe("http");
      expect((await v.denied("audit.list", {})).via).toBe("http");
    });

    await test.step("Archive, reopen and archive the project again", async () => {
      expect(await a.call("project.archive", { projectId, archived: true })).toEqual({
        archived: true,
      });
      // Archiving twice changes nothing.
      expect(await a.call("project.archive", { projectId, archived: true })).toEqual({
        archived: true,
      });
      const visible = await a.call<{ projects: { id: string }[] }>("project.list", {});
      expect(visible.projects.map((entry) => entry.id)).not.toContain(projectId);
      const withArchived = await a.call<{ projects: { id: string }[] }>("project.list", {
        includeArchived: true,
      });
      expect(withArchived.projects.map((entry) => entry.id)).toContain(projectId);
      expect(await a.call("project.archive", { projectId, archived: false })).toEqual({
        archived: false,
      });
      expect((await e.call<ProjectDetail>("project.get", { projectId })).id).toBe(projectId);
      expect(await a.call("project.archive", { projectId, archived: true })).toEqual({
        archived: true,
      });
    });
  });

  test("roles, missing scopes, a mid-session downgrade and forbidden calls leave state unchanged", async ({
    playwright,
  }) => {
    test.setTimeout(600_000);
    room = await openRoom(playwright, "roles", {
      editor: { role: "editor" },
      downgraded: { role: "editor" },
      restricted: { role: "editor" },
      viewer: { role: "viewer" },
      readOnly: { role: "editor", scopes: ["read"] },
      noLock: { role: "editor", scopes: ["read", "write", "comment"] },
      authoring: { role: "editor", scopes: ["read", "library"] },
      leaver: { role: "editor" },
    });
    const a = room.admin.mcp;
    const member = (key: string) => room.members[key]!;
    const editor = member("editor");
    const downgraded = member("downgraded");
    const restricted = member("restricted");
    const viewer = member("viewer");
    const readOnly = member("readOnly");
    const noLock = member("noLock");
    const authoring = member("authoring");
    const leaver = member("leaver");
    const { workspaceId: ws } = room;
    expect(ws).toMatch(uuid);

    const project = await a.call<{ projectId: string }>("project.create", {
      name: `Roles ${room.run}`,
    });
    const projectId = project.projectId;
    const detail = await a.call<ProjectDetail>("project.get", { projectId });
    const boardId = detail.boards[0]!.id;
    const page = await a.call<{ pageId: string; frameId: string }>("page.create", {
      projectId,
      name: "Guarded",
      frame: { boardId, x: 0, y: 0 },
      sources: { html: `<main><h1>Guarded</h1></main>` },
    });
    await a.call("node.create", {
      projectId,
      boardId,
      node: {
        type: "sticky",
        rotation: 0,
        locked: false,
        x: 0,
        y: 600,
        w: 160,
        h: 100,
        text: "Original",
        color: "#FFF4B8",
      },
    });
    const library = await a.call<{ libraryId: string }>("library.create", {
      name: `Roles kit ${room.run}`,
      prefix: "rk",
    });
    const master = await a.call<{ componentId: string }>("library.addComponent", {
      libraryId: library.libraryId,
      tag: "rk-box",
      name: "Box",
      sources: { template: "<div><slot></slot></div>" },
    });
    await a.call("library.publish", { libraryId: library.libraryId });
    await a.call("library.link", { projectId, libraryId: library.libraryId });
    await a.call("override.set", { projectId, userId: restricted.userId, role: "viewer" });

    /** Everything a denied call could have touched, as the administrator sees it. */
    const state = async () =>
      JSON.stringify({
        project: await a.call("project.get", { projectId }),
        page: await a.call("page.get", { projectId, pageId: page.pageId }),
        nodes: await a.call("board.get", { projectId, boardId, limit: 500 }),
        threads: await a.call("comment.list", { projectId, limit: 25 }),
        guests: await a.call("guest.list", { projectId }),
        overrides: await a.call("override.list", { projectId }),
        members: await a.call("member.list", { limit: 100 }),
        libraries: await a.call("library.list", {}),
        workspace: await a.call("workspace.get", {}),
        locks: await a.call("lock.list", { projectId }),
      });
    const denyAll = async (
      who: Actor,
      via: "http" | "tool",
      calls: [string, Record<string, unknown>][],
    ) => {
      const before = await state();
      for (const [name, args] of calls) {
        const denial = await who.mcp.denied(name, { projectId, ...args });
        expect(denial.via, `${who.key} ${name}: ${JSON.stringify(denial)}`).toBe(via);
      }
      expect(await state(), `${who.key} left state unchanged`).toBe(before);
    };
    const write = {
      node: {
        type: "sticky",
        rotation: 0,
        locked: false,
        x: 5,
        y: 5,
        w: 10,
        h: 10,
        text: "x",
        color: "#fff",
      },
    };
    const edits: [string, Record<string, unknown>][] = [
      [
        "page.update",
        { pageId: page.pageId, mode: "replace", sources: { html: "<main>owned</main>" } },
      ],
      ["page.create", { name: "Intruder" }],
      ["node.create", { boardId, ...write }],
      ["board.create", { name: "Nope" }],
      [
        "flow.create",
        {
          boardId,
          flow: { from: { frameId: page.frameId, vid: "abcd1234" }, to: { frameId: page.frameId } },
        },
      ],
      ["version.create", { name: "Nope" }],
      ["tokens.update", { operation: { action: "collection.create", name: "Nope" } }],
      ["lock.request", { objectId: randomUUID(), action: "request" }],
      ["page.lock", { pageId: page.pageId }],
      ["wireframe.generate", { sectionId: boardId, mode: "side-by-side", pages: [] }],
    ];
    const administration: [string, Record<string, unknown>][] = [
      ["guest.invite", { email: `mx-nope-${room.run}@example.com` }],
      ["project.update", { name: "Renamed" }],
      ["project.archive", { archived: true }],
      ["override.set", { userId: editor.userId, role: "viewer" }],
      ["lock.forceRelease", { objectId: randomUUID(), confirm: true }],
      ["library.publish", { libraryId: library.libraryId }],
      ["library.create", { name: "Nope", prefix: "nope" }],
      ["member.add", { email: `mx-nope2-${room.run}@example.com` }],
      ["member.setRole", { userId: viewer.userId, role: "admin" }],
      ["workspace.rename", { name: "Hijacked" }],
      ["audit.list", {}],
    ];

    await test.step("Editors edit and build, but cannot manage members or restrictions", async () => {
      const e = editor.mcp;
      await e.call("page.update", {
        projectId,
        pageId: page.pageId,
        mode: "replace",
        sources: { html: `<main><h1>Guarded by an editor</h1></main>` },
      });
      expect(
        await e.call<object>("project.create", { name: `Editor project ${room.run}` }),
      ).toHaveProperty("projectId");
      await denyAll(editor, "http", [
        ["audit.list", {}],
        ["member.setRole", { userId: viewer.userId, role: "admin" }],
        ["member.add", { email: `mx-nope3-${room.run}@example.com` }],
        ["override.set", { userId: viewer.userId, role: "viewer" }],
        ["lock.forceRelease", { objectId: randomUUID(), confirm: true }],
        ["workspace.rename", { name: "Hijacked" }],
      ]);
    });

    await test.step("Viewers read, comment and export but cannot edit, publish or administer", async () => {
      const v = viewer.mcp;
      await v.call("project.get", { projectId });
      await v.call("comment.create", {
        projectId,
        anchor: { kind: "board", boardId, x: 5, y: 5 },
        body: { nodes: [{ type: "text", text: "Viewer note" }] },
      });
      await v.call("tokens.export", { projectId, format: "css" });
      await denyAll(viewer, "http", [...edits, ...administration]);
    });

    await test.step("A restricted editor holds editor scopes but only viewer rights on the project", async () => {
      const r = restricted.mcp;
      expect(await r.call("project.get", { projectId })).toMatchObject({ role: "viewer" });
      await denyAll(restricted, "tool", edits.slice(0, 5));
      // Commenting is still a viewer right.
      await r.call("comment.create", {
        projectId,
        anchor: { kind: "board", boardId, x: 9, y: 9 },
        body: { nodes: [{ type: "text", text: "Restricted note" }] },
      });
      // Lifting the restriction takes effect on the very next call.
      await a.call("override.remove", { projectId, userId: restricted.userId });
      await r.call("page.update", {
        projectId,
        pageId: page.pageId,
        mode: "replace",
        sources: { html: `<main><h1>Guarded again</h1></main>` },
      });
    });

    await test.step("A credential without the scope is refused before the call runs", async () => {
      await denyAll(readOnly, "http", edits.slice(0, 7));
      await denyAll(authoring, "http", [
        ["library.publish", { libraryId: library.libraryId }],
        [
          "page.update",
          { pageId: page.pageId, mode: "replace", sources: { html: "<main>no</main>" } },
        ],
      ]);
      // page.update always needs write and lock, even when write is granted.
      await denyAll(noLock, "http", [edits[0]!]);
      // Initial sources and page duplication need lock too: the tool refuses them itself.
      await denyAll(noLock, "tool", [
        ["page.create", { name: "Scripted", sources: { html: "<main>x</main>" } }],
        ["frame.duplicateAs", { boardId, frameId: page.frameId, as: "page" }],
      ]);
      await noLock.mcp.call("page.create", { projectId, name: "Blank" });
      await noLock.mcp.call("frame.duplicateAs", {
        projectId,
        boardId,
        frameId: page.frameId,
        as: "breakpoint",
      });
    });

    await test.step("Project sessions cannot change a linked library master", async () => {
      const refused = await editor.mcp.fail("component.update", {
        projectId,
        library: library.libraryId,
        componentId: master.componentId,
        sources: { css: "div{color:red}" },
      });
      expect(refused.code).toBe("forbidden");
      const draft = await a.call<{ source: { css?: string } }>("component.get", {
        libraryId: library.libraryId,
        componentId: master.componentId,
      });
      expect(draft.source.css ?? "").not.toContain("red");
    });

    await test.step("A downgrade applies mid-session without reconnecting", async () => {
      const d = downgraded.mcp;
      await d.call("page.update", {
        projectId,
        pageId: page.pageId,
        mode: "replace",
        sources: { html: `<main><h1>Before the downgrade</h1></main>` },
      });
      expect(await a.call("member.setRole", { userId: downgraded.userId, role: "viewer" })).toEqual(
        {
          userId: downgraded.userId,
          role: "viewer",
        },
      );
      expect((await d.call<{ role: string }>("session.whoami", {})).role).toBe("viewer");
      await denyAll(downgraded, "http", edits.slice(0, 3));
      expect(
        (await d.call<{ html: string }>("page.get", { projectId, pageId: page.pageId })).html,
      ).toContain("Before the downgrade");
    });

    await test.step("A removed member loses the credential, and a guest invitation does not bring it back", async () => {
      await leaver.mcp.call("project.get", { projectId });
      expect(await a.call("member.remove", { userId: leaver.userId, confirm: true })).toEqual({
        removed: true,
      });
      const gone = await leaver.mcp.denied("project.get", { projectId });
      expect(gone).toMatchObject({ via: "http", status: 401 });
      // Guests belong to a project, not to the workspace the credential was issued for.
      const guest = await a.call<{ permission: string }>("guest.invite", {
        projectId,
        email: leaver.email,
        permission: "edit",
      });
      expect(guest.permission).toBe("edit");
      expect(await leaver.mcp.denied("project.get", { projectId })).toMatchObject({
        via: "http",
        status: 401,
      });
    });
  });
});

export type { Actor, McpCaller };
