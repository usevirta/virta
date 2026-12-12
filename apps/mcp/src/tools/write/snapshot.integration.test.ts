import { NodeId, SnapshotId } from "@virta/schema";
import { replayRequest } from "@virta/schema/queues";
import { afterAll, beforeAll, expect, it } from "vitest";
import { z } from "zod";
import { startReadHarness, TOKENS, type ReadHarness } from "../../testing/read-harness";

let h: ReadHarness;
let missing = false;
beforeAll(async () => {
  h = await startReadHarness(8, (url, init) => {
    expect(z.string().parse(url)).toMatch(/\/agent-actions\/[\w-]+\/snapshot\.replay$/);
    expect(new Headers(init?.headers).get("authorization")).toMatch(/^Bearer [\w-]{43}$/);
    const input = replayRequest.parse(JSON.parse(z.string().parse(init?.body)));
    const failed = input.actions.findIndex(
      (a) => missing && JSON.stringify(a).includes("abcd1234"),
    );
    return Promise.resolve(
      Response.json({ repairs: [], failedActionIndex: failed < 0 ? null : failed }),
    );
  });
}, 120000);
afterAll(async () => {
  await h.close();
});

it("replays before writing, duplicates, repairs, reorders and confirms deletion", async () => {
  const client = await h.connect(TOKENS.editor);
  const { project: projectId, page: pageId, board: boardId, frames } = h.seeded;
  const call = async (name: string, args: Record<string, unknown>) =>
    (await client.callTool({ name, arguments: { projectId, ...args } })).structuredContent;
  const list = () => call("snapshot.list", { pageId });
  const input = {
    pageId,
    frameId: frames.left,
    name: "Menu",
    actions: [{ t: "click", target: { vid: "abcd1234" } }],
  };
  const { snapshotId, frameId } = z
    .object({ snapshotId: SnapshotId, frameId: NodeId })
    .parse(await call("snapshot.create", input));
  expect(frameId).not.toBe(frames.left);
  expect(await call("snapshot.update", { snapshotId, name: "Renamed", position: 0 })).toEqual({});
  expect(
    z.object({ snapshots: z.array(z.unknown()) }).parse(await list()).snapshots[0],
  ).toMatchObject({ id: snapshotId, name: "Renamed" });
  const show = { boardId, frameIds: [frames.left], snapshotId };
  const copy = z
    .object({ frameIds: z.tuple([NodeId]) })
    .parse(await call("snapshot.show", { ...show, duplicate: true }));
  expect(copy.frameIds[0]).not.toBe(frames.left);
  expect(
    await call("snapshot.show", { ...show, snapshotId: null, frameIds: copy.frameIds }),
  ).toEqual(copy);
  expect(await call("snapshot.show", show)).toEqual({ frameIds: show.frameIds });
  missing = true;
  const before = await list();
  expect(await call("snapshot.create", input)).toMatchObject({ code: "conflict", actionIndex: 0 });
  expect(await call("snapshot.update", { snapshotId, delete: true })).toMatchObject({
    code: "orphaned_refs",
    refs: expect.arrayContaining([frames.left, frameId]) as string[],
  });
  expect(await list()).toEqual(before);
  expect(
    await call("snapshot.repair", {
      snapshotId,
      frameId,
      fixes: [{ actionIndex: 0, vid: "abcd5678" }],
    }),
  ).toMatchObject({ actions: [{ target: { vid: "abcd5678" } }] });
  expect(await call("snapshot.update", { snapshotId, delete: true, frames: "default" })).toEqual(
    {},
  );
  expect(await call("snapshot.get", { snapshotId })).toMatchObject({ code: "not_found" });
});
