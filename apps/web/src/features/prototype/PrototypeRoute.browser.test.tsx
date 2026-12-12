import { addPage } from "@virta/schema";
import { BOARD, frame, projectWith } from "@virta/schema/ops/test-utils";
import { expect, inject, it, vi } from "vitest";
import {
  FRAME,
  PAGE,
  SOURCE,
  PROJECT_DOC,
  inlineRuntimeDocument,
} from "../../canvas/frame/frame-test-utils";
import { fakeCollab } from "../../test/fake-collab";
import { jsonResponse } from "../../test/fake-fetch";
import { renderApp } from "../../test/render-app";
import type { FrameEnv } from "../../canvas/frame/frame-env";

const runtime = vi.hoisted(() => ({ code: "" }));
vi.mock("../../canvas/frame/frame-env", () => {
  const env: FrameEnv = { compose: (input) => inlineRuntimeDocument(runtime.code, input) };
  return { useFrameEnv: () => env };
});
runtime.code = inject("runtimeBundle");

it("opens the viewer for a guest with view permission without writing the project", async () => {
  const project = projectWith([frame(FRAME)]);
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
  const { calls } = await renderApp(
    `/p/demo/proto/${BOARD}`,
    {
      "GET /auth/me": jsonResponse({
        id: "guest",
        email: "guest@example.org",
        name: "Guest",
        locale: "en",
        avatarAssetId: null,
      }),
      "GET /projects/demo": jsonResponse({
        id: "demo",
        workspaceId: "workspace",
        name: "Demo",
        slug: "demo",
        rootDocId: PROJECT_DOC,
        role: "guest-view",
        createdAt: "2026-10-02T10:00:00.000Z",
        archivedAt: null,
      }),
      "GET /workspaces/workspace/import-origins": jsonResponse({ origins: [] }),
      "GET /projects/demo/libraries/content": jsonResponse([]),
    },
    collab,
  );
  await expect.poll(() => collab.subdoc(SOURCE)).toBeDefined();
  expect(document.querySelector(".pv-page iframe")?.getAttribute("title")).toBe("Welcome");
  expect(calls.every((call) => call.method === "GET")).toBe(true);
  expect(update).not.toHaveBeenCalled();
});
