import { expect, it } from "vitest";
import { render } from "vitest-browser-react";
import { ApiProvider } from "../../app/api-context";
import { fakeApi, jsonResponse } from "../../test/fake-fetch";
import { ThemeProvider } from "../../ui";
import { GitConnection } from "./GitConnection";

it("updates the selected branch without sending credentials", async () => {
  const connection = {
    repo: "studio/site",
    branch: "main",
    exportProfile: "static",
    pathPrefix: "site",
  };
  const { client, calls } = fakeApi({
    "GET /projects/demo/versions": jsonResponse({ items: [], nextCursor: null }),
    "GET /projects/demo/git": jsonResponse({ configured: true, connection }),
    "GET /projects/demo/git/sync": jsonResponse({ author: "Editor", history: [] }),
    "PUT /projects/demo/git": jsonResponse(connection),
  });
  const screen = await render(
    <ThemeProvider>
      <ApiProvider client={client}>
        <GitConnection
          params={{ projectId: "demo", allowed: true }}
          placement="modal"
          mode="focus"
          close={() => undefined}
        />
      </ApiProvider>
    </ThemeProvider>,
  );
  await screen.getByRole("tab", { name: "Settings" }).click();
  await screen.getByLabelText("Folder prefix").fill("");
  await expect.element(screen.getByRole("button", { name: "Save settings" })).toBeDisabled();
  await screen.getByRole("checkbox", { name: /repository root/ }).click();
  await expect.element(screen.getByRole("button", { name: "Save settings" })).toBeEnabled();
  await screen.getByLabelText("Folder prefix").fill("site");
  await screen.getByRole("switch").click();
  await screen.getByLabelText("Branch").fill("release");
  await screen.getByRole("button", { name: "Save settings" }).click();
  await expect
    .poll(() => calls.find((call) => call.method === "PUT")?.body)
    .toEqual({ ...connection, branch: "release", autoSync: true });
});

it.each(["classic", "focus"] as const)("offers a PR for an external commit in %s", async (mode) => {
  const connection = {
    repo: "studio/site",
    branch: "main",
    exportProfile: "static",
    pathPrefix: "dist",
  };
  const entry = {
    id: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    author: "Editor",
    profile: "static",
    message: "Release",
    status: "failed",
    proposePullRequest: true,
    url: null,
  };
  let submitted = false;
  const { client, calls } = fakeApi({
    "GET /projects/demo/versions": jsonResponse({ items: [], nextCursor: null }),
    "GET /projects/demo/git": jsonResponse({ configured: true, connection }),
    "GET /projects/demo/git/sync": () =>
      jsonResponse({
        author: "Editor",
        history: [
          submitted
            ? {
                ...entry,
                status: "succeeded",
                proposePullRequest: false,
                number: 42,
                sha: "a123456789",
                actorKind: "agent",
                url: "https://github.com/studio/site/pull/42",
              }
            : entry,
        ],
      }),
    "POST /projects/demo/git/sync": () => {
      submitted = true;
      return jsonResponse({ id: entry.id });
    },
  });
  const screen = await render(
    <ThemeProvider>
      <ApiProvider client={client}>
        <GitConnection
          params={{ projectId: "demo", allowed: true }}
          placement="modal"
          mode={mode}
          close={() => undefined}
        />
      </ApiProvider>
    </ThemeProvider>,
  );
  await expect.element(screen.getByRole("checkbox")).toBeChecked();
  await expect.element(screen.getByRole("checkbox")).toBeDisabled();
  await screen.getByLabelText("Commit message").fill("Release");
  await screen.getByRole("button", { name: "Propose pull request" }).click();
  await expect.element(screen.getByText("PR #42")).toBeVisible();
  await expect
    .element(screen.getByRole("status"))
    .toMatchTextContent(/Last sync.*Agent.*Editor.*Pushed.*a123456/);
  expect(calls.find((call) => call.method === "POST")?.body).toEqual({
    message: "Release",
    pullRequest: true,
    expected: { ...connection, autoSync: false },
  });
});
