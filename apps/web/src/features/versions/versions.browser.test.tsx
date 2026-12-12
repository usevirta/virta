import { addPage, createPageSourceDoc } from "@virta/schema";
import { frame, projectWith } from "@virta/schema/ops/test-utils";
import { expect, it, vi } from "vitest";
import { page as browserPage } from "vitest/browser";
import { render } from "vitest-browser-react";
import * as Y from "yjs";
import { ApiProvider } from "../../app/api-context";
import { FRAME, PAGE, PROJECT_DOC, SOURCE } from "../../canvas/frame/frame-test-utils";
import { fakeApi, jsonResponse } from "../../test/fake-fetch";
import { HistoryPanel } from "./HistoryPanel";
import { SaveVersionDialog } from "./SaveVersionDialog";
import { SnapshotBoard } from "./VersionPreview";
import type { FrameEnv } from "../../canvas/frame/frame-env";

vi.mock("../../canvas/frame/frame-env", () => {
  const env: FrameEnv = { compose: ({ source }) => source.html };
  return { useFrameEnv: (wanted: boolean) => (wanted ? env : null) };
});

it("renders captured page content in an inert board after live source edits", async () => {
  const project = projectWith([frame(FRAME, { pageId: PAGE })]);
  addPage(
    project,
    {
      id: PAGE,
      name: "Page",
      sourceDocId: SOURCE,
      meta: { tags: [] },
      attachments: [],
      datasets: {},
      kind: "screen",
      deterministic: false,
    },
    "system",
  );
  const page = createPageSourceDoc({ html: "<p>At review</p>" }, "system");
  const encode = (doc: Y.Doc) =>
    btoa(Array.from(Y.encodeStateAsUpdate(doc), (b) => String.fromCharCode(b)).join(""));
  const state = {
    root: { id: PROJECT_DOC, state: encode(project.doc) },
    sources: { [SOURCE]: encode(page) },
  };
  page.getText("html").insert(0, "Later edit");
  await render(<SnapshotBoard state={state} />);
  const iframe = () => document.querySelector("iframe");
  await expect.poll(() => iframe()?.srcdoc).toContain("At review");
  expect(iframe()?.srcdoc).not.toContain("Later edit");
  expect(iframe()?.closest("[inert]")).not.toBeNull();
  expect(document.querySelector('[role="toolbar"],[contenteditable=true]')).toBeNull();
});

it("lets viewers filter and preview history without offering management actions", async () => {
  const path = "/projects/" + PROJECT_DOC + "/versions";
  const version = {
    id: SOURCE,
    kind: "named",
    name: "Review",
    description: "Copy pass",
    author: "Editor",
    createdAt: "2026-10-10T12:00:00.000Z",
  };
  const api = fakeApi({
    ["GET " + path]: (call) =>
      jsonResponse({
        items: call.search?.includes("kind=named")
          ? [version]
          : [version, { ...version, id: PROJECT_DOC, kind: "auto", name: null }],
        nextCursor: null,
      }),
  });
  const preview = vi.fn();
  const screen = await render(
    <ApiProvider client={api.client}>
      <HistoryPanel
        mode="focus"
        placement="drawer"
        close={() => {}}
        params={{ projectId: PROJECT_DOC, editable: false, synced: true, preview }}
      />
    </ApiProvider>,
  );
  await expect.element(screen.getByText("Automatic version")).toBeVisible();
  await screen.getByRole("radio", { name: "Named" }).click();
  await expect.element(screen.getByText("Automatic version")).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Preview" }).click();
  expect(preview).toHaveBeenCalledWith(SOURCE, "Review");
  await expect
    .element(screen.getByRole("button", { name: "Save version" }))
    .not.toBeInTheDocument();
});

it("saves a named version with the entered description", async () => {
  const path = "/projects/" + PROJECT_DOC + "/versions",
    onSaved = vi.fn();
  const api = fakeApi({ ["POST " + path]: jsonResponse({ id: SOURCE }, { status: 201 }) });
  await render(
    <ApiProvider client={api.client}>
      <SaveVersionDialog path={path} onClose={() => {}} onSaved={onSaved} />
    </ApiProvider>,
  );
  const dialog = browserPage.getByRole("dialog", { name: "Save version" });
  await dialog.getByLabelText("Version name").fill("  Review  ");
  await dialog.getByLabelText("Description (optional)").fill("Ready for review");
  await dialog.getByRole("button", { name: "Save version" }).click();
  await expect.poll(() => onSaved.mock.calls.length).toBe(1);
  expect(api.calls).toMatchObject([
    { method: "POST", body: { name: "Review", description: "Ready for review" } },
  ]);
});
