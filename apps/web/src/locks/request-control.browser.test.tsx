import { projectDoc, type ProjectRole } from "@virta/schema";
import {
  LOCK_REQUEST,
  LOCK_REQUEST_DECLINED,
  type Notification,
} from "@virta/schema/notifications";
import { describe, expect, it } from "vitest";
import { render } from "vitest-browser-react";
import {
  createNotificationsStore,
  NotificationsContext,
} from "../features/notifications/useNotifications";
import { fakeCollab, projectFixture } from "../test/fake-collab";
import { fakeApi, jsonResponse } from "../test/fake-fetch";
import { ToastProvider } from "../ui";
import { createLockApi } from "./lock-api";
import { createLockRequestApi } from "./lock-requests-api";
import { LockBanner } from "./LockBanner";
import { createPageLocks } from "./page-locks";
import { LockRequestPrompts } from "./RequestControl";
import { PageLocksContext } from "./usePageLock";
import type { LockHolderInfo } from "./holder";

const PROJECT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const SOURCE = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const MAYA = "22222222-2222-4222-8222-222222222222";
const NOA = "33333333-3333-4333-8333-333333333333";
const PATH = `/projects/${PROJECT}/locks/${SOURCE}`;
const SINCE = "2026-10-06T10:00:00.000Z";
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const maya: LockHolderInfo = {
  name: "Maya Lin",
  since: SINCE,
  agent: false,
  actorId: MAYA,
  mine: false,
};

class FakeSocket {
  static last: FakeSocket | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  constructor() {
    FakeSocket.last = this;
  }
  push(message: unknown) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
  close() {}
}

const live = (notification: Partial<Notification> & Pick<Notification, "kind" | "payload">) => {
  FakeSocket.last?.push({
    type: "notification",
    notification: { id: ID(9), readAt: null, createdAt: SINCE, ...notification },
  });
};

async function renderLocks(role: ProjectRole, accept?: Response) {
  const { client, calls } = fakeApi({
    "GET /notifications": jsonResponse({ items: [], nextCursor: null, unread: 0 }),
    [`POST ${PATH}/requests`]: jsonResponse({
      holder: { actorId: MAYA, actorKind: "user", actorName: "Maya Lin", since: SINCE },
    }),
    [`POST ${PATH}/force-release`]: jsonResponse({ released: true, holder: null }),
    [`POST ${PATH}/requests/${NOA}/accept`]:
      accept ??
      jsonResponse({
        holder: { actorId: NOA, actorKind: "user", actorName: "Noa Park", since: SINCE },
      }),
    [`GET ${PATH}`]: jsonResponse({ holder: null }),
    [`GET /projects/${PROJECT}/locks`]: jsonResponse({ locks: [] }),
  });
  const notifications = createNotificationsStore({
    api: client,
    socketUrl: "ws://api.test/notifications/ws",
    WebSocket: FakeSocket as unknown as typeof WebSocket,
  });
  notifications.start();
  const locks = createPageLocks({ api: createLockApi(client, PROJECT), selfId: "me" });
  const project = projectDoc(fakeCollab(projectFixture(), { status: "synced" }).connect().doc);
  const screen = await render(
    <ToastProvider>
      <NotificationsContext value={notifications}>
        <PageLocksContext
          value={{ locks, project, requests: createLockRequestApi(client, PROJECT), role }}
        >
          <LockBanner holder={maya} objectId={SOURCE} pageName="Checkout" />
          <LockRequestPrompts projectId={PROJECT} />
        </PageLocksContext>
      </NotificationsContext>
    </ToastProvider>,
  );
  return { screen, calls };
}

const sent = (calls: { method: string; url: string }[]) => calls.map((c) => `${c.method} ${c.url}`);

describe("request control", () => {
  it("shows the banner with Request control, sends the request and shows the decline", async () => {
    const { screen, calls } = await renderLocks("editor");
    await expect
      .element(screen.getByRole("status").getByText(/is editing/))
      .toHaveTextContent("Maya Lin is editing · view only");
    await screen.getByRole("button", { name: "Request control" }).click();
    const dialog = screen.getByRole("dialog", { name: "Request control" });
    await expect.element(dialog.getByText("Checkout")).toBeVisible();
    // Editors do not see the admin action.
    await expect
      .element(dialog.getByRole("button", { name: "Force release…" }))
      .not.toBeInTheDocument();

    await dialog.getByLabelText("Message (optional)").fill("Pay button label");
    await dialog.getByRole("button", { name: "Send request" }).click();
    await expect.element(dialog.getByText(/Request sent to Maya Lin/)).toBeVisible();
    const request = calls.find((c) => c.url === `${PATH}/requests`);
    expect(request?.body).toEqual({ pageName: "Checkout", message: "Pay button label" });

    live({
      kind: LOCK_REQUEST_DECLINED,
      payload: {
        projectId: PROJECT,
        objectId: SOURCE,
        projectName: "Shop",
        pageName: "Checkout",
        holderName: "Maya Lin",
      },
    });
    await expect
      .element(dialog.getByText("Maya Lin declined. They are still working on this page."))
      .toBeVisible();
    expect(sent(calls)).not.toContain(`POST ${PATH}/force-release`);
  });

  it("offers force release to admins only after a confirmation", async () => {
    const { screen, calls } = await renderLocks("admin");
    await screen.getByRole("button", { name: "Request control" }).click();
    const dialog = screen.getByRole("dialog", { name: "Request control" });
    await dialog.getByRole("button", { name: "Force release…" }).click();
    expect(sent(calls)).not.toContain(`POST ${PATH}/force-release`);
    await dialog.getByRole("button", { name: "Release now" }).click();
    await expect
      .element(dialog.getByText("Nobody holds this page. You can take control right away."))
      .toBeVisible();
    expect(sent(calls)).toContain(`POST ${PATH}/force-release`);
  });

  it("prompts the holder with Grant and Decline and hands the lock over", async () => {
    const { screen, calls } = await renderLocks("editor");
    live({
      id: ID(5),
      kind: LOCK_REQUEST,
      payload: {
        projectId: PROJECT,
        objectId: SOURCE,
        projectName: "Shop",
        pageName: "Checkout",
        requesterId: NOA,
        requesterName: "Noa Park",
        message: null,
      },
    });
    const prompt = screen.getByRole("alertdialog", { name: "Control request" });
    await expect.element(prompt.getByText("Noa Park asks for control of Checkout")).toBeVisible();
    await prompt.getByRole("button", { name: "Grant" }).click();
    await expect.poll(() => sent(calls)).toContain(`POST ${PATH}/requests/${NOA}/accept`);
    await expect.element(screen.getByText("Control of Checkout handed to Noa Park")).toBeVisible();
    await expect.element(prompt).not.toBeInTheDocument();
  });

  it("tells the holder when the request expired before the answer", async () => {
    const moved = jsonResponse(
      { error: { code: "conflict", message: "The lock has moved on" } },
      { status: 409 },
    );
    const { screen } = await renderLocks("editor", moved);
    live({
      id: ID(6),
      kind: LOCK_REQUEST,
      payload: {
        projectId: PROJECT,
        objectId: SOURCE,
        projectName: "Shop",
        pageName: "Checkout",
        requesterId: NOA,
        requesterName: "Noa Park",
        message: null,
      },
    });
    const prompt = screen.getByRole("alertdialog", { name: "Control request" });
    await prompt.getByRole("button", { name: "Grant" }).click();
    await expect
      .element(screen.getByText("This request expired or the lock has moved on."))
      .toBeVisible();
    await expect.element(prompt).not.toBeInTheDocument();
  });

  it("does not offer Request control to viewers", async () => {
    const { screen } = await renderLocks("viewer");
    await expect.element(screen.getByRole("status")).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Request control" }))
      .not.toBeInTheDocument();
  });
});
