import { addPage, createPageSourceDoc } from "@virta/schema";
import { frame, projectWith } from "@virta/schema/ops/test-utils";
import { readUiPrefs } from "@virta/schema/ui-prefs";
import { expect, it, vi } from "vitest";
import { page as browserPage } from "vitest/browser";
import { render } from "vitest-browser-react";
import * as Y from "yjs";
import { ApiProvider } from "../../app/api-context";
import { FRAME, PAGE, PROJECT_DOC, SOURCE } from "../../canvas/frame/frame-test-utils";
import { errorResponse, fakeApi, jsonResponse } from "../../test/fake-fetch";
import { ToastProvider } from "../../ui";
import { AuthContext } from "../auth/auth-context";
import { HistoryContext, HistoryPanel } from "./HistoryPanel";
import { SaveVersionDialog } from "./SaveVersionDialog";
import { SnapshotBoard } from "./VersionPreview";
import type { FrameEnv } from "../../canvas/frame/frame-env";
import type { ReactNode } from "react";

const ME = {
  id: "user-maya",
  email: "maya@example.com",
  name: "Maya Lindqvist",
  locale: null,
  avatarAssetId: null,
  uiPrefs: readUiPrefs(null),
};

function SignedIn({ children }: { children: ReactNode }) {
  return (
    <AuthContext
      value={{
        state: { status: "authenticated", user: ME },
        reload: () => undefined,
        signOut: () => Promise.resolve(),
      }}
    >
      {children}
    </AuthContext>
  );
}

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
  const root = projectWith([]).doc;
  const api = fakeApi({
    ["GET " + path + "/" + SOURCE + "/state"]: jsonResponse({
      root: { id: PROJECT_DOC, state: btoa(String.fromCharCode(...Y.encodeStateAsUpdate(root))) },
      sources: {},
      differences: [
        { id: "a", name: "Pricing", kind: "page", change: "added" },
        { id: "b", name: "Header", kind: "component", change: "changed" },
        { id: "c", name: "Old page", kind: "page", change: "removed" },
      ],
    }),
    ["GET " + path]: (call) =>
      jsonResponse({
        items: call.search?.includes("kind=named")
          ? [version]
          : [version, { ...version, id: PROJECT_DOC, kind: "auto", name: null }],
        nextCursor: null,
      }),
  });
  const panel = (editable: boolean, synced: boolean) => (
    <SignedIn>
      <ApiProvider client={api.client}>
        <ToastProvider>
          <HistoryContext value={{ projectId: PROJECT_DOC, editable, synced }}>
            <HistoryPanel mode="focus" placement="drawer" close={() => {}} params={{}} />
          </HistoryContext>
        </ToastProvider>
      </ApiProvider>
    </SignedIn>
  );
  const screen = await render(panel(false, true));
  await expect.element(screen.getByText(/older than 30 days/)).toBeVisible();
  await expect.element(screen.getByText("Autosaving")).toBeVisible();
  await expect.element(screen.getByText("Auto version")).toBeVisible();
  await screen.getByRole("radio", { name: "Named" }).click();
  await expect.element(screen.getByText("Auto version")).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Preview" }).click();
  await expect.element(screen.getByText("Differences from current")).toBeVisible();
  for (const name of ["Added", "Pricing", "Changed", "Header", "Removed", "Old page"])
    await expect.element(screen.getByText(name, { exact: true })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Name this version" }))
    .not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: /Restore/ })).not.toBeInTheDocument();
  await screen.rerender(panel(true, false));
  await expect.element(screen.getByText("Autosaving")).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Restore this version" }).click();
  const dialog = browserPage.getByRole("dialog", { name: /^Restore .+\?$/ });
  await expect.element(dialog.getByRole("list", { name: "Restored" })).toBeVisible();
  await expect.element(dialog.getByRole("list", { name: "Kept as they are" })).toBeVisible();
  await expect.element(dialog.getByText(/History is never rewritten/)).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await screen.getByRole("button", { name: "Exit preview" }).click();
  await expect.element(screen.getByText("Differences from current")).not.toBeInTheDocument();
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

it("resets delete errors and polls a pending restore before showing success", async () => {
  const path = "/projects/" + PROJECT_DOC + "/versions",
    url = path + "/" + SOURCE + "/restore";
  let polls = 0;
  const api = fakeApi({
    ["GET " + path]: jsonResponse({
      items: [
        {
          id: SOURCE,
          name: "Draft",
          kind: "named",
          author: null,
          description: null,
          createdAt: "2026-10-10T12:00:00.000Z",
        },
      ],
      nextCursor: null,
    }),
    ["DELETE " + path + "/" + SOURCE]: errorResponse(409, "conflict"),
    ["POST " + url]: jsonResponse({ requestId: SOURCE }, { status: 202 }),
    ["GET " + url + "/" + SOURCE]: () =>
      jsonResponse(polls++ ? { status: "ok", safetyId: PROJECT_DOC } : { status: "pending" }),
  });
  const screen = await render(
    <SignedIn>
      <ApiProvider client={api.client}>
        <ToastProvider>
          <HistoryContext value={{ projectId: PROJECT_DOC, editable: true, synced: true }}>
            <HistoryPanel mode="classic" placement="drawer" close={() => {}} params={{}} />
          </HistoryContext>
        </ToastProvider>
      </ApiProvider>
    </SignedIn>,
  );
  const openDelete = async () => {
    await screen.getByRole("button", { name: "Manage Draft" }).click();
    await browserPage.getByRole("menuitem", { name: "Delete version" }).click();
  };
  await openDelete();
  const modal = browserPage.getByRole("dialog", { name: "Delete version" });
  await modal.getByRole("button", { name: "Delete version" }).click();
  await expect.element(modal.getByRole("alert")).toBeVisible();
  await modal.getByRole("button", { name: "Cancel" }).click();
  await openDelete();
  await expect.element(modal.getByRole("alert")).not.toBeInTheDocument();
  await modal.getByRole("button", { name: "Cancel" }).click();
  await screen.getByRole("button", { name: "Restore" }).click();
  const dialog = browserPage.getByRole("dialog", { name: /^Restore .+\?$/ });
  await dialog.getByRole("button", { name: "Restore" }).click();
  await expect.element(dialog.getByRole("status")).toBeVisible();
  await expect.element(dialog.getByRole("button", { name: "Restore" })).toBeDisabled();
  await expect.element(browserPage.getByText("Restored Draft")).toBeVisible();
  expect(polls).toBe(2);
  expect(api.calls.filter((c) => c.method === "POST")).toHaveLength(1);
});
