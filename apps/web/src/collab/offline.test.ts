import { addPage, DocId, NodeId, PageId, createPageSourceDoc, pageSourceDoc } from "@virta/schema";
import { emptyProject } from "@virta/schema/ops/test-utils";
import { expect, it, vi } from "vitest";
import * as Y from "yjs";
import { ApiError } from "../app/api-client";
import { trackPageEdits } from "../features/wireframe/detach-tracking";
import { createPageLock } from "../locks/page-lock";
import { clearOffline, draftStore, offlineStore } from "./offline";
import { INITIAL_SNAPSHOT, type CollabSnapshot } from "./provider";
import { sourceReplica } from "./source-replica";
import type { LockApi } from "../locks/lock-api";
import type { PageLocks } from "../locks/page-locks";

function setup(locks?: Pick<PageLocks, "retain" | "recheck">) {
  let state: CollabSnapshot = { ...INITIAL_SNAPSHOT, status: "synced", openable: true };
  let notify = () => {};
  const doc = createPageSourceDoc({ html: "start" }, "system");
  const sendUpdate = vi.fn<(update: Uint8Array) => void>();
  const drafts = draftStore();
  const local = sourceReplica(
    "page",
    {
      doc,
      sendUpdate,
      resetRejection: vi.fn(),
      destroy: vi.fn(),
      getSnapshot: () => state,
      subscribe(listener) {
        notify = listener;
        return vi.fn();
      },
    },
    drafts,
    undefined,
    locks,
  );
  function set(patch: Partial<CollabSnapshot>) {
    state = { ...state, ...patch };
    notify();
  }
  set({ status: "offline" });
  pageSourceDoc(local.doc).replace("html", "mine", "user");
  return { doc, local, sendUpdate, drafts, set };
}

it("holds offline edits until a writable sync and waits for echo and durable save", () => {
  const { doc, local, set, sendUpdate, drafts } = setup();
  set({ status: "connecting" });
  expect(sendUpdate).not.toHaveBeenCalled();
  expect(pageSourceDoc(doc).get("html")).toBe("start");
  set({ status: "syncing" });
  set({ status: "synced" });
  expect(sendUpdate).toHaveBeenCalledTimes(1);
  expect(local.getSnapshot().pendingLocal).toBe(true);
  Y.applyUpdate(doc, sendUpdate.mock.calls[0]![0]);
  expect(pageSourceDoc(doc).get("html")).toBe("mine");
  expect(local.getSnapshot().pendingLocal).toBe(false);
  expect(drafts.getSnapshot()).toEqual([]);
});

it.each(["rewrite", "deletion"])("isolates an offline version after %s", (reason) => {
  const { doc, local, set, sendUpdate, drafts } = setup();
  if (reason === "rewrite") pageSourceDoc(doc).replace("html", "theirs", "user");
  if (reason === "deletion") pageSourceDoc(doc).replace("html", "", "user");
  set({ status: "synced" });
  expect(sendUpdate).not.toHaveBeenCalled();
  expect(pageSourceDoc(local.doc).get("html")).toBe(pageSourceDoc(doc).get("html"));
  const branch = new Y.Doc();
  Y.applyUpdate(branch, drafts.getSnapshot()[0]!.update);
  expect(pageSourceDoc(branch).get("html")).toBe("mine");
  set({ readOnly: false });
  expect(sendUpdate).not.toHaveBeenCalled();
});

it("retains a rejected edit if a lease moves in flight", () => {
  const { doc, local, set, drafts } = setup();
  set({ status: "syncing" });
  pageSourceDoc(doc).replace("html", "other writer", "user");
  set({ rejected: true, readOnly: true });
  expect(drafts.getSnapshot()).toHaveLength(1);
  expect(pageSourceDoc(local.doc).get("html")).toBe("other writer");
  const branch = new Y.Doc();
  Y.applyUpdate(branch, drafts.getSnapshot()[0]!.update);
  expect(pageSourceDoc(branch).get("html")).toBe("mine");
});

it.each(["held", "locked", "denied"])(
  "waits for the reconnect lease decision: %s",
  async (decision) => {
    const api: LockApi = {
      acquire: () => {
        if (decision === "locked") return Promise.reject(new ApiError("locked", 423, "Locked"));
        if (decision === "denied") return Promise.reject(new ApiError("forbidden", 403, "Denied"));
        return Promise.resolve({
          actorId: "alice",
          actorName: "Alice",
          actorKind: "user",
          token: "lease",
          since: "2026-10-06T10:00:00.000Z",
        });
      },
      heartbeat: vi.fn(),
      release: async () => {},
      releaseOnUnload: vi.fn(),
      holder: () => Promise.resolve(null),
      list: () => Promise.resolve([]),
    };
    const lock = createPageLock({ api, objectId: "page", selfId: "alice" });
    const { local, doc, set, sendUpdate, drafts } = setup({
      retain: () => ({ lock, release: lock.retain() }),
      recheck: lock.recheck,
    });
    set({ status: "synced", readOnly: true });
    expect(lock.getSnapshot().status).toBe("acquiring");
    expect(drafts.getSnapshot()).toHaveLength(0);
    expect(pageSourceDoc(local.doc).get("html")).toBe("mine");
    expect(sendUpdate).not.toHaveBeenCalled();
    await Promise.resolve();
    if (decision === "held") {
      expect(sendUpdate).not.toHaveBeenCalled();
      set({ readOnly: false });
      expect(sendUpdate).toHaveBeenCalledTimes(1);
      Y.applyUpdate(doc, sendUpdate.mock.calls[0]![0]);
      expect(drafts.getSnapshot()).toHaveLength(0);
    } else {
      expect(drafts.getSnapshot()).toHaveLength(1);
      expect(pageSourceDoc(local.doc).get("html")).toBe("start");
      expect(sendUpdate).not.toHaveBeenCalled();
    }
    expect(lock.unused()).toBe(true);
    local.destroy();
    lock.dispose();
  },
);

it("does not flush a queued save on teardown after clearing the account", async () => {
  const cache = offlineStore("alice", "project", vi.fn());
  vi.spyOn(cache, "load").mockResolvedValue(undefined);
  const save = vi.spyOn(cache, "save").mockImplementation(() => {});
  const local = sourceReplica(
    "page",
    {
      doc: new Y.Doc(),
      sendUpdate: vi.fn(),
      resetRejection: vi.fn(),
      destroy: vi.fn(),
      subscribe: () => () => {},
      getSnapshot: () => ({ ...INITIAL_SNAPSHOT, status: "synced", openable: true }),
    },
    draftStore(),
    cache,
  );
  await vi.waitFor(() => expect(save).toHaveBeenCalled());
  save.mockClear();
  pageSourceDoc(local.doc).replace("html", "mine", "user");
  const cleared = clearOffline("alice");
  local.destroy();
  await cleared;
  expect(save).not.toHaveBeenCalled();
});

it("tracks edits on the replacement replica after rejection", () => {
  const project = emptyProject();
  const id = DocId.parse(crypto.randomUUID());
  const page = addPage(
    project,
    {
      id: PageId.parse("page00000001"),
      sourceDocId: id,
      name: "Home",
      meta: { tags: [] },
      attachments: [],
      datasets: {},
      kind: "screen",
      deterministic: true,
      origin: {
        wireframeSectionId: NodeId.parse("section00001"),
        proposalId: "first",
        screenKey: "home",
        generatedAt: new Date().toISOString(),
        detached: false,
      },
    },
    "system",
  );
  const detached = () => project.pages.at(page.id)?.get("origin")?.detached;
  const { local, set } = setup();
  const tracked = trackPageEdits(project, () => local)(id);
  const old = tracked.doc;
  set({ status: "synced", rejected: true });
  expect(tracked.doc).not.toBe(old);
  expect(detached()).toBe(false);
  set({ rejected: false });
  pageSourceDoc(tracked.doc).replace("css", "body{}", "user");
  expect(detached()).toBe(true);
  tracked.destroy();
});
