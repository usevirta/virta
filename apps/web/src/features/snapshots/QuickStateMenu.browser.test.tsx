import { addPage, DocId } from "@virta/schema";
import { readPageSnapshots, readFrameNode } from "@virta/schema/ops";
import { BOARD, frame, projectWith } from "@virta/schema/ops/test-utils";
import { MemoryRouter } from "react-router";
import { beforeEach, expect, it } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { Shell } from "../../shell/Shell";
import { UiPrefsProvider } from "../../shell/UiPrefsProvider";
import { ThemeProvider, ToastProvider } from "../../ui";
import { QuickStateMenu } from "./QuickStateMenu";

// The editor is laid out for phones below 700 px wide.
beforeEach(async () => {
  await page.viewport(1440, 900);
});

it("names a default state and adds a forced hover to its frame", async () => {
  const node = frame("frame0000001");
  const project = projectWith([node]);
  addPage(
    project,
    {
      id: node.pageId,
      name: "Cart",
      kind: "screen",
      meta: { tags: [] },
      attachments: [],
      datasets: {},
      deterministic: false,
      sourceDocId: DocId.parse(crypto.randomUUID()),
    },
    "system",
  );
  const editor = (show: boolean) => (
    <ThemeProvider>
      <ToastProvider>
        <UiPrefsProvider saved={{ mode: "classic", theme: "light" }}>
          <MemoryRouter>
            <Shell
              aria-label="Editor"
              workspace={null}
              projectName="Cart"
              boards={[]}
              boardId={BOARD}
            >
              {show && (
                <QuickStateMenu
                  project={project}
                  boardId={BOARD}
                  frameId={node.id}
                  pageId={node.pageId}
                  snapshotId={null}
                  element={{
                    tag: "button",
                    vid: "abcd1234",
                    rect: { x: 0, y: 0, width: 50, height: 25 },
                    menu: {
                      x: 100,
                      y: 100,
                      inputType: "",
                      selector: "#cart",
                      toggle: false,
                      open: false,
                    },
                  }}
                />
              )}
            </Shell>
          </MemoryRouter>
        </UiPrefsProvider>
      </ToastProvider>
    </ThemeProvider>
  );
  const screen = await render(editor(false));
  await screen.rerender(editor(true));
  await page.getByRole("menuitem", { name: "Set hover" }).click();
  await page.getByLabelText("Snapshot name").fill("Hovered");
  await page.getByRole("button", { name: "Apply state" }).click();
  const [snap] = readPageSnapshots(project, node.pageId);
  expect(snap).toMatchObject({
    name: "Hovered",
    actions: [
      {
        t: "forceState",
        states: ["hover"],
        target: { vid: "abcd1234", fallback: { css: "#cart" } },
      },
    ],
  });
  expect(readFrameNode(project, BOARD, node.id)?.snapshotId).toBe(snap?.id);
});
