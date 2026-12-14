import { Anchor, Vid } from "@virta/schema";
import { BOARD } from "@virta/schema/ops/test-utils";
import { useState } from "react";
import { beforeEach, expect, inject, it, vi } from "vitest";
import { page } from "vitest/browser";
import { ApiProvider } from "../../app/api-context";
import { createCameraStore } from "../../canvas/camera";
import { CameraContext } from "../../canvas/camera-hooks";
import {
  FRAME,
  inlineRuntimeDocument,
  renderFrame,
  SOURCE,
} from "../../canvas/frame/frame-test-utils";
import { createPrototypeStore, PrototypeContext } from "../../canvas/prototype/prototype-store";
import { fakeApi, jsonResponse } from "../../test/fake-fetch";
import { ToastProvider } from "../../ui";
import { CommentFrames, useCommentMode, type ThreadSummary } from "../comments/CommentMode";
import { CommentPins } from "../comments/CommentPins";
import { ShareNavigation } from "../share/share-navigation";
import { PrototypeViewer } from "./PrototypeViewer";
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

async function enter(role: "guest-view" | "guest-comment") {
  const projectId = crypto.randomUUID();
  const self = crypto.randomUUID();
  const path = "/projects/" + projectId + "/threads";
  const seed: ThreadSummary = {
    id: crypto.randomUUID(),
    creatorName: "Ada",
    authorKind: "user",
    unread: false,
    status: "open",
    count: 1,
    anchor: {
      kind: "element",
      boardId: BOARD,
      frameId: FRAME,
      vid: Vid.parse("button01"),
      rx: 0.9,
      ry: 0.5,
      fallback: { x: 1, y: 1 },
    },
  };
  const threads = [
    seed,
    {
      ...seed,
      id: crypto.randomUUID(),
      creatorName: "Outside",
      anchor: Anchor.parse({ kind: "board", boardId: BOARD, x: 50, y: 50 }),
    },
  ];
  const id = crypto.randomUUID();
  const detail = jsonResponse({
    people: [{ id: self, name: "Sam" }],
    comments: [
      {
        id: crypto.randomUUID(),
        authorId: self,
        guest: true,
        authorKind: "user",
        createdAt: new Date().toISOString(),
        editedAt: null,
        body: { nodes: [{ type: "text", text: "A note" }] },
        reactions: [],
      },
    ],
  });
  const { client, calls } = fakeApi({
    ["GET " + path]: () => jsonResponse(threads),
    ["GET " + path + "/people"]: jsonResponse([]),
    ["POST " + path]: ({ body }) => {
      const anchor = Anchor.parse((body as { anchor: unknown }).anchor);
      threads.push({ ...seed, id, creatorName: "Guest", anchor });
      return jsonResponse({ id });
    },
    ["GET " + path + "/" + seed.id]: detail,
    ["GET " + path + "/" + id]: detail,
    ["PUT " + path + "/" + id + "/read"]: new Response(null, { status: 204 }),
    ["PUT " + path + "/" + seed.id + "/read"]: new Response(null, { status: 204 }),
  });
  const camera = createCameraStore({ x: 0, y: 0, zoom: 1 });
  camera.setViewport({ width: 1000, height: 800 });
  const store = createPrototypeStore();
  const view = await renderFrame({}, (project, nodes) => {
    function Board() {
      const mode = useCommentMode(project, projectId, null, false);
      return (
        <CameraContext value={camera}>
          <CommentFrames value={mode.context}>
            <PrototypeContext value={store}>{nodes}</PrototypeContext>
          </CommentFrames>
          <CommentPins project={project} boardId={BOARD} mode={mode} store={store} writable />
        </CameraContext>
      );
    }
    function Shared() {
      const [viewing, setViewing] = useState(true);
      return viewing ? (
        <PrototypeViewer
          project={project}
          projectId={projectId}
          boardId={BOARD}
          session={{ role, self, events: null }}
          close={() => setViewing(false)}
        />
      ) : (
        <Board />
      );
    }
    return (
      <ApiProvider client={client}>
        <ShareNavigation value={vi.fn()}>
          <ToastProvider>
            <Shared />
          </ToastProvider>
        </ShareNavigation>
      </ApiProvider>
    );
  });
  await expect.poll(() => view.collab.subdoc(SOURCE)).toBeDefined();
  const html = (top: number) =>
    `<button data-vid="button01" style="position:absolute;left:40px;top:${top}px;width:200px;height:80px">Go</button>`;
  view.write({ html: html(60) });
  const pin = page.getByRole("button", { name: /^Open comment by Ada( · #\d+)?$/ });
  await expect.element(pin).toBeVisible();
  const iframe = document.querySelector<HTMLIFrameElement>(".pv-page iframe")!;
  const surface = () => iframe.getBoundingClientRect();
  const scale = () => surface().width / iframe.offsetWidth;
  await expect
    .poll(() => Math.round((pin.element().getBoundingClientRect().left - surface().left) / scale()))
    .toBe(220);
  return { ...view, calls, pin, scale, html };
}

it("lets a comment guest pin a non-hotspot and follows the same element on the board", async () => {
  const { calls, screen, scale, write, html } = await enter("guest-comment");
  await page.getByRole("button", { name: "Comment", exact: true }).click();
  await page
    .getByRole("button", { name: "New comment", exact: true })
    .click({ position: { x: 80 * scale(), y: 100 * scale() } });
  await page.getByRole("textbox").fill("A note");
  await page.getByRole("button", { name: "Send" }).click();
  await expect
    .poll(() => calls.find((c) => c.method === "POST")?.body)
    .toMatchObject({
      anchor: { kind: "element", frameId: FRAME, boardId: BOARD, vid: "button01" },
    });
  const guest = page.getByRole("button", { name: /^Open comment by Guest( · #\d+)?$/ });
  await expect.element(guest).toBeVisible();
  await page.getByRole("button", { name: "Close", exact: true }).first().click();
  await expect.poll(() => document.querySelector(".pv")).toBeNull();
  write({ html: html(130) });
  await expect
    .poll(() => Math.round(parseFloat((guest.element() as HTMLElement).style.top)))
    .toBeCloseTo(230, -1);
  await screen.unmount();
});

it("limits a view guest to reading current frame threads", async () => {
  const { pin, screen, calls } = await enter("guest-view");
  await expect
    .element(page.getByRole("button", { name: "Comment", exact: true }))
    .not.toBeInTheDocument();
  expect(document.querySelectorAll(".cm-pin")).toHaveLength(1);
  await pin.click();
  await expect.element(page.getByText("A note")).toBeVisible();
  await expect.element(page.getByText("Guest", { exact: true })).toBeVisible();
  await expect.element(page.getByRole("textbox")).not.toBeInTheDocument();
  expect(calls.some((c) => c.method === "POST" || c.url.endsWith("/people"))).toBe(false);
  await screen.unmount();
});
