import { randomUUID } from "node:crypto";
import { BoardId } from "@virta/schema";
import {
  comments,
  commentThreads,
  docCheckpoints,
  projectVersions,
  projectMembersOverride,
  projects,
} from "@virta/schema/db";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  libraryTemplate,
  SNAPSHOT_SECRETS,
  startReadHarness,
  TOKENS,
  type ReadHarness,
} from "../../testing/read-harness";
import { versionCache } from "./libraries";
import type { Client } from "@modelcontextprotocol/client";

type Structured = Record<string, unknown> & { nextCursor?: string | null };

describe("MCP read tools", () => {
  let harness: ReadHarness;
  let client: Client;
  const request = vi.fn<typeof fetch>();

  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    return { isError: result.isError === true, data: result.structuredContent as Structured };
  };
  const ok = async (name: string, args: Record<string, unknown>) => {
    const { isError, data } = await call(name, args);
    expect(isError, JSON.stringify(data)).toBe(false);
    return data;
  };
  const failure = async (name: string, args: Record<string, unknown>) => {
    const { isError, data } = await call(name, args);
    expect(isError).toBe(true);
    return data;
  };
  /** Follows nextCursor to the end; returns every page's items under `key`. */
  const all = async (name: string, args: Record<string, unknown>, key: string) => {
    const items: unknown[] = [];
    let cursor: string | null | undefined;
    let pages = 0;
    do {
      const page = await ok(name, cursor ? { ...args, cursor } : args);
      items.push(...(page[key] as unknown[]));
      cursor = page.nextCursor;
      pages += 1;
    } while (cursor);
    return { items, pages };
  };

  beforeAll(async () => {
    harness = await startReadHarness(3, request);
    client = await harness.connect();
  }, 120_000);

  afterAll(async () => {
    await harness.close();
  });

  it("lists only tools requiring read for the reader", async () => {
    const { tools } = await client.listTools();
    const reads = harness.tools.filter(({ permission }) => permission === "read");
    expect(tools.map(({ name }) => name).sort()).toEqual(
      reads.map(({ name }) => name.replaceAll(".", "_")).sort(),
    );
  });

  it("lists the tools with strict input schemas and operation annotations", async () => {
    const fullAccess = await harness.connect(TOKENS.allScopes);
    const { tools } = await fullAccess.listTools();
    expect(tools.map((tool) => tool.name.replaceAll("_", ".")).sort()).toEqual([
      "asset.alias",
      "asset.delete",
      "asset.get",
      "asset.list",
      "asset.upload",
      "asset.usages",
      "audit.list",
      "board.create",
      "board.delete",
      "board.get",
      "board.render",
      "board.update",
      "breakpoint.update",
      "comment.create",
      "comment.get",
      "comment.list",
      "comment.markRead",
      "comment.people",
      "comment.react",
      "comment.reopen",
      "comment.reply",
      "comment.resolve",
      "comment.update",
      "component.create",
      "component.delete",
      "component.get",
      "component.instances",
      "component.list",
      "component.update",
      "component.updateMeta",
      "export.get",
      "export.run",
      "flow.create",
      "flow.delete",
      "flow.list",
      "flow.update",
      "font.set",
      "frame.duplicateAs",
      "git.connect",
      "git.disconnect",
      "git.get",
      "git.push",
      "guest.invite",
      "guest.list",
      "guest.remove",
      "guest.update",
      "iconSet.import",
      "import.add",
      "import.git",
      "import.update",
      "library.acceptUpdate",
      "library.addComponent",
      "library.copy",
      "library.create",
      "library.delete",
      "library.get",
      "library.link",
      "library.list",
      "library.pin",
      "library.publish",
      "library.unlink",
      "library.update",
      "library.updates",
      "lock.forceRelease",
      "lock.list",
      "lock.request",
      "member.add",
      "member.list",
      "member.remove",
      "member.resend",
      "member.setRole",
      "node.create",
      "node.delete",
      "node.duplicate",
      "node.group",
      "node.move",
      "node.reorder",
      "node.update",
      "notification.list",
      "notification.read",
      "override.list",
      "override.remove",
      "override.set",
      "page.attach",
      "page.create",
      "page.delete",
      "page.detach",
      "page.dom",
      "page.duplicate",
      "page.get",
      "page.lock",
      "page.render",
      "page.setDatasets",
      "page.unlock",
      "page.update",
      "page.updateMeta",
      "preferences.get",
      "preferences.update",
      "project.archive",
      "project.create",
      "project.get",
      "project.list",
      "project.setSettings",
      "project.update",
      "session.whoami",
      "shareLink.create",
      "shareLink.list",
      "shareLink.revoke",
      "snapshot.create",
      "snapshot.get",
      "snapshot.list",
      "snapshot.repair",
      "snapshot.show",
      "snapshot.update",
      "startingPoint.update",
      "tokens.export",
      "tokens.get",
      "tokens.import",
      "tokens.update",
      "version.create",
      "version.delete",
      "version.get",
      "version.list",
      "version.restore",
      "version.restoreStatus",
      "version.update",
      "wireframe.adopt",
      "wireframe.edit",
      "wireframe.generate",
      "wireframe.read",
      "wireframe.update",
      "workshop.timer",
      "workshop.vote",
      "workspace.get",
      "workspace.rename",
    ]);
    const project = tools.find((tool) => tool.name === "project_get");
    expect(project?.inputSchema).not.toHaveProperty("$schema");
    expect(project?.inputSchema.properties?.projectId).toMatchObject({ format: "uuid" });
    expect(project?.inputSchema.properties?.projectId).not.toHaveProperty("pattern");

    const writes: Record<string, { destructiveHint: boolean; idempotentHint: boolean }> = {
      "project.create": { destructiveHint: false, idempotentHint: false },
      "project.update": { destructiveHint: false, idempotentHint: false },
      "project.archive": { destructiveHint: false, idempotentHint: true },
      "guest.invite": { destructiveHint: false, idempotentHint: false },
      "guest.update": { destructiveHint: false, idempotentHint: false },
      "guest.remove": { destructiveHint: true, idempotentHint: false },
      "override.set": { destructiveHint: false, idempotentHint: false },
      "override.remove": { destructiveHint: false, idempotentHint: false },
      "workspace.rename": { destructiveHint: false, idempotentHint: false },
      "member.resend": { destructiveHint: false, idempotentHint: false },
      "member.add": { destructiveHint: false, idempotentHint: false },
      "member.setRole": { destructiveHint: false, idempotentHint: false },
      "member.remove": { destructiveHint: true, idempotentHint: false },
      "comment.markRead": { destructiveHint: false, idempotentHint: false },
      "comment.reopen": { destructiveHint: false, idempotentHint: false },
      "comment.update": { destructiveHint: true, idempotentHint: false },
      "comment.react": { destructiveHint: false, idempotentHint: false },
      "workshop.vote": { destructiveHint: false, idempotentHint: false },
      "workshop.timer": { destructiveHint: false, idempotentHint: false },
      "preferences.update": { destructiveHint: false, idempotentHint: false },
      "notification.read": { destructiveHint: false, idempotentHint: false },
      "shareLink.create": { destructiveHint: false, idempotentHint: false },
      "shareLink.revoke": { destructiveHint: true, idempotentHint: false },
      "asset.alias": { destructiveHint: true, idempotentHint: false },
      "asset.delete": { destructiveHint: true, idempotentHint: false },
      "component.delete": { destructiveHint: true, idempotentHint: false },
      "component.updateMeta": { destructiveHint: true, idempotentHint: false },
      "font.set": { destructiveHint: true, idempotentHint: false },
      "iconSet.import": { destructiveHint: false, idempotentHint: false },
      "import.add": { destructiveHint: false, idempotentHint: false },
      "import.git": { destructiveHint: true, idempotentHint: false },
      "import.update": { destructiveHint: true, idempotentHint: false },
      "tokens.import": { destructiveHint: true, idempotentHint: false },
      "board.create": { destructiveHint: false, idempotentHint: false },
      "board.delete": { destructiveHint: true, idempotentHint: false },
      "board.update": { destructiveHint: false, idempotentHint: false },
      "breakpoint.update": { destructiveHint: true, idempotentHint: false },
      "node.duplicate": { destructiveHint: false, idempotentHint: false },
      "node.group": { destructiveHint: true, idempotentHint: false },
      "node.reorder": { destructiveHint: false, idempotentHint: false },
      "page.delete": { destructiveHint: true, idempotentHint: false },
      "page.detach": { destructiveHint: true, idempotentHint: false },
      "page.duplicate": { destructiveHint: false, idempotentHint: false },
      "page.setDatasets": { destructiveHint: true, idempotentHint: false },
      "page.updateMeta": { destructiveHint: true, idempotentHint: false },
      "project.setSettings": { destructiveHint: true, idempotentHint: false },
      "snapshot.create": { destructiveHint: false, idempotentHint: false },
      "snapshot.repair": { destructiveHint: true, idempotentHint: false },
      "snapshot.show": { destructiveHint: false, idempotentHint: false },
      "snapshot.update": { destructiveHint: true, idempotentHint: false },
      "startingPoint.update": { destructiveHint: true, idempotentHint: false },
      "comment.create": { destructiveHint: false, idempotentHint: false },
      "comment.reply": { destructiveHint: false, idempotentHint: false },
      "comment.resolve": { destructiveHint: false, idempotentHint: true },
      "export.run": { destructiveHint: false, idempotentHint: false },
      "git.connect": { destructiveHint: true, idempotentHint: false },
      "git.disconnect": { destructiveHint: true, idempotentHint: false },
      "wireframe.adopt": { destructiveHint: true, idempotentHint: false },
      "wireframe.edit": { destructiveHint: true, idempotentHint: false },
      "wireframe.update": { destructiveHint: true, idempotentHint: false },
      "git.push": { destructiveHint: true, idempotentHint: false },
      "wireframe.generate": { destructiveHint: true, idempotentHint: false },
      "version.update": { destructiveHint: false, idempotentHint: false },
      "version.delete": { destructiveHint: true, idempotentHint: false },
      "version.restore": { destructiveHint: true, idempotentHint: false },
      "lock.request": { destructiveHint: false, idempotentHint: false },
      "lock.forceRelease": { destructiveHint: true, idempotentHint: false },
      "version.create": { destructiveHint: false, idempotentHint: false },
      "asset.upload": { destructiveHint: false, idempotentHint: false },
      "component.create": { destructiveHint: false, idempotentHint: false },
      "component.update": { destructiveHint: true, idempotentHint: false },
      "flow.create": { destructiveHint: false, idempotentHint: false },
      "flow.update": { destructiveHint: true, idempotentHint: false },
      "flow.delete": { destructiveHint: true, idempotentHint: false },
      "frame.duplicateAs": { destructiveHint: false, idempotentHint: false },
      "library.link": { destructiveHint: false, idempotentHint: false },
      "library.unlink": { destructiveHint: true, idempotentHint: false },
      "library.pin": { destructiveHint: false, idempotentHint: true },
      "library.acceptUpdate": { destructiveHint: true, idempotentHint: false },
      "library.create": { destructiveHint: false, idempotentHint: false },
      "library.update": { destructiveHint: false, idempotentHint: false },
      "library.delete": { destructiveHint: true, idempotentHint: false },
      "library.addComponent": { destructiveHint: false, idempotentHint: false },
      "library.publish": { destructiveHint: false, idempotentHint: false },
      "library.copy": { destructiveHint: true, idempotentHint: false },
      "node.create": { destructiveHint: false, idempotentHint: false },
      "node.move": { destructiveHint: true, idempotentHint: false },
      "node.update": { destructiveHint: true, idempotentHint: false },
      "node.delete": { destructiveHint: true, idempotentHint: false },
      "tokens.update": { destructiveHint: true, idempotentHint: false },
      "page.attach": { destructiveHint: false, idempotentHint: true },
      "page.create": { destructiveHint: false, idempotentHint: false },
      "page.update": { destructiveHint: true, idempotentHint: false },
      "page.lock": { destructiveHint: false, idempotentHint: true },
      "page.unlock": { destructiveHint: false, idempotentHint: true },
    };
    for (const tool of tools) {
      expect(tool.inputSchema, tool.name).toMatchObject({ additionalProperties: false });
      const write = writes[tool.name.replaceAll("_", ".")];
      expect(tool.annotations, tool.name).toMatchObject(
        write ? { readOnlyHint: false, ...write } : { readOnlyHint: true },
      );
    }
    const unknown = await failure("project.get", { projectId: harness.seeded.project, extra: 1 });
    expect(unknown).toMatchObject({ code: "validation" });
  });

  it("page.get preserves live vids and the update base hash", async () => {
    const { project: projectId, page: pageId, pageHtml } = harness.seeded;
    expect(await ok("page.get", { projectId, pageId })).toMatchObject({
      html: pageHtml,
      baseHash: expect.any(String) as string,
      truncated: [],
    });
  });
  it("comment.list and comment.get return anchors and page visible replies", async () => {
    const {
      db,
      seeded: { project: projectId, user, board },
    } = harness;
    const threadId = randomUUID();
    const anchor = { kind: "board" as const, boardId: board, x: 5, y: 2 };
    await db.insert(commentThreads).values({
      id: threadId,
      projectId,
      boardId: board,
      createdBy: user,
      anchor: { ...anchor, boardId: BoardId.parse(board) },
    });
    const body = { nodes: [{ type: "text", text: "Note" }] };
    await db.insert(comments).values(
      Array.from({ length: 7 }, (_, i) => ({
        threadId,
        authorId: user,
        authorKind: "agent" as const,
        body: i === 0 ? { private: true } : body,
        deletedAt: i === 0 ? new Date() : null,
      })),
    );
    const list = await ok("comment.list", { projectId, boardId: board });
    expect(list).toMatchObject({
      threads: [
        {
          id: threadId,
          anchor,
          comments: Array(5).fill({ authorKind: "agent", body }) as unknown[],
        },
      ],
    });
    const cursor = (list["threads"] as { nextCursor: string }[])[0]?.nextCursor;
    expect(cursor).toBeTruthy();
    expect(await ok("comment.get", { projectId, threadId, cursor })).toMatchObject({
      anchor,
      comments: [{ body }],
      nextCursor: null,
    });
    expect(
      await failure("comment.get", { projectId, threadId: randomUUID(), cursor }),
    ).toMatchObject({ code: "validation" });
  });
  it("version.list pages named versions with descriptions and scopes cursors to kind", async () => {
    const {
      db,
      seeded: { project: projectId, projectDoc, user },
    } = harness;
    const [checkpoint] = await db
      .select()
      .from(docCheckpoints)
      .where(eq(docCheckpoints.docId, projectDoc));
    if (!checkpoint) throw new Error("Missing checkpoint");
    await db.insert(projectVersions).values(
      ["a", "b"].map((name) => ({
        projectId,
        checkpointId: checkpoint.id,
        kind: "named" as const,
        name,
        description: "Review",
        createdBy: user,
      })),
    );
    const args = { projectId, kind: "named", limit: 1 };
    const first = await ok("version.list", args);
    expect(first).toMatchObject({ versions: [{ description: "Review" }] });
    expect((await all("version.list", args, "versions")).pages).toBe(2);
    expect(
      await failure("version.list", { ...args, kind: "auto", cursor: first.nextCursor }),
    ).toMatchObject({ code: "validation" });
  });
  it("project.list pages through the workspace's projects, archived ones on request", async () => {
    const { db, seeded } = harness;
    await db.insert(projects).values([
      { workspaceId: seeded.workspace, name: "Atlas", slug: "atlas", createdBy: seeded.user },
      {
        workspaceId: seeded.workspace,
        name: "Old",
        slug: "old",
        createdBy: seeded.user,
        archivedAt: new Date(),
      },
    ]);
    const { items, pages } = await all("project.list", { limit: 1 }, "projects");
    expect(pages).toBe(2);
    expect(items).toEqual([
      expect.objectContaining({ name: "Atlas", role: "editor", archived: false }),
      expect.objectContaining({ id: seeded.project, name: "Site", slug: "site" }),
    ]);
    const archived = await ok("project.list", { includeArchived: true });
    expect((archived["projects"] as { name: string }[]).map((project) => project.name)).toEqual([
      "Atlas",
      "Old",
      "Site",
    ]);
    expect(JSON.stringify(archived)).not.toContain(seeded.otherProject);
  });

  it("project.get returns the structure, and refuses other workspaces' projects", async () => {
    const { seeded } = harness;
    const project = await ok("project.get", { projectId: seeded.project });
    expect(project).toMatchObject({
      id: seeded.project,
      name: "Site",
      role: "editor",
      defaultBreakpointId: "desktop",
      imports: [{ entry: { kind: "css", name: "reset.css" } }],
      boards: [
        { id: seeded.board, name: "Main", nodeCount: 4, frameCount: 2, flowCount: 1 },
        { id: seeded.emptyBoard, name: "Scratch", nodeCount: 0 },
      ],
      pages: [
        { id: seeded.page, name: "Home", snapshotCount: 2 },
        { id: seeded.hugePage, name: "Huge", snapshotCount: 0 },
      ],
      libraries: [
        { kind: "project", componentCount: 1 },
        { kind: "linked", id: seeded.library, version: 1, pinned: true },
      ],
      truncated: { boards: false, pages: false, libraries: false },
    });
    expect(await failure("project.get", { projectId: seeded.otherProject })).toMatchObject({
      code: "forbidden",
    });
    expect(await failure("project.get", { projectId: randomUUID() })).toMatchObject({
      code: "not_found",
    });
    expect(await failure("project.get", { projectId: "nope" })).toMatchObject({
      code: "validation",
      issues: [expect.objectContaining({ path: ["projectId"] })],
    });
  });

  it("project.get reports the role as it is now, on the same session", async () => {
    const { db, seeded } = harness;
    expect(await ok("project.get", { projectId: seeded.project })).toMatchObject({
      role: "editor",
    });
    await db
      .insert(projectMembersOverride)
      .values({ projectId: seeded.project, userId: seeded.user, role: "viewer" });
    try {
      expect(await ok("project.get", { projectId: seeded.project })).toMatchObject({
        role: "viewer",
      });
    } finally {
      await db
        .delete(projectMembersOverride)
        .where(
          and(
            eq(projectMembersOverride.projectId, seeded.project),
            eq(projectMembersOverride.userId, seeded.user),
          ),
        );
    }
    expect(await ok("project.get", { projectId: seeded.project })).toMatchObject({
      role: "editor",
    });
  });

  it("board.get returns every node with its content, paged by id without gaps or repeats", async () => {
    const { seeded } = harness;
    const args = { projectId: seeded.project, boardId: seeded.board };
    const whole = await ok("board.get", args);
    expect(whole).toMatchObject({ board: { id: seeded.board, name: "Main" }, total: 4 });
    expect(whole["nextCursor"]).toBeNull();
    const nodes = whole["nodes"] as Record<string, unknown>[];
    expect(nodes.find((node) => node["id"] === seeded.text)).toMatchObject({
      type: "text",
      text: "Far away",
      fontSize: 24,
      x: 5000,
      y: 5000,
      z: 3,
    });

    const { items, pages } = await all("board.get", { ...args, limit: 1 }, "nodes");
    expect(pages).toBe(4);
    const ids = items.map((node) => (node as { id: string }).id);
    expect(ids).toEqual(
      [seeded.frames.left, seeded.frames.right, seeded.sticky, seeded.text].sort(),
    );
  });

  it("board.get filters by area and by type", async () => {
    const { seeded } = harness;
    const args = { projectId: seeded.project, boardId: seeded.board };
    const ids = (data: Structured) =>
      (data["nodes"] as { id: string }[]).map((node) => node.id).sort();
    const near = await ok("board.get", { ...args, area: { x: -10, y: -10, w: 1500, h: 1500 } });
    expect(ids(near)).toEqual([seeded.frames.left, seeded.sticky].sort());
    expect(near["total"]).toBe(2);
    const frames = await ok("board.get", { ...args, types: ["frame"] });
    expect(ids(frames)).toEqual([seeded.frames.left, seeded.frames.right].sort());
    const both = await ok("board.get", {
      ...args,
      types: ["frame"],
      area: { x: 1990, y: 0, w: 20, h: 10 },
    });
    expect(ids(both)).toEqual([seeded.frames.right]);
    const nothing = await ok("board.get", { ...args, area: { x: 9000, y: 9000, w: 5, h: 5 } });
    expect(nothing).toMatchObject({ total: 0, nodes: [], nextCursor: null });
    const paged = await all(
      "board.get",
      { ...args, types: ["frame", "sticky"], limit: 2 },
      "nodes",
    );
    expect(paged.pages).toBe(2);
    expect(paged.items).toHaveLength(3);
  });

  it("board.get rejects foreign cursors, unknown boards and bad areas", async () => {
    const { seeded } = harness;
    const first = await ok("board.get", {
      projectId: seeded.project,
      boardId: seeded.board,
      limit: 1,
    });
    const cursor = first["nextCursor"] as string;
    expect(
      await failure("board.get", {
        projectId: seeded.project,
        boardId: seeded.emptyBoard,
        cursor,
      }),
    ).toMatchObject({
      code: "validation",
      issues: [expect.objectContaining({ path: ["cursor"] })],
    });
    // Bound to its filters too: the same board with another area or types is another list.
    for (const filters of [{ types: ["frame"] }, { area: { x: 0, y: 0, w: 10, h: 10 } }]) {
      expect(
        await failure("board.get", {
          projectId: seeded.project,
          boardId: seeded.board,
          ...filters,
          cursor,
        }),
      ).toMatchObject({ code: "validation", issues: [{ path: ["cursor"] }] });
    }
    expect(
      await failure("board.get", { projectId: seeded.project, boardId: "zzzzzzzzzzzz" }),
    ).toMatchObject({ code: "not_found" });
    expect(
      await failure("board.get", {
        projectId: seeded.project,
        boardId: seeded.board,
        area: { x: 0, y: 0, w: 0, h: 10 },
      }),
    ).toMatchObject({ code: "validation" });
    expect(
      await failure("board.get", { projectId: seeded.otherProject, boardId: seeded.board }),
    ).toMatchObject({ code: "forbidden" });
  });

  it("flow.list returns the board's flows, optionally of one frame", async () => {
    const { seeded } = harness;
    const args = { projectId: seeded.project, boardId: seeded.board };
    const flows = await ok("flow.list", args);
    expect(flows).toMatchObject({
      total: 1,
      flows: [
        {
          id: seeded.flow,
          from: { frameId: seeded.frames.left, vid: "abcd1234" },
          to: { frameId: seeded.frames.right },
          trigger: "click",
        },
      ],
      startingPoints: [],
      startingPointsTruncated: false,
    });
    expect(await ok("flow.list", { ...args, frameId: seeded.frames.right })).toMatchObject({
      total: 1,
    });
    expect(await ok("flow.list", { ...args, frameId: seeded.text })).toMatchObject({ total: 0 });
  });

  it("tokens.get pages the variables; collections and styles come first", async () => {
    const { seeded } = harness;
    const first = await ok("tokens.get", { projectId: seeded.project, limit: 2 });
    expect(first).toMatchObject({
      total: 5,
      collections: [{ id: seeded.collection, name: "Colors", variableCount: 5 }],
      collectionsTruncated: false,
      styles: { text: [], effect: [], grid: [] },
    });
    const { items, pages } = await all(
      "tokens.get",
      { projectId: seeded.project, limit: 2 },
      "variables",
    );
    expect(pages).toBe(3);
    expect(items.map((variable) => (variable as { id: string }).id).sort()).toEqual(
      [...seeded.variables].sort(),
    );
    expect(items).toContainEqual(
      expect.objectContaining({
        name: "color/brand/primary",
        type: "color",
        cssName: "--color-brand-primary",
        collectionId: seeded.collection,
      }),
    );
    const second = await ok("tokens.get", {
      projectId: seeded.project,
      limit: 2,
      cursor: first["nextCursor"],
    });
    expect(second).not.toHaveProperty("collections");
    expect(
      await failure("tokens.get", { projectId: seeded.project, collectionId: "zzzzzzzzzzzz" }),
    ).toMatchObject({ code: "not_found" });
  });

  it("component.list covers the project's library and linked libraries at the pinned version", async () => {
    const { seeded } = harness;
    const list = await ok("component.list", { projectId: seeded.project });
    expect(list).toMatchObject({
      total: 2,
      components: [
        {
          id: seeded.component,
          tag: "site-button",
          library: { kind: "project" },
          props: ["label"],
        },
        {
          id: seeded.libraryComponents.v1,
          tag: "acme-card",
          library: { kind: "linked", id: seeded.library, name: "Acme UI", version: 1 },
        },
      ],
    });
    expect(JSON.stringify(list)).not.toContain("acme-badge");
    expect(
      await ok("component.list", { projectId: seeded.project, library: "project" }),
    ).toMatchObject({ total: 1 });
    expect(
      await ok("component.list", { projectId: seeded.project, library: seeded.library }),
    ).toMatchObject({ total: 1, components: [{ tag: "acme-card" }] });
    expect(
      await ok("component.list", { projectId: seeded.project, query: "BUTTON" }),
    ).toMatchObject({ total: 1, components: [{ tag: "site-button" }] });
    const paged = await all(
      "component.list",
      { projectId: seeded.project, limit: 1 },
      "components",
    );
    expect(paged.pages).toBe(2);
    // A cursor of the unfiltered list is refused for a filtered one.
    const first = await ok("component.list", { projectId: seeded.project, limit: 1 });
    expect(
      await failure("component.list", {
        projectId: seeded.project,
        library: seeded.library,
        cursor: first["nextCursor"],
      }),
    ).toMatchObject({ code: "validation", issues: [{ path: ["cursor"] }] });
  });

  it("component.get loads only the requested library", async () => {
    const { seeded } = harness;
    versionCache.clear();
    await ok("component.get", { projectId: seeded.project, componentId: seeded.component });
    expect(versionCache.bytes).toBe(0);
    await ok("component.get", {
      projectId: seeded.project,
      componentId: seeded.libraryComponents.v1,
      library: seeded.library,
    });
    expect(versionCache.bytes).toBeGreaterThan(0);
  });

  it("component.get returns a component with its sources, a linked one's as published", async () => {
    const { seeded } = harness;
    expect(
      await ok("component.get", { projectId: seeded.project, componentId: seeded.component }),
    ).toMatchObject({
      library: { kind: "project" },
      component: { id: seeded.component, tag: "site-button", props: [{ name: "label" }] },
      source: { template: seeded.componentTemplate, css: ".btn { padding: 4px; }", js: "" },
    });
    expect(
      await ok("component.get", {
        projectId: seeded.project,
        componentId: seeded.libraryComponents.v1,
        library: seeded.library,
      }),
    ).toMatchObject({
      library: { kind: "linked", version: 1 },
      component: { tag: "acme-card" },
      // As published in version 1, the one the project reads.
      source: { template: libraryTemplate(1), css: "", js: "" },
    });
    // Only in a version the project does not read.
    expect(
      await failure("component.get", {
        projectId: seeded.project,
        componentId: seeded.libraryComponents.v2,
        library: seeded.library,
      }),
    ).toMatchObject({ code: "not_found" });
  });

  it("snapshot.list and snapshot.get read a page's snapshots and the frames showing them", async () => {
    const { seeded } = harness;
    const frames = [{ boardId: seeded.board, frameId: seeded.frames.right }];
    expect(await ok("snapshot.list", { projectId: seeded.project, pageId: seeded.page })).toEqual({
      pageId: seeded.page,
      snapshots: [
        { id: seeded.snapshot, name: "Menu open", actionCount: 0, frames },
        { id: seeded.recordedSnapshot, name: "Signed in", actionCount: 10, frames: [] },
      ],
      truncated: false,
    });
    expect(
      await ok("snapshot.get", { projectId: seeded.project, snapshotId: seeded.snapshot }),
    ).toEqual({
      id: seeded.snapshot,
      pageId: seeded.page,
      name: "Menu open",
      actions: [],
      actionCount: 0,
      frames,
      truncated: false,
    });
    expect(
      await failure("snapshot.list", { projectId: seeded.project, pageId: "zzzzzzzzzzzz" }),
    ).toMatchObject({ code: "not_found" });
    expect(
      await failure("snapshot.get", { projectId: seeded.project, snapshotId: "zzzzzzzzzzzz" }),
    ).toMatchObject({ code: "not_found" });
  });

  it("snapshot.get describes recorded actions without the values they enter", async () => {
    const { seeded } = harness;
    const result = await client.callTool({
      name: "snapshot.get",
      arguments: { projectId: seeded.project, snapshotId: seeded.recordedSnapshot },
    });
    const wire = JSON.stringify(result);
    for (const secret of Object.values(SNAPSHOT_SECRETS)) expect(wire).not.toContain(secret);
    const target = (vid: string) => ({ vid });
    expect(result.structuredContent).toMatchObject({
      name: "Signed in",
      actionCount: 10,
      actions: [
        { t: "click", target: target("abcd1234") },
        {
          t: "type",
          target: target("abcd1234"),
          textLength: SNAPSHOT_SECRETS.email.length,
          replace: true,
        },
        { t: "press", keyRedacted: true },
        { t: "press", key: "Enter" },
        { t: "select", target: target("efgh5678"), valueCount: 1 },
        { t: "setValue", target: target("efgh5678"), valueLength: SNAPSHOT_SECRETS.date.length },
        { t: "setStorage", area: "local", key: "session" },
        { t: "navigate", queryLength: SNAPSHOT_SECRETS.query.length },
        { t: "eval", codeLength: SNAPSHOT_SECRETS.code.length },
        { t: "futureAction" },
      ],
    });
    const actions = (result.structuredContent as { actions: Record<string, unknown>[] }).actions;
    expect(Object.keys(actions[9] ?? {})).toEqual(["t"]);
    expect(Object.keys(actions[6] ?? {}).sort()).toEqual(["area", "key", "t"]);
  });

  it("wireframe.read validates the section before rendering and returns JSON with its board PNG", async () => {
    const { project: projectId, emptyBoard: boardId, library } = harness.seeded;
    const editor = await harness.connect(TOKENS.editor);
    const create = async (role: "default" | "wireframe") => {
      const result = await editor.callTool({
        name: "node.create",
        arguments: {
          projectId,
          boardId,
          node: {
            type: "section",
            role,
            name: "Store",
            x: 20,
            y: 10,
            w: 640,
            h: 480,
            rotation: 0,
            locked: false,
            fill: "#fff",
            ...(role === "wireframe" && {
              wireframe: {
                target: { breakpointId: "desktop" },
                pageKind: "screen",
                brief: "Storefront",
                libraries: [library],
                proposals: [],
              },
            }),
          },
        },
      });
      expect(result.isError).not.toBe(true);
      return (result.structuredContent as { nodeId: string }).nodeId;
    };
    const plain = await create("default");
    const sectionId = await create("wireframe");
    const reader = await harness.connect(TOKENS.reader);
    const read = (id: string) =>
      reader.callTool({ name: "wireframe.read", arguments: { projectId, sectionId: id } });
    request.mockClear();
    expect(await read(plain)).toMatchObject({
      isError: true,
      structuredContent: { code: "validation" },
    });
    expect(request).not.toHaveBeenCalled();
    const png =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
    request.mockResolvedValueOnce(Response.json({ png }));
    const result = await read(sectionId);
    expect(result.structuredContent).toMatchObject({
      section: { id: sectionId, name: "Store" },
      brief: "Storefront",
      screens: [{ key: "main", sketches: [{ breakpointId: "desktop" }] }],
      components: [{ tag: "site-button" }, { tag: "acme-card" }],
    });
    expect(result.content).toEqual([
      { type: "text", text: JSON.stringify(result.structuredContent) },
      { type: "image", mimeType: "image/png", data: png },
    ]);
    expect(JSON.parse(request.mock.calls[0]?.[1]?.body as string)).toEqual({
      kind: "board.render",
      boardId,
      nodeId: sectionId,
    });
  });

  it("needs the read scope", async () => {
    const writer = await harness.connect(TOKENS.writer);
    const result = await writer.callTool({ name: "project.list", arguments: {} });
    expect(result).toMatchObject({ isError: true, structuredContent: { code: "forbidden" } });
  });
});
