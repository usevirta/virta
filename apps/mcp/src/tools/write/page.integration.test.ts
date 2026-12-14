import { BoardId, NodeId, PageId, Vid, newId, projectDoc } from "@virta/schema";
import {
  auditLog,
  commentThreads,
  docs,
  docUpdates,
  applyStoredDoc,
  loadDocState,
} from "@virta/schema/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { z } from "zod";
import { startReadHarness, TOKENS, type ReadHarness } from "../../testing/read-harness";
import type { Client } from "@modelcontextprotocol/client";

describe("page write tools", () => {
  let harness: ReadHarness;
  let client: Client;
  beforeAll(async () => {
    harness = await startReadHarness(5);
    client = await harness.connect(TOKENS.editor);
  }, 120_000);
  afterAll(async () => {
    await harness.close();
  });
  const call = async (name: string, args: Record<string, unknown>, caller = client) => {
    const result = await caller.callTool({
      name,
      arguments: { projectId: harness.seeded.project, ...args },
    });
    return result.structuredContent;
  };
  const page = async (pageId: string) => {
    const result = await client.readResource({
      uri: `virta://projects/${harness.seeded.project}/pages/${pageId}`,
    });
    const first = result.contents[0];
    if (!first || !("text" in first)) throw new Error("Missing page");
    return z
      .looseObject({ html: z.string(), css: z.string(), baseHash: z.string() })
      .parse(JSON.parse(first.text));
  };
  const pageDocuments = () =>
    harness.db
      .select({ id: docs.id })
      .from(docs)
      .where(eq(docs.parentDocId, harness.seeded.projectDoc))
      .orderBy(docs.id);

  it("rejects page writes and locks with a read-only credential", async () => {
    const reader = await harness.connect(TOKENS.reader);
    const { page: pageId } = harness.seeded;
    const before = await pageDocuments();
    expect(await call("page.create", { name: "Denied" }, reader)).toMatchObject({
      code: "forbidden",
    });
    expect(
      await call("page.update", { pageId, mode: "replace", sources: { css: "" } }, reader),
    ).toMatchObject({ code: "forbidden" });
    expect(await call("page.lock", { pageId }, reader)).toMatchObject({ code: "forbidden" });
    expect(await call("page.updateMeta", { pageId, allowFrames: true }, reader)).toMatchObject({
      code: "forbidden",
    });
    expect(await pageDocuments()).toEqual(before);
  });

  it("reads, toggles and independently copies the page's embedded frame permission", async () => {
    const boardId = harness.seeded.board;
    const { pageId, frameId } = z
      .object({ pageId: PageId, frameId: NodeId })
      .parse(await call("page.create", { name: "Embed", frame: { boardId, x: 0, y: 0 } }));
    expect(await call("page.get", { pageId })).toMatchObject({ allowFrames: false });
    expect(await call("page.updateMeta", { pageId, allowFrames: true })).toMatchObject({
      allowFrames: true,
    });
    await call("page.updateMeta", { pageId, title: "Embedded content" });
    expect(await call("page.get", { pageId })).toMatchObject({ allowFrames: true });
    const copy = z
      .object({ pageId: PageId })
      .parse(await call("frame.duplicateAs", { boardId, frameId, as: "page" }));
    await call("page.updateMeta", { pageId, allowFrames: false });
    expect(await call("page.get", { pageId })).toMatchObject({ allowFrames: false });
    expect(await call("page.get", copy)).toMatchObject({ allowFrames: true });
  });

  it("allows source-free creation with write scope but refuses initial sources without lock scope", async () => {
    const writer = await harness.connect(TOKENS.writerWithoutLock);
    const created = z
      .object({ pageId: PageId, baseHash: z.string() })
      .parse(await call("page.create", { name: "Blank" }, writer));
    await expect
      .poll(() => page(created.pageId))
      .toMatchObject({ name: "Blank", html: "", css: "", baseHash: created.baseHash });
    const before = await pageDocuments();
    expect(
      await call("page.create", { name: "Denied", sources: { css: "p {}" } }, writer),
    ).toMatchObject({ code: "forbidden" });
    expect(await pageDocuments()).toEqual(before);
  });

  it("removes the provisional source document when normalized HTML exceeds the limit", async () => {
    const before = await pageDocuments();
    const html = "<p></p>".padEnd(512 * 1024, " ");
    expect(await call("page.create", { name: "Oversized", sources: { html } })).toMatchObject({
      code: "validation",
      message: "Normalized HTML too large",
    });
    expect(await pageDocuments()).toEqual(before);
  });

  it("rejects missing and foreign boards, foreign projects and non-members", async () => {
    const before = await pageDocuments();
    for (const boardId of [newId<"BoardId">(), harness.seeded.otherBoard]) {
      expect(
        await call("page.create", { name: "Unplaced", frame: { boardId, x: 0, y: 0 } }),
      ).toMatchObject({ code: "not_found" });
    }
    expect(
      await call("page.create", { name: "Denied", projectId: harness.seeded.otherProject }),
    ).toMatchObject({ code: "forbidden" });
    const outsider = await harness.connect(TOKENS.outsider);
    expect(await call("page.create", { name: "Denied" }, outsider)).toMatchObject({
      code: "not_found",
    });
    expect(await pageDocuments()).toEqual(before);
  });

  it("rejects a malformed diff without changing the source", async () => {
    const pageId = harness.seeded.page;
    const before = await page(pageId);
    expect(
      await call("page.update", {
        pageId,
        mode: "patch",
        baseHash: before.baseHash,
        sources: { css: "no hunk" },
      }),
    ).toMatchObject({ code: "validation" });
    expect(await page(pageId)).toEqual(before);
  });

  it("releases an explicit lock when the agent session ends", async () => {
    const { project, page: pageId, pageSourceDoc } = harness.seeded;
    expect(await call("page.lock", { pageId })).toMatchObject({ pageId });
    expect(await harness.locks.get(project, pageSourceDoc)).toMatchObject({ actorKind: "agent" });
    await harness.endSessions();
    expect(await harness.locks.get(project, pageSourceDoc)).toBeNull();
  });

  it("creates a page and frame with agent-attributed source and root writes", async () => {
    const { board, projectDoc: rootId } = harness.seeded;
    const created = z.object({ pageId: PageId, frameId: NodeId, baseHash: z.string() }).parse(
      await call("page.create", {
        name: "News",
        kind: "email",
        sources: { html: "<p>Daily</p>" },
        frame: { boardId: board, x: 32, y: 48 },
      }),
    );
    expect(await page(created.pageId)).toMatchObject({
      name: "News",
      kind: "email",
      baseHash: created.baseHash,
      html: expect.stringMatching(/<p data-vid="[a-z0-9]{8}">Daily/) as string,
    });
    await expect
      .poll(async () => {
        const doc = new Y.Doc();
        const state = await loadDocState(harness.db, rootId);
        if (!state) return null;
        applyStoredDoc(doc, state);
        const project = projectDoc(doc);
        const entry = project.pages.get(created.pageId);
        if (!entry) return null;
        const rows = await harness.db
          .select()
          .from(docUpdates)
          .where(eq(docUpdates.actorKind, "agent"));
        return {
          rootWritten: rows.some((row) => row.docId === rootId),
          sourceWritten: rows.some((row) => row.docId === entry.sourceDocId),
          frame: project.boards.at(BoardId.parse(board))?.record("nodes")?.get(created.frameId),
        };
      })
      .toMatchObject({
        rootWritten: true,
        sourceWritten: true,
        frame: { pageId: created.pageId, x: 32, y: 48 },
      });
    const stored = await loadDocState(harness.db, rootId);
    if (!stored) throw new Error("Missing project");
    const doc = new Y.Doc();
    applyStoredDoc(doc, stored);
    const entry = projectDoc(doc).pages.get(created.pageId);
    if (!entry) throw new Error("Missing created page");
    const [sourceWrite] = await harness.db
      .select()
      .from(docUpdates)
      .where(eq(docUpdates.docId, entry.sourceDocId));
    const actor = sourceWrite?.actorId;
    expect(actor).toBeTruthy();
    expect(
      await harness.db.select().from(auditLog).where(eq(auditLog.target, "page.create")),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ actorKind: "agent", actorId: actor, action: "agent.action" }),
      ]),
    );
  });

  it("requires lock scope for an update and rejects unknown or oversized source fields", async () => {
    const { project: projectId, page: pageId } = harness.seeded;
    const writer = await harness.connect(TOKENS.writerWithoutLock);
    const denied = await writer.callTool({
      name: "page.update",
      arguments: { projectId, pageId, mode: "replace", sources: { js: "" } },
    });
    expect(denied.structuredContent).toMatchObject({ code: "forbidden" });
    for (const sources of [{ extra: "x" }, { html: "a".repeat(512 * 1024 + 1) }]) {
      expect(await call("page.update", { pageId, mode: "replace", sources })).toMatchObject({
        code: "validation",
      });
    }
  });

  it("returns the human lock holder and time without changing sources", async () => {
    const { project, pageSourceDoc, user, page: pageId } = harness.seeded;
    const grant = await harness.locks.acquire(project, pageSourceDoc, {
      actorId: user,
      actorKind: "user",
      actorName: "Ada",
    });
    try {
      expect(await call("page.unlock", { pageId })).toEqual({ pageId, released: false });
      expect(await harness.locks.get(project, pageSourceDoc)).toMatchObject({ actorId: user });
      expect(
        await call("page.update", { pageId, mode: "replace", sources: { html: "" } }),
      ).toMatchObject({ code: "locked", holder: "Ada", since: grant.since });
      expect((await page(pageId)).html).toBe(harness.seeded.pageHtml);
    } finally {
      await harness.locks.release(project, pageSourceDoc, user, grant.token);
    }
  });

  it("keeps an explicit lock across replace and patch and rejects a stale base", async () => {
    const { page: pageId, project, pageSourceDoc } = harness.seeded;
    expect(await call("page.lock", { pageId })).toMatchObject({ pageId });
    try {
      const replaced = await call("page.update", {
        pageId,
        mode: "replace",
        sources: {
          html: '<main><h1>Hello</h1><p data-vid="invented">New</p></main>',
          css: "old\n",
        },
      });
      const current = await page(pageId);
      expect(replaced).toMatchObject({ baseHash: current.baseHash });
      expect(current.html).toContain(
        '<main data-vid="abcd1234"><h1 data-vid="efgh5678">Hello</h1>',
      );
      expect(current.html).toMatch(/<p data-vid="[a-z0-9]{8}">New/);
      expect(current.html).not.toContain("invented");
      const patch = {
        pageId,
        mode: "patch",
        baseHash: current.baseHash,
        sources: { css: "@@ -1 +1 @@\n-old\n+new\n" },
      };
      expect(await call("page.update", patch)).toMatchObject({ pageId });
      expect(await call("page.update", patch)).toMatchObject({ code: "conflict" });
      await expect
        .poll(async () => {
          const state = await loadDocState(harness.db, harness.seeded.projectDoc);
          if (!state) return null;
          const doc = new Y.Doc();
          applyStoredDoc(doc, state);
          return projectDoc(doc).pages.get(PageId.parse(pageId))?.origin;
        })
        .toMatchObject({ detached: true, screenKey: "home" });
      expect((await page(pageId)).css).toBe("new\n");
      expect(await harness.locks.get(project, pageSourceDoc)).toMatchObject({ actorKind: "agent" });
    } finally {
      expect(await call("page.unlock", { pageId })).toEqual({ pageId, released: true });
    }
    expect(await harness.locks.get(project, pageSourceDoc)).toBeNull();
  });

  it("reports flow and snapshot refs before removal and releases the temporary lock", async () => {
    const { page: pageId, project, pageSourceDoc, flow } = harness.seeded;
    const update = { pageId, mode: "replace", sources: { html: "" } };
    const [thread] = await harness.db
      .insert(commentThreads)
      .values({
        projectId: project,
        boardId: harness.seeded.board,
        createdBy: harness.seeded.user,
        anchor: {
          kind: "element",
          boardId: BoardId.parse(harness.seeded.board),
          frameId: NodeId.parse(harness.seeded.frames.left),
          vid: Vid.parse("abcd1234"),
          rx: 0,
          ry: 0,
          fallback: { x: 0, y: 0 },
        },
      })
      .returning({ id: commentThreads.id });
    if (!thread) throw new Error("Missing comment thread");
    const before = await page(pageId);
    expect(await call("page.update", update)).toMatchObject({
      code: "orphaned_refs",
      refs: expect.arrayContaining([
        `flow:${flow}`,
        `snapshot-action:${harness.seeded.recordedSnapshot}:0`,
        `comment:${thread.id}`,
      ]) as string[],
    });
    expect(await page(pageId)).toEqual(before);
    expect(await harness.locks.get(project, pageSourceDoc)).toBeNull();
    expect(await call("page.update", { ...update, force: true })).toMatchObject({ pageId });
    expect((await page(pageId)).html).toBe("");
    expect(await harness.locks.get(project, pageSourceDoc)).toBeNull();
  });
});
