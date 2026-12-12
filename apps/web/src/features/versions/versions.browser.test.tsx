import { expect, it, vi } from "vitest";
import { page as browserPage } from "vitest/browser";
import { render } from "vitest-browser-react";
import { ApiProvider } from "../../app/api-context";
import { PROJECT_DOC, SOURCE } from "../../canvas/frame/frame-test-utils";
import { fakeApi, jsonResponse } from "../../test/fake-fetch";
import { SaveVersionDialog } from "./SaveVersionDialog";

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
