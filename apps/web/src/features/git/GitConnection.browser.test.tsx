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
    "GET /projects/demo/git": jsonResponse({ configured: true, connection }),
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
  await screen.getByLabelText("Branch").fill("release");
  await screen.getByRole("button", { name: "Save settings" }).click();
  await expect
    .poll(() => calls.find((call) => call.method === "PUT")?.body)
    .toEqual({ ...connection, branch: "release" });
});
