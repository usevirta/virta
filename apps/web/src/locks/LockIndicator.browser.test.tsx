import { projectDoc } from "@virta/schema";
import { describe, expect, it } from "vitest";
import { render } from "vitest-browser-react";
import { createSubdocPool } from "../collab/subdoc-pool";
import { SubdocPoolContext } from "../collab/usePageSource";
import { fakeCollab, projectFixture } from "../test/fake-collab";
import { fakeApi, jsonResponse } from "../test/fake-fetch";
import { createLockApi } from "./lock-api";
import { LockIndicator } from "./LockIndicator";
import { createPageLocks } from "./page-locks";
import { PageLocksContext, usePageLock } from "./usePageLock";
import type { LockHolderInfo } from "./holder";

const PROJECT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const SOURCE = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const PATH = `/projects/${PROJECT}/locks/${SOURCE}`;
const SINCE = "2026-10-06T10:00:00.000Z";

/** What edit mode will do: take the lock and show who has it when someone else does. */
function EditModeProbe() {
  const lock = usePageLock(SOURCE, true);
  return (
    <>
      <LockIndicator holder={lock.lockedBy} variant="banner" />
      <LockIndicator holder={lock.lockedBy} variant="badge" />
    </>
  );
}

async function renderLocked(holder: Record<string, unknown> | null) {
  const { client } = fakeApi({
    [`POST ${PATH}`]: jsonResponse(
      {
        error: { code: "locked", message: "Locked", details: { holder: "Maya Lin", since: SINCE } },
      },
      { status: 423 },
    ),
    [`GET ${PATH}`]: jsonResponse({ holder }),
  });
  const collab = fakeCollab(projectFixture(), { status: "synced" });
  const connection = collab.connect();
  const locks = createPageLocks({ api: createLockApi(client, PROJECT), selfId: "me" });
  locks.start();
  const screen = await render(
    <SubdocPoolContext value={createSubdocPool(connection.openSubdoc)}>
      <PageLocksContext value={{ locks, project: projectDoc(connection.doc) }}>
        <EditModeProbe />
      </PageLocksContext>
    </SubdocPoolContext>,
  );
  return { screen, locks };
}

describe("LockIndicator", () => {
  it("shows the holder name when acquire returns locked", async () => {
    const { screen, locks } = await renderLocked(null);
    const banner = screen.getByRole("status");
    await expect
      .element(banner.getByText(/is editing/))
      .toHaveTextContent("Maya Lin is editing · view only");
    await expect
      .element(screen.getByRole("img", { name: "Maya Lin holds the lock" }))
      .toHaveTextContent("Maya Lin");
    expect(banner.element().querySelector(".v-avatar")).toHaveTextContent("ML");
    locks.stop();
  });

  it("uses the agent hexagon when an agent holds the lock", async () => {
    const { screen, locks } = await renderLocked({
      actorId: "agent-token-1",
      actorKind: "agent",
      actorName: "Desk Agent · Maya",
      since: SINCE,
    });
    await expect
      .element(screen.getByRole("status").getByText(/is editing/))
      .toHaveTextContent("Desk Agent · Maya is editing · view only");
    expect(document.querySelectorAll(".v-avatar--agent")).toHaveLength(2);
    locks.stop();
  });

  it("renders nothing without a holder", async () => {
    const holder: LockHolderInfo | null = null;
    const screen = await render(<LockIndicator holder={holder} variant="banner" />);
    expect(screen.container.childElementCount).toBe(0);
  });
});
