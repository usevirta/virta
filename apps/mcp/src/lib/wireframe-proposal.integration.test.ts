import { addNode, BoardId, newId, pageSourceToJSON, projectDoc, Vid } from "@virta/schema";
import { OrphanedRefsError } from "@virta/schema/errors";
import { createFlow, markWireframe } from "@virta/schema/ops";
import { afterAll, beforeAll, expect, it } from "vitest";
import { startReadHarness, type ReadHarness } from "../testing/read-harness";
import { createWireframeProposal } from "./wireframe-proposal";

let harness: ReadHarness;
beforeAll(async () => {
  harness = await startReadHarness(5);
}, 120_000);
afterAll(async () => {
  await harness.close();
});

it("stores generated sources through the session, releasing temporary locks and retaining explicit locks", async () => {
  const agent = await harness.wireframeSession();
  const board = BoardId.parse(harness.seeded.emptyBoard);
  const sectionId = newId<"NodeId">();
  await agent.transact(agent.rootDocId, (doc) => {
    const root = projectDoc(doc);
    addNode(
      root,
      board,
      {
        id: sectionId,
        type: "section",
        role: "default",
        x: 0,
        y: 0,
        w: 400,
        h: 300,
        rotation: 0,
        locked: false,
        fill: "#fff",
      },
      "agent",
    );
    markWireframe(root, board, sectionId, true);
  });
  const input = {
    sectionId,
    mode: "side-by-side" as const,
    pages: [{ screenKey: "main", html: "<p>Hello</p>", css: "" }],
  };
  const result = await createWireframeProposal(harness.db, agent, input);
  if (result.status !== "created") throw new Error("Missing proposal");
  const id = result.pages[0]!.pageId;
  const page = (await agent.project()).pages.get(id)!;
  expect(agent.heldLocks()).toEqual([]);
  const before = await agent.read(page.sourceDocId, pageSourceToJSON);
  expect(before.html).toContain("data-vid");
  await agent.lock(page.sourceDocId);
  const replaced = await createWireframeProposal(harness.db, agent, {
    ...input,
    mode: "replace",
    proposalId: result.proposalId,
    pages: [{ ...input.pages[0]!, css: "p{}" }],
  });
  expect(replaced).toMatchObject({ proposalId: result.proposalId, pages: result.pages });
  expect(agent.heldLocks()).toContain(page.sourceDocId);
  expect(await agent.read(page.sourceDocId, pageSourceToJSON)).toMatchObject({
    html: before.html,
    css: "p{}",
  });
  expect((await agent.project()).pages.get(id)?.origin?.detached).toBe(false);

  // A manual flow pointing at an element the replacement drops blocks the replace unless forced.
  const vid = Vid.parse(/data-vid="([^"]+)"/.exec(before.html)![1]);
  const [frameId] = result.pages[0]!.frameIds;
  await agent.transact(agent.rootDocId, (doc) => {
    createFlow(
      projectDoc(doc),
      board,
      { from: { frameId: frameId!, vid }, to: { frameId: frameId! } },
      "agent",
    );
  });
  const dropping = {
    ...input,
    mode: "replace" as const,
    proposalId: result.proposalId,
    pages: [{ screenKey: "main", html: "<section>Other</section>", css: "" }],
  };
  await expect(createWireframeProposal(harness.db, agent, dropping)).rejects.toBeInstanceOf(
    OrphanedRefsError,
  );
  await expect(
    createWireframeProposal(harness.db, agent, { ...dropping, force: true }),
  ).resolves.toMatchObject({ proposalId: result.proposalId });
});
