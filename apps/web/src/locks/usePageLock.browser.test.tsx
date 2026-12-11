import { addPage, DocId, PageId, projectDoc } from "@virta/schema";
import { useEffect, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { createSubdocPool } from "../collab/subdoc-pool";
import { SubdocPoolContext } from "../collab/usePageSource";
import { fakeCollab, projectFixture } from "../test/fake-collab";
import { fakeApi, jsonResponse, type FakeCall } from "../test/fake-fetch";
import { createLockApi } from "./lock-api";
import { createPageLocks } from "./page-locks";
import { PageLocksContext, usePageLock, usePageSourceDocId } from "./usePageLock";

const PROJECT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const SOURCE = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const PATH = `/projects/${PROJECT}/locks/${SOURCE}`;
const ME = "11111111-1111-4111-8111-111111111111";
const GRANT = {
  actorId: ME,
  actorKind: "user",
  actorName: "Gabry",
  since: "2026-10-06T10:00:00.000Z",
  token: "secret",
};

function Probe({ active }: { active: boolean }) {
  const lock = usePageLock(SOURCE, active);
  return <output aria-label="lock">{`${lock.status}|${lock.holdsLock}|${lock.canWrite}`}</output>;
}

/** Shows the lock and hands out the `canWriteNow` of the render that shows it held. */
function NowProbe({ onHeld }: { onHeld: (canWriteNow: () => boolean) => void }) {
  const lock = usePageLock(SOURCE, true);
  const { status, canWriteNow } = lock;
  useEffect(() => {
    if (status === "held") onHeld(canWriteNow);
  }, [status, canWriteNow, onHeld]);
  return <output aria-label="lock">{status}</output>;
}

function SourceProbe({ pageId }: { pageId: PageId }) {
  return <output aria-label="source">{usePageSourceDocId(pageId) ?? "none"}</output>;
}

function setup() {
  const { client, calls } = fakeApi({
    [`POST ${PATH}`]: jsonResponse(GRANT),
    [`POST ${PATH}/heartbeat`]: jsonResponse(GRANT),
    [`DELETE ${PATH}`]: jsonResponse({ released: true }),
  });
  const collab = fakeCollab(projectFixture(), { status: "synced" });
  const connection = collab.connect();
  const pool = createSubdocPool(connection.openSubdoc, { graceMs: 100 });
  const locks = createPageLocks({ api: createLockApi(client, PROJECT), selfId: ME });
  locks.start();
  const project = projectDoc(connection.doc);
  const wrap = (children: ReactNode) => (
    <SubdocPoolContext value={pool}>
      <PageLocksContext value={{ locks, project }}>{children}</PageLocksContext>
    </SubdocPoolContext>
  );
  const routes = (call: FakeCall) => `${call.method} ${call.url.replace(PATH, "")}`;
  return { calls, collab, project, locks, wrap, routes };
}

/** Lets fetches and renders finish (real timeout; only intervals are ever faked). */
const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

afterEach(() => {
  vi.useRealTimers();
});

describe("usePageLock", () => {
  it("acquires while active, beats every 20 s and releases on unmount", async () => {
    // Only intervals are faked, so the heartbeat is driven by the test while rendering, fetches
    // and the settle pause keep real timeouts. No polling assertion runs while faked: they would
    // advance the fake clock themselves.
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const { calls, wrap, routes, locks } = setup();
    const screen = await render(wrap(<Probe active />));
    await settle();
    expect(screen.getByLabelText("lock").element()).toHaveTextContent("held|true|true");
    expect(calls.map(routes)).toEqual(["POST "]);

    vi.advanceTimersByTime(19_999);
    await settle();
    expect(calls.map(routes)).toEqual(["POST "]);
    vi.advanceTimersByTime(1);
    await settle();
    expect(calls.map(routes)).toEqual(["POST ", "POST /heartbeat"]);
    expect(calls[1]?.body).toEqual({ token: "secret" });
    vi.advanceTimersByTime(20_000);
    await settle();
    expect(calls.map(routes)).toEqual(["POST ", "POST /heartbeat", "POST /heartbeat"]);

    await screen.unmount();
    await settle();
    expect(calls.map(routes)).toEqual(["POST ", "POST /heartbeat", "POST /heartbeat", "DELETE "]);
    expect(calls[3]?.body).toEqual({ token: "secret" });
    vi.advanceTimersByTime(60_000);
    await settle();
    expect(calls).toHaveLength(4);
    locks.stop();
  });

  it("releases when the consumer becomes inactive (deselect, exit edit mode)", async () => {
    const { calls, wrap, routes, locks } = setup();
    const screen = await render(wrap(<Probe active />));
    await expect.element(screen.getByLabelText("lock")).toHaveTextContent("held|true|true");
    await screen.rerender(wrap(<Probe active={false} />));
    await expect.element(screen.getByLabelText("lock")).toHaveTextContent("idle|false|false");
    await vi.waitFor(() => {
      expect(calls.map(routes)).toEqual(["POST ", "DELETE "]);
    });
    locks.stop();
  });

  it("can write only with the lock and a writable source connection", async () => {
    const { collab, wrap, locks } = setup();
    const screen = await render(wrap(<Probe active />));
    await expect.element(screen.getByLabelText("lock")).toHaveTextContent("held|true|true");

    // The collab server has not switched the connection yet (or switched it back).
    collab.setSubdoc(SOURCE, { readOnly: true });
    await expect.element(screen.getByLabelText("lock")).toHaveTextContent("held|true|false");
    collab.setSubdoc(SOURCE, { readOnly: false });
    await expect.element(screen.getByLabelText("lock")).toHaveTextContent("held|true|true");
    locks.stop();
  });

  it("reads the lock when a write is attempted, not when it rendered", async () => {
    const { wrap, locks } = setup();
    const held: (() => boolean)[] = [];
    const onHeld = (canWriteNow: () => boolean) => {
      held.push(canWriteNow);
    };
    const screen = await render(wrap(<NowProbe onHeld={onHeld} />));
    await expect.element(screen.getByLabelText("lock")).toHaveTextContent("held");
    const rendered = held[0];
    expect(rendered?.()).toBe(true);
    // The lock goes (here: the tab stops its locks); a click handler of the earlier render runs.
    locks.stop();
    expect(rendered?.()).toBe(false);
  });

  it("resolves a page to its source document", async () => {
    const { project, wrap, locks } = setup();
    const pageId = PageId.parse("page00000001");
    const screen = await render(wrap(<SourceProbe pageId={pageId} />));
    await expect.element(screen.getByLabelText("source")).toHaveTextContent("none");
    addPage(
      project,
      {
        id: pageId,
        name: "Pricing",
        kind: "screen",
        sourceDocId: DocId.parse(SOURCE),
        meta: { tags: [] },
        attachments: [],
        datasets: {},
        deterministic: false,
      },
      "user",
    );
    await expect.element(screen.getByLabelText("source")).toHaveTextContent(SOURCE);
    locks.stop();
  });
});
