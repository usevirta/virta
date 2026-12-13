import { AssetId, ImportId, projectDoc } from "@virta/schema";
import { readImports } from "@virta/schema/ops";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { ApiProvider } from "../../app/api-context";
import { assetFixture, fakeProjectAssets } from "../../panels/left/assets/assets-test-utils";
import { fakeCollab, projectFixture } from "../../test/fake-collab";
import { fakeApi, jsonResponse } from "../../test/fake-fetch";
import { ThemeProvider, ToastProvider } from "../../ui";
import { WorkspacesContext } from "../workspaces/workspaces-context";
import { ImportAllowlistContext } from "./import-allowlist";
import { ImportsManager } from "./ImportsPanel";
import type { ProjectAssets } from "../../panels/left/assets/assets-store";
import type { Workspace } from "../workspaces/workspace-schemas";
import type { ImportOriginRule, WorkspaceRole } from "@virta/schema";

const NEW = "c0c0c0c0-0000-4000-8000-000000000009";
const UPLOAD = "d0d0d0d0-0000-4000-8000-000000000001";
/** SHA-256 of "hello". */
const HELLO_SHA256 = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824";

let stores: ProjectAssets[] = [];
afterEach(() => {
  for (const store of stores) store.stop();
  stores = [];
});

const WORKSPACE_ID = "a0a0a0a0-0000-4000-8000-000000000001";

/**
 * The imports dialog over a fake API whose next upload becomes `created`, in a workspace where
 * the user has `role` and the server allows `rules`.
 */
async function renderImports(
  created: ReturnType<typeof assetFixture>,
  tab: "css" | "esm",
  { role = "editor", rules = [] }: { role?: WorkspaceRole; rules?: ImportOriginRule[] } = {},
) {
  const setup = fakeProjectAssets({
    routes: {
      "POST /assets/upload-requests": jsonResponse({
        uploadId: UPLOAD,
        status: "upload",
        upload: {
          url: "https://storage.test/staging",
          method: "PUT",
          headers: { "content-type": created.mime },
          expiresAt: "2026-10-01T11:00:00.000Z",
        },
      }),
      "POST /assets/confirm": jsonResponse(created, { status: 201 }),
    },
  });
  setup.store.start();
  stores.push(setup.store);
  const project = projectDoc(fakeCollab(projectFixture()).connect().doc);
  const workspace: Workspace = {
    id: WORKSPACE_ID,
    name: "Acme",
    slug: "acme",
    role,
    createdAt: "2026-01-01T00:00:00.000Z",
  };
  const screen = await render(
    <MemoryRouter>
      <WorkspacesContext
        value={{
          workspaces: [workspace],
          create: () => Promise.reject(new Error()),
          rename: () => Promise.reject(new Error()),
        }}
      >
        <ImportAllowlistContext value={{ workspaceId: WORKSPACE_ID, rules }}>
          <ThemeProvider defaultTheme="light">
            <ToastProvider>
              <div style={{ width: 900, height: 600 }}>
                <ImportsManager project={project} assets={setup.store} canEdit initialTab={tab} />
              </div>
            </ToastProvider>
          </ThemeProvider>
        </ImportAllowlistContext>
      </WorkspacesContext>
    </MemoryRouter>,
  );
  return { ...setup, screen, project };
}

async function renderGit(client: ReturnType<typeof fakeApi>["client"]) {
  const project = projectDoc(fakeCollab(projectFixture()).connect().doc);
  const screen = await render(
    <ThemeProvider defaultTheme="dark">
      <ToastProvider>
        <ApiProvider client={client}>
          <ImportsManager project={project} assets={null} canEdit gitProjectId={WORKSPACE_ID} />
        </ApiProvider>
      </ToastProvider>
    </ThemeProvider>,
  );
  await screen.getByRole("button", { name: "Git source" }).click();
  return screen;
}

describe("ImportsManager", () => {
  it("builds a Git source and reuses the saved import for rebuilds", async () => {
    const path = `/projects/${WORKSPACE_ID}/git-imports`;
    const run = { id: NEW, runId: UPLOAD };
    const { client, calls } = fakeApi({
      [`GET ${path}`]: jsonResponse([]),
      [`POST ${path}`]: jsonResponse(run),
      [`GET ${path}/${NEW}`]: jsonResponse({ status: "succeeded", log: "Compiled kit.js" }),
      [`POST ${path}/${NEW}/rebuild`]: jsonResponse(run),
    });
    const screen = await renderGit(client);
    const repo = "https://github.com/acme/ui";
    await userEvent.fill(screen.getByRole("textbox", { name: "Repository" }), repo);
    await userEvent.fill(screen.getByRole("textbox", { name: "Entry" }), "kit.js");
    await screen.getByRole("button", { name: "Build", exact: true }).click();
    await expect.element(screen.getByText("Build passed")).toBeVisible();
    await expect.element(screen.getByText("Compiled kit.js")).toBeVisible();
    expect(calls.find((call) => call.method === "POST")?.body).toEqual({
      kind: "git",
      repo,
      ref: "main",
      entry: "kit.js",
      build: "none",
    });
    await screen.getByRole("button", { name: "Rebuild", exact: true }).click();
    await expect
      .poll(() => calls.filter((call) => call.method === "POST").map((call) => call.url))
      .toEqual([path, `${path}/${NEW}/rebuild`]);
  });

  it("removes a saved Git source only after confirmation", async () => {
    const path = `/projects/${WORKSPACE_ID}/git-imports`;
    const source = {
      kind: "git",
      repo: "https://github.com/acme/ui",
      ref: "main",
      entry: "kit.js",
      build: "none",
    };
    const { client, calls } = fakeApi({
      [`GET ${path}`]: jsonResponse([{ id: NEW, source }]),
      [`GET ${path}/${NEW}`]: jsonResponse({ status: "succeeded", log: "Compiled kit.js" }),
      [`DELETE ${path}/${NEW}`]: new Response(null, { status: 204 }),
    });
    const screen = await renderGit(client);
    const remove = screen.getByRole("button", { name: "Remove source" });
    await remove.click();
    const dialog = screen.getByRole("dialog", { name: "Remove Git source?" });
    await dialog.getByRole("button", { name: "Cancel" }).click();
    expect(calls.some((call) => call.method === "DELETE")).toBe(false);
    await remove.click();
    await dialog.getByRole("button", { name: "Remove source" }).click();
    await expect.element(screen.getByText("Git source removed")).toBeVisible();
    expect(calls.filter((call) => call.method === "DELETE").map((call) => call.url)).toEqual([
      `${path}/${NEW}`,
    ]);
    await expect.element(screen.getByRole("textbox", { name: "Repository" })).toHaveValue("");
    expect(remove.query()).toBeNull();
  });

  it("adds an ESM bundle pinned to the uploaded bytes, with its tags and domains", async () => {
    const bundle = assetFixture({
      id: NEW,
      kind: "script",
      name: "kit.js",
      mime: "text/javascript",
      size: 5,
      sha256: HELLO_SHA256,
    });
    const { screen, project } = await renderImports(bundle, "esm");
    const add = screen.getByRole("button", { name: "Add bundle" });
    await expect.element(add).toBeDisabled();
    await userEvent.fill(screen.getByRole("textbox", { name: "Bundle name" }), "Kit");
    await userEvent.fill(
      screen.getByRole("textbox", { name: "Registered tags" }),
      "ext-badge, div",
    );
    await expect.element(screen.getByText("Not custom element names: div")).toBeVisible();
    await expect.element(add).toBeDisabled();
    await userEvent.fill(screen.getByRole("textbox", { name: "Registered tags" }), "ext-badge");
    await userEvent.fill(
      screen.getByRole("textbox", { name: "Network domains" }),
      "fonts.example.com",
    );
    await expect.element(add).toBeEnabled();

    await userEvent.upload(
      screen.getByTestId("imports-esm-file"),
      new File(["hello"], "kit.js", { type: "text/javascript" }),
    );
    await expect
      .poll(() => readImports(project).map(({ entry }) => entry))
      .toEqual([
        {
          kind: "esm",
          assetId: NEW,
          name: "Kit",
          sha256: HELLO_SHA256,
          registers: ["ext-badge"],
          origins: ["https://fonts.example.com"],
        },
      ]);
    await expect.element(screen.getByText("kit.js · 5 byte · registers 1 element")).toBeVisible();
    // The domain is declared, but the workspace does not allow it: it reaches no frame.
    await expect.element(screen.getByText("Not allowed by workspace admin")).toBeVisible();
    expect(screen.getByRole("link", { name: "Manage allowed domains" }).query()).toBeNull();
    await screen.getByRole("button", { name: "Show 1 tag" }).click();
    await expect.element(screen.getByText("<ext-badge>")).toBeVisible();

    await screen.getByRole("switch", { name: "Load Kit in pages" }).click({ force: true });
    await expect.poll(() => readImports(project)[0]?.entry).toMatchObject({ enabled: false });
    await expect.element(screen.getByText("Off", { exact: true })).toBeVisible();
    // Its tags may be in use: removing asks first.
    await screen.getByRole("button", { name: "Remove Kit" }).click();
    const dialog = screen.getByRole("dialog", { name: "Remove Kit?" });
    await expect
      .element(dialog.getByText(/Pages that use <ext-badge> keep the element/))
      .toBeVisible();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    expect(readImports(project)).toHaveLength(1);
    await screen.getByRole("button", { name: "Remove Kit" }).click();
    await screen.getByRole("button", { name: "Remove import" }).click();
    await expect.poll(() => readImports(project)).toEqual([]);
  });

  it("marks each declared domain by what the workspace allows, with the setting for admins", async () => {
    const bundle = assetFixture({
      id: NEW,
      kind: "script",
      name: "kit.js",
      mime: "text/javascript",
    });
    const { screen, project } = await renderImports(bundle, "esm", {
      role: "admin",
      rules: [{ origin: "https://api.example.com", allowConnect: true }],
    });
    project.imports.set(
      ImportId.parse("imp000000001"),
      {
        kind: "esm",
        assetId: AssetId.parse(NEW),
        name: "Kit",
        sha256: HELLO_SHA256,
        registers: ["ext-badge"],
        origins: ["https://api.example.com", "https://attacker.example"],
      },
      "user",
    );
    await expect.element(screen.getByText("Allowed, with requests")).toBeVisible();
    await expect.element(screen.getByText("Not allowed by workspace admin")).toBeVisible();
    await expect
      .element(screen.getByRole("link", { name: "Manage allowed domains" }))
      .toHaveAttribute("href", "/w/acme/settings");
  });

  it("adds a CSS stylesheet and lists it with its size", async () => {
    const sheet = assetFixture({
      id: NEW,
      kind: "style",
      name: "reset.css",
      mime: "text/css",
      size: 5,
      sha256: HELLO_SHA256,
    });
    const { screen, project } = await renderImports(sheet, "css");
    await expect.element(screen.getByText("No stylesheets yet.")).toBeVisible();
    await userEvent.upload(
      screen.getByTestId("imports-css-file"),
      new File(["hello"], "reset.css", { type: "text/css" }),
    );
    await expect
      .poll(() => readImports(project).map(({ entry }) => entry))
      .toEqual([{ kind: "css", assetId: NEW, name: "reset.css", sha256: HELLO_SHA256 }]);
    await expect.element(screen.getByRole("cell", { name: "reset.css" })).toBeVisible();
  });
});
