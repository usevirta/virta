import {
  addPage,
  addNode,
  newId,
  createPageSourceDoc,
  DocId,
  PageId,
  pageSourceDoc,
  projectDoc,
} from "@virta/schema";
import { markWireframe } from "@virta/schema/ops";
import { expect, it, vi } from "vitest";
import { sourceUndo } from "../editor/code/source-undo";
import { trackPageEdits } from "../features/wireframe/detach-tracking";
import { createWireframeProposal } from "../features/wireframe/wireframe-proposal";
import { fakeCollab, projectFixture } from "../test/fake-collab";
import { draftStore } from "./offline";
import { resolveBranch, type BranchContext } from "./page-branches";
import { createSubdocPool } from "./subdoc-pool";
import type { PageLock } from "../locks/page-lock";

function setup(status: "held" | "locked" = "held") {
  const sourceDocId = DocId.parse(crypto.randomUUID());
  const copy = DocId.parse(crypto.randomUUID());
  const collab = fakeCollab(projectFixture());
  const connection = collab.connect();
  const project = projectDoc(connection.doc);
  addPage(
    project,
    {
      id: PageId.parse("page00000001"),
      name: "Cart",
      sourceDocId,
      kind: "screen",
      deterministic: true,
      meta: { tags: [] },
      attachments: [],
      datasets: {},
    },
    "user",
  );
  const pool = createSubdocPool(trackPageEdits(project, connection.openSubdoc));
  const source = pageSourceDoc(pool.acquire(sourceDocId).doc);
  source.replace("html", "server", "system");
  const drafts = draftStore();
  const local = { html: "mine", css: "a{}", managedCss: "b{}", js: "init()" };
  drafts.keep(sourceDocId, createPageSourceDoc(local, "user"));
  const lock: PageLock = {
    objectId: sourceDocId,
    retain: vi.fn(),
    watch: vi.fn(),
    observe: vi.fn(),
    recheck: vi.fn(),
    setSuspended: vi.fn(),
    unused: vi.fn(),
    dispose: vi.fn(),
    getSnapshot: () => ({ status, holder: null }),
    subscribe: () => vi.fn(),
  };
  const release = vi.fn();
  const retain = vi.fn(() => ({ lock, release }));
  const context: BranchContext = {
    pool,
    drafts,
    ops: {
      api: { create: vi.fn().mockResolvedValue(copy), duplicate: vi.fn() },
      projectId: "project",
      project,
      role: "editor",
    },
    locks: { retain, watch: vi.fn(), recheck: vi.fn(), start: vi.fn(), stop: vi.fn() },
  };
  const resolve = (choice: "mine" | "theirs" | "both") =>
    resolveBranch(context, drafts.getSnapshot()[0]!, choice, source.toJSON(), "Copy");
  return {
    context,
    resolve,
    drafts,
    local,
    source,
    sourceDocId,
    copy,
    project,
    retain,
    release,
    pool,
    close() {
      pool.destroy();
      connection.destroy();
    },
  };
}

it("takes the lock and writes every field as one user transaction", async () => {
  const test = setup();
  const changed = vi.fn();
  test.source.doc.on("update", changed);
  await test.resolve("mine");
  expect(test.retain).toHaveBeenCalledWith(test.sourceDocId);
  expect(test.release).toHaveBeenCalledOnce();
  expect(test.source.toJSON()).toEqual(test.local);
  expect(changed).toHaveBeenCalledOnce();
  expect(changed.mock.calls[0]?.[1]).toBe("user");
  expect(test.drafts.getSnapshot()).toHaveLength(0);
  test.close();
});

it("retains a branch when locked and can discard without taking the lock", async () => {
  const test = setup("locked");
  await expect(test.resolve("mine")).rejects.toThrow();
  expect(test.drafts.getSnapshot()).toHaveLength(1);
  await test.resolve("theirs");
  expect(test.retain).toHaveBeenCalledOnce();
  expect(test.source.get("html")).toBe("server");
  expect(test.drafts.getSnapshot()).toHaveLength(0);
  test.close();
});

it("publishes a new page under its own lock without modifying the original", async () => {
  const test = setup();
  await test.resolve("both");
  expect(test.retain).toHaveBeenCalledWith(test.copy);
  expect(test.project.pages.ids()).toHaveLength(2);
  expect(pageSourceDoc(test.pool.acquire(test.copy).doc).toJSON()).toEqual(test.local);
  expect(test.source.get("html")).toBe("server");
  test.close();
});

it.each(["held", "locked"] as const)(
  "publishes proposals only under a writable lease (%s)",
  async (status) => {
    const test = setup(status);
    try {
      const { project, context } = test;
      const board = project.boards.ids()[0]!;
      const sectionId = addNode(
        project,
        board,
        {
          id: newId<"NodeId">(),
          type: "section",
          role: "default",
          x: 0,
          y: 0,
          w: 300,
          h: 400,
          locked: false,
          rotation: 0,
          fill: "#fff",
        },
        "user",
      ).id;
      markWireframe(project, board, sectionId, true);
      const input = {
        sectionId,
        mode: "side-by-side" as const,
        pages: [{ screenKey: "main", html: "<p>Hello</p>", css: "p{}" }],
      };
      const pending = createWireframeProposal(context, input);
      if (status === "locked") {
        await expect(pending).rejects.toThrow();
        expect(project.pages.ids()).toHaveLength(1);
      } else {
        const result = await pending;
        if (result.status !== "created") throw new Error("Missing proposal");
        const source = pageSourceDoc(test.pool.acquire(test.copy).doc);
        expect(source.get("html")).toContain("data-vid");
        expect(source.get("css")).toBe("p{}");
        const page = project.pages.at(result.pages[0]!.pageId)!;
        const request = { ...input, mode: "replace" as const, proposalId: result.proposalId };
        await createWireframeProposal(context, {
          ...request,
          pages: [{ ...input.pages[0]!, css: "p{margin:0}" }],
        });
        expect(source.get("css")).toBe("p{margin:0}");
        source.replace("js", "// normalized", "normalizer");
        expect(page.get("origin")?.detached).toBe(false);
        class FakeMonacoBinding {}
        const html = source.text("html");
        sourceUndo(html, FakeMonacoBinding);
        source.doc.transact(() => html.insert(0, "<hr>"), new FakeMonacoBinding());
        expect(page.get("origin")?.detached).toBe(true);
        expect((await createWireframeProposal(context, request)).status).toBe(
          "confirmation-required",
        );
        expect(test.retain).toHaveBeenCalledTimes(2);
        await createWireframeProposal(context, { ...request, force: true });
        expect(page.get("origin")?.detached).toBe(false);
        source.replace("managedCss", ".title{margin:0}", "user");
        expect(page.get("origin")?.detached).toBe(true);
        expect(context.ops.api.create).toHaveBeenCalledOnce();
      }
      expect(test.release).toHaveBeenCalledTimes(test.retain.mock.calls.length);
    } finally {
      test.close();
    }
  },
);
