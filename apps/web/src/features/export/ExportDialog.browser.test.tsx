import { expect, it } from "vitest";
import { render } from "vitest-browser-react";
import { ApiProvider } from "../../app/api-context";
import { fakeApi, jsonResponse } from "../../test/fake-fetch";
import { ThemeProvider } from "../../ui";
import { ExportDialog } from "./ExportDialog";

it.each(["classic", "focus"] as const)(
  "exports with profile options and shows job failures in %s",
  async (mode) => {
    const id = crypto.randomUUID();
    const { client, calls } = fakeApi({
      "GET /projects/demo/versions": jsonResponse({ items: [], nextCursor: null }),
      "GET /projects/demo/exports/options": jsonResponse({
        pages: [{ id: "000000000001", kind: "screen", name: "Home", datasets: ["EN", "IT"] }],
        publicAssets: true,
        starts: [],
      }),
      "POST /projects/demo/exports": jsonResponse({ id }, { status: 202 }),
      ["GET /projects/demo/exports/" + id]: jsonResponse({
        status: "failed",
        log: "queued\ncompose\ncompose_failed",
        url: null,
      }),
    });
    const screen = await render(
      <ThemeProvider>
        <ApiProvider client={client}>
          <ExportDialog
            params={{ projectId: "demo" }}
            placement="modal"
            mode={mode}
            close={() => undefined}
          />
        </ApiProvider>
      </ThemeProvider>,
    );
    await screen.getByRole("button", { name: "src" }).click();
    await expect.element(screen.getByText("home.html")).not.toBeVisible();
    await screen.getByRole("button", { name: "src" }).click();
    await expect.element(screen.getByText("home.html")).toBeVisible();
    await screen.getByRole("button", { name: /Agent/ }).click();
    await screen.getByRole("switch", { name: "Include open comments" }).click();
    await screen.getByLabelText("Dataset for Home").selectOptions("IT");
    await screen.getByRole("button", { name: "Export and download" }).click();
    await expect.element(screen.getByRole("status")).toHaveTextContent("Export failed");
    await expect
      .element(screen.getByRole("log"))
      .toMatchTextContent(/Couldn’t build this version\. Check the version and its assets\./);
    expect(calls.find((c) => c.method === "POST")?.body).toMatchObject({
      profile: "agent",
      options: { includeComments: true, datasets: { "000000000001": "IT" } },
    });
    await screen.getByRole("button", { name: "Export again" }).click();
    await expect.element(screen.getByRole("button", { name: "Export and download" })).toBeEnabled();
  },
);

it("polls until the archive is ready and offers the signed download", async () => {
  const id = crypto.randomUUID(),
    versionId = crypto.randomUUID();
  let polls = 0;
  const { client, calls } = fakeApi({
    "GET /projects/demo/versions": jsonResponse({
      items: [{ id: versionId, name: "Release", createdAt: new Date().toISOString() }],
      nextCursor: null,
    }),
    "GET /projects/demo/exports/options": jsonResponse({
      pages: [],
      starts: [],
      publicAssets: false,
    }),
    "POST /projects/demo/exports": jsonResponse({ id }, { status: 202 }),
    ["GET /projects/demo/exports/" + id]: () =>
      jsonResponse(
        ++polls === 1
          ? { status: "running", log: "queued\ncompose", url: null }
          : {
              status: "succeeded",
              log: "queued\ncompose\nzip\nupload\nready",
              url: "https://storage.test/archive.zip",
            },
      ),
  });
  const screen = await render(
    <ThemeProvider>
      <ApiProvider client={client}>
        <ExportDialog
          params={{ projectId: "demo" }}
          placement="modal"
          mode="classic"
          close={() => undefined}
        />
      </ApiProvider>
    </ThemeProvider>,
  );
  await screen.getByLabelText("Version").selectOptions(versionId);
  await screen.getByRole("button", { name: "Export and download" }).click();
  await expect.element(screen.getByRole("button", { name: "Download ZIP" })).toBeEnabled();
  expect(calls.find((c) => c.method === "POST")?.body).toMatchObject({
    versionId,
    profile: "vite",
  });
  expect(polls).toBe(2);
});

it("syncs the selected version with the configured Git profile and PR option", async () => {
  const versionId = crypto.randomUUID();
  const connection = {
    repo: "studio/site",
    branch: "main",
    exportProfile: "static",
    pathPrefix: "dist",
    autoSync: false,
  };
  const { client, calls } = fakeApi({
    "GET /projects/demo/versions": jsonResponse({
      items: [{ id: versionId, name: "Release", createdAt: new Date().toISOString() }],
      nextCursor: null,
    }),
    "GET /projects/demo/exports/options": jsonResponse({
      pages: [],
      starts: [],
      publicAssets: false,
    }),
    "GET /projects/demo/git": jsonResponse({ configured: true, connection }),
    "GET /projects/demo/git/sync": jsonResponse({ author: "Ada", history: [] }),
    "POST /projects/demo/git/sync": jsonResponse({ id: crypto.randomUUID() }),
  });
  const screen = await render(
    <ThemeProvider>
      <ApiProvider client={client}>
        <ExportDialog
          params={{ projectId: "demo", allowGit: true }}
          placement="modal"
          mode="classic"
          close={() => undefined}
        />
      </ApiProvider>
    </ThemeProvider>,
  );
  await screen.getByLabelText("Version").selectOptions(versionId);
  await screen.getByText("Git", { exact: true }).click();
  await screen.getByLabelText("Commit message").fill("Ship release");
  await screen.getByRole("checkbox").click();
  await screen.getByRole("button", { name: "Sync and open PR" }).click();
  await expect
    .poll(() => calls.find((call) => call.method === "POST")?.body)
    .toEqual({ versionId, expected: connection, message: "Ship release", pullRequest: true });
});
