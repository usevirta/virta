import { addPage, AssetId, DocId, NodeId, PageId, type ProjectDocAccessor } from "@virta/schema";
import { type PageOpsContext } from "@virta/schema/ops";
import { BOARD, frame, projectWith } from "@virta/schema/ops/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { jsonResponse } from "../../test/fake-fetch";
import { ThemeProvider, ToastProvider } from "../../ui";
import { ProjectAssetsContext, type ProjectAssets } from "../left/assets/assets-store";
import { assetFixture, fakeProjectAssets } from "../left/assets/assets-test-utils";
import { PageAttachments } from "./PageAttachments";

const PAGE = PageId.parse("page00000001");
const A = NodeId.parse("frame0000001");
const RATES = "c0c0c0c0-0000-4000-8000-000000000001";
const GUIDE = "c0c0c0c0-0000-4000-8000-000000000002";
const UPLOAD = "d0d0d0d0-0000-4000-8000-000000000001";

const rates = assetFixture({
  id: RATES,
  kind: "file",
  name: "shipping-rates.json",
  mime: "application/json",
  size: 13,
  sha256: "c".repeat(64),
  width: null,
  height: null,
});
const guide = assetFixture({
  id: GUIDE,
  kind: "file",
  name: "size-guide.pdf",
  mime: "application/pdf",
  size: 624_640,
  sha256: "b".repeat(64),
  width: null,
  height: null,
});

function setupProject(attachments: string[]): ProjectDocAccessor {
  const project = projectWith([frame(A, { pageId: PAGE, name: "Cart" })]);
  addPage(
    project,
    {
      id: PAGE,
      name: "Cart",
      sourceDocId: DocId.parse(crypto.randomUUID()),
      meta: { tags: [] },
      attachments: attachments.map((id) => AssetId.parse(id)),
      datasets: {},
      kind: "screen",
      deterministic: true,
    },
    "system",
  );
  return project;
}

let stores: ProjectAssets[] = [];
afterEach(() => {
  for (const store of stores) store.stop();
  stores = [];
  vi.restoreAllMocks();
});

async function setup(
  setupAssets: ReturnType<typeof fakeProjectAssets>,
  { attachments = [] as string[], readOnly = false } = {},
) {
  const project = setupProject(attachments);
  const pageOps: PageOpsContext = {
    projectId: "p",
    role: readOnly ? "viewer" : "editor",
    project,
    api: {
      create: () => Promise.reject(new Error()),
      duplicate: () => Promise.reject(new Error()),
    },
  };
  setupAssets.store.start();
  stores.push(setupAssets.store);
  const screen = await render(
    <ThemeProvider>
      <ToastProvider>
        <ProjectAssetsContext value={setupAssets.store}>
          <div style={{ width: 300 }}>
            <PageAttachments
              project={project}
              boardId={BOARD}
              frameId={A}
              pageOps={pageOps}
              readOnly={readOnly}
            />
          </div>
        </ProjectAssetsContext>
      </ToastProvider>
    </ThemeProvider>,
  );
  const stored = () => project.pages.get(PAGE)?.attachments;
  return { ...setupAssets, screen, stored };
}

describe("PageAttachments", () => {
  it("uploads a JSON file and adds its id to the page attachments", async () => {
    const { screen, stored, calls } = await setup(
      fakeProjectAssets({
        routes: {
          "POST /assets/upload-requests": jsonResponse({
            uploadId: UPLOAD,
            status: "upload",
            upload: {
              url: "https://storage.test/staging",
              method: "PUT",
              headers: { "content-type": "application/json" },
              expiresAt: "2026-10-01T11:00:00.000Z",
            },
          }),
          "POST /assets/confirm": jsonResponse(rates, { status: 201 }),
        },
      }),
    );
    await expect.element(screen.getByText(/No files attached/)).toBeVisible();

    await userEvent.upload(
      screen.getByTestId("page-attachments-file"),
      new File(['{"zone":"eu"}'], "shipping-rates.json", { type: "application/json" }),
    );
    await expect.poll(stored).toEqual([RATES]);
    await expect
      .element(screen.getByRole("listitem", { name: "shipping-rates.json" }))
      .toBeVisible();
    const request = calls.find((call) => call.url === "/assets/upload-requests")?.body;
    expect(request).toMatchObject({ kind: "file", mime: "application/json" });
  });

  it("lists the attachments, copies a reference and detaches a file", async () => {
    const { screen, stored } = await setup(
      fakeProjectAssets({
        assets: [rates, guide],
        aliases: [{ alias: "size-guide", assetId: GUIDE }],
      }),
      { attachments: [RATES, GUIDE] },
    );
    await expect.element(screen.getByText("size-guide.pdf")).toBeVisible();
    await expect.element(screen.getByText("shipping-rates.json")).toBeVisible();

    const copied: string[] = [];
    vi.spyOn(navigator.clipboard, "writeText").mockImplementation((text) => {
      copied.push(text);
      return Promise.resolve();
    });
    await screen
      .getByRole("listitem", { name: "size-guide.pdf" })
      .getByRole("button", { name: "Copy reference" })
      .click();
    await expect.element(screen.getByText("Copied asset://@size-guide")).toBeVisible();
    expect(copied).toEqual(["asset://@size-guide"]);

    await screen.getByRole("button", { name: "Detach shipping-rates.json" }).click();
    expect(stored()).toEqual([GUIDE]);
  });

  it("only lists the attachments to viewers", async () => {
    const { screen } = await setup(fakeProjectAssets({ assets: [rates], canEdit: false }), {
      attachments: [RATES],
      readOnly: true,
    });
    await expect.element(screen.getByText("shipping-rates.json")).toBeVisible();
    expect(screen.getByRole("button", { name: "Attach file" }).query()).toBeNull();
    expect(screen.getByRole("button", { name: /Detach/ }).query()).toBeNull();
  });
});
