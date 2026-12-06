import {
  LOCK_REQUEST,
  LOCK_REQUEST_DECLINED,
  type Notification,
} from "@virta/schema/notifications";
import { describe, expect, it } from "vitest";
import { render } from "vitest-browser-react";
import { ApiProvider } from "../../app/api-context";
import { setLocale } from "../../i18n";
import { fakeApi, jsonResponse } from "../../test/fake-fetch";
import { ToastProvider } from "../../ui";
import { NotificationsBell } from "./NotificationsBell";
import { NotificationsPanel } from "./NotificationsPanel";
import { createNotificationsStore, NotificationsContext } from "./useNotifications";

const PROJECT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const PAGE = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const NOA = "22222222-2222-4222-8222-222222222222";
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const now = new Date().toISOString();

const request: Notification = {
  id: ID(1),
  kind: LOCK_REQUEST,
  payload: {
    projectId: PROJECT,
    objectId: PAGE,
    projectName: "Shop",
    pageName: "Checkout",
    requesterId: NOA,
    requesterName: "Noa Park",
    message: "Need to fix the pay button",
  },
  readAt: null,
  createdAt: now,
};
const declined: Notification = {
  id: ID(2),
  kind: LOCK_REQUEST_DECLINED,
  payload: {
    projectId: PROJECT,
    objectId: PAGE,
    projectName: "Shop",
    pageName: null,
    holderName: "Theo Ross",
  },
  readAt: "2026-01-01T10:00:00.000Z",
  createdAt: "2026-01-01T09:00:00.000Z",
};
const unknown: Notification = {
  id: ID(3),
  kind: "library.update",
  payload: { anything: true },
  readAt: null,
  createdAt: now,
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

const gone = () =>
  jsonResponse({ error: { code: "not_found", message: "No pending request" } }, { status: 404 });

async function renderPanel(items: Notification[], accept?: Response) {
  const unread = items.filter((n) => n.readAt === null).length;
  const { client, calls } = fakeApi({
    "GET /notifications": jsonResponse({ items, nextCursor: null, unread }),
    [`POST /projects/${PROJECT}/locks/${PAGE}/requests/${NOA}/accept`]:
      accept ??
      jsonResponse({
        holder: { actorId: NOA, actorKind: "user", actorName: "Noa Park", since: now },
      }),
    [`POST /notifications/${ID(1)}/read`]: jsonResponse({ ...request, readAt: now }),
    "POST /notifications/read-all": jsonResponse({ updated: unread }),
  });
  const store = createNotificationsStore({
    api: client,
    socketUrl: "ws://api.test/notifications/ws",
    WebSocket: FakeSocket as unknown as typeof WebSocket,
  });
  store.start();
  FakeSocket.last?.push({ type: "ready" });
  const screen = await render(
    <ApiProvider client={client}>
      <ToastProvider>
        <NotificationsContext value={store}>
          <NotificationsBell />
          <NotificationsPanel close={() => undefined} />
        </NotificationsContext>
      </ToastProvider>
    </ApiProvider>,
  );
  return { screen, calls, store };
}

describe("notifications", () => {
  it("shows the unread count on the bell and lists items by day with their renderers", async () => {
    const { screen } = await renderPanel([request, unknown, declined]);
    await expect
      .element(screen.getByRole("button", { name: "Notifications, 2 unread" }))
      .toBeVisible();
    await expect.element(screen.getByText("2 unread")).toBeVisible();
    const today = screen.getByRole("region", { name: "Today" });
    await expect
      .element(today.getByText(/is asking for control of/))
      .toHaveTextContent("Noa Park is asking for control of Checkout");
    await expect.element(today.getByText("Need to fix the pay button")).toBeVisible();
    await expect
      .element(screen.getByRole("region", { name: "Earlier" }).getByText(/declined/))
      .toHaveTextContent("Theo Ross declined your request for a page in Shop");
  });

  it("renders unknown kinds as a generic localized item", async () => {
    const { screen } = await renderPanel([unknown]);
    await expect.element(screen.getByText("You have a new notification")).toBeVisible();
    await setLocale("it");
    try {
      await expect.element(screen.getByText("Hai una nuova notifica")).toBeVisible();
    } finally {
      await setLocale("en");
    }
  });

  it("answers a control request from the list and marks it read", async () => {
    const { screen, calls } = await renderPanel([request]);
    await screen.getByRole("button", { name: "Grant control" }).click();
    await expect
      .poll(() => calls.map((c) => `${c.method} ${c.url}`))
      .toContain(`POST /projects/${PROJECT}/locks/${PAGE}/requests/${NOA}/accept`);
    await expect
      .poll(() => calls.map((c) => `${c.method} ${c.url}`))
      .toContain(`POST /notifications/${ID(1)}/read`);
    await expect.element(screen.getByText("Control of Checkout handed to Noa Park")).toBeVisible();
  });

  it("shows a request that can no longer be answered as expired, not as an error", async () => {
    const old: Notification = {
      ...request,
      id: ID(4),
      createdAt: new Date(Date.now() - 10 * 60_000).toISOString(),
    };
    const { screen } = await renderPanel([request, old], gone());
    // Past its TTL: no answer offered.
    await expect.element(screen.getByText("Expired")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Grant control" })).toBeVisible();
    await screen.getByRole("button", { name: "Grant control" }).click();
    await expect
      .element(screen.getByText("This request expired or the lock has moved on."))
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Grant control" }))
      .not.toBeInTheDocument();
    await expect.element(screen.getByText("Expired").nth(1)).toBeVisible();
    await expect
      .element(screen.getByText("This request can no longer be answered."))
      .not.toBeInTheDocument();
  });

  it("filters unread and marks everything read", async () => {
    const { screen, calls } = await renderPanel([request, declined]);
    await screen.getByRole("button", { name: /Unread/ }).click();
    await expect.element(screen.getByText(/declined your request/)).not.toBeInTheDocument();
    await screen.getByRole("button", { name: "Mark all read" }).click();
    await expect.element(screen.getByText("You are all caught up")).toBeVisible();
    expect(calls.map((c) => `${c.method} ${c.url}`)).toContain("POST /notifications/read-all");
    await expect.element(screen.getByRole("button", { name: "Notifications" })).toBeVisible();
  });
});
