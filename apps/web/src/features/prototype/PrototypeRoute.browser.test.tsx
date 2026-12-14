import { addPage, NodeId } from "@virta/schema";
import { createStartingPoint } from "@virta/schema/ops";
import { BOARD, frame, projectWith } from "@virta/schema/ops/test-utils";
import { afterEach, beforeEach, expect, inject, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import {
  FRAME,
  PAGE,
  SOURCE,
  PROJECT_DOC,
  inlineRuntimeDocument,
} from "../../canvas/frame/frame-test-utils";
import { fakeCollab } from "../../test/fake-collab";
import { errorResponse, jsonResponse } from "../../test/fake-fetch";
import { renderApp } from "../../test/render-app";
import type { FrameEnv } from "../../canvas/frame/frame-env";

const runtime = vi.hoisted(() => ({ code: "" }));
vi.mock("../../canvas/frame/frame-env", () => {
  const env: FrameEnv = { compose: (input) => inlineRuntimeDocument(runtime.code, input) };
  return { useFrameEnv: () => env };
});
runtime.code = inject("runtimeBundle");

beforeEach(async () => {
  const { innerWidth, innerHeight } = window;
  await page.viewport(1440, 900);
  return () => page.viewport(innerWidth, innerHeight);
});

afterEach(() => {
  localStorage.removeItem("virta.view.demo");
  vi.restoreAllMocks();
});

const user = {
  id: "member",
  email: "member@example.org",
  name: "Member",
  locale: "en",
  avatarAssetId: null,
};

async function openViewer(role: string) {
  const other = NodeId.parse("frame0000002");
  const project = projectWith([frame(FRAME), frame(other, { x: 800 })]);
  const first = createStartingPoint(project, BOARD, { frameId: FRAME, name: "Home" });
  const second = createStartingPoint(project, BOARD, { frameId: other, name: "Checkout" });
  addPage(
    project,
    {
      id: PAGE,
      name: "Welcome",
      sourceDocId: SOURCE,
      meta: { tags: [] },
      attachments: [],
      datasets: {},
      kind: "screen",
      deterministic: false,
    },
    "system",
  );
  const collab = fakeCollab(project.doc, { status: "synced", readOnly: true });
  const update = vi.fn();
  project.doc.on("update", update);
  const { calls, locations } = await renderApp(
    `/p/demo/proto/${BOARD}?frame=${other}&start=${second}&extra=discard`,
    {
      "GET /auth/me": jsonResponse(user),
      "GET /projects/demo": jsonResponse({
        id: "demo",
        workspaceId: "workspace",
        name: "Demo",
        slug: "demo",
        rootDocId: PROJECT_DOC,
        role,
        createdAt: "2026-10-02T10:00:00.000Z",
        archivedAt: null,
      }),
      "GET /workspaces/workspace/import-origins": jsonResponse({ origins: [] }),
      "GET /projects/demo/libraries/content": jsonResponse([]),
    },
    collab,
  );
  await expect.poll(() => collab.subdoc(SOURCE)).toBeDefined();
  return { calls, locations, update, first };
}

it("closes on desktop directly to the viewed board without revealing a frame", async () => {
  const { locations } = await openViewer("viewer");
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expect.poll(() => locations[1]).toBe(`/p/demo?board=${BOARD}`);
});

it("centers the current frame on the board after changing flows on a phone", async () => {
  await page.viewport(390, 844);
  localStorage.setItem(
    "virta.view.demo",
    JSON.stringify({
      boardId: BOARD,
      cameras: { [BOARD]: { x: 1000, y: 1200, zoom: 2 } },
    }),
  );
  await openViewer("viewer");
  const checkout = document.querySelector(".pv-page iframe");
  await page.getByRole("button", { name: "Prototype controls" }).click();
  await page.getByRole("button", { name: "Flows" }).click();
  await page.getByRole("menuitemcheckbox", { name: "Home" }).click();
  await expect.poll(() => checkout?.isConnected).toBe(false);
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));

  const home = () => document.querySelector(`[data-node-id="${FRAME}"]`)?.getBoundingClientRect();
  await expect.poll(() => home()?.width).toBeCloseTo(390 - 2 * 72, 1);
  expect(home()?.left).toBeCloseTo(72, 1);
  expect(document.querySelector(".sel-box")).toBeNull();
});

it.each(["viewer", "guest-view"])(
  "opens a shared start for a %s and copies the newly selected start without writing",
  async (role) => {
    const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    const { calls, update, first } = await openViewer(role);
    expect(document.title).toBe("Demo");
    expect(document.head.querySelector('meta[name="apple-mobile-web-app-capable"]')).toBeNull();
    expect(document.querySelector(".pv-page iframe")?.getAttribute("title")).toBe("Welcome");
    const starts = page.getByRole("button", { name: "Flows" });
    await starts.click();
    await expect
      .element(page.getByRole("menuitemcheckbox", { name: "Checkout" }))
      .toHaveAttribute("aria-checked", "true");
    await userEvent.keyboard("{Escape}");
    await expect.element(starts).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}{Home}{Enter}");
    await page.getByRole("button", { name: "Share", exact: true }).click();
    await expect
      .poll(() => write.mock.calls[0]?.[0])
      .toBe(`${location.origin}/p/demo/proto/${BOARD}?frame=${FRAME}&start=${first}`);
    expect(calls.every((call) => call.method === "GET")).toBe(true);
    expect(update).not.toHaveBeenCalled();
  },
);

it("reports forbidden without opening collaboration for a non-member", async () => {
  const collab = fakeCollab(projectWith([frame(FRAME)]).doc);
  await renderApp(
    `/p/demo/proto/${BOARD}?frame=${FRAME}`,
    {
      "GET /auth/me": jsonResponse(user),
      "GET /projects/demo": errorResponse(403, "forbidden"),
    },
    collab,
  );
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent("You don't have permission to do this.");
  expect(collab.opened()).toBe(0);
  expect(document.querySelector(".pv-page")).toBeNull();
});
