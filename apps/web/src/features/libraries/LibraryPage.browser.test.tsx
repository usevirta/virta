import {
  ComponentId,
  createComponent,
  DocId,
  projectDoc,
  updateComponentMeta,
  type ProjectDocAccessor,
} from "@virta/schema";
import { afterEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { ApiProvider } from "../../app/api-context";
import { createSubdocPool } from "../../collab/subdoc-pool";
import { ProjectDocIdContext, SubdocPoolContext } from "../../collab/usePageSource";
import { setPanelController, type PanelDef } from "../../shell/panels/registry";
import { fakeCollab, projectFixture } from "../../test/fake-collab";
import { fakeApi, jsonResponse } from "../../test/fake-fetch";
import { ThemeProvider, ToastProvider } from "../../ui";
import { readPageOrder } from "./library-board";
import { LibraryPage, MAX_LIBRARY_FRAMES } from "./LibraryPage";

// Previews are not rendered here: no frame environment.
vi.mock("../../canvas/frame/frame-env", () => ({ useFrameEnv: () => null }));

const PROJECT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const PROJECT_DOC = DocId.parse("dddddddd-dddd-4ddd-8ddd-dddddddddddd");
const BUTTON = ComponentId.parse("comp00000001");
const LINK = ComponentId.parse("comp00000002");

afterEach(() => {
  setPanelController(null);
});

function add(project: ProjectDocAccessor, id: ComponentId, tag: string, name: string) {
  const result = createComponent(
    project,
    {
      id,
      tag,
      name,
      category: "Actions",
      ...(id === BUTTON
        ? {
            variants: [
              { name: "variant", values: ["primary", "secondary"] },
              { name: "size", values: ["sm", "md"] },
            ],
          }
        : {}),
    },
    {},
    "user",
  );
  expect(result.ok).toBe(true);
}

async function setup(canEdit = true, extra = 0) {
  const { client } = fakeApi({
    [`GET /projects/${PROJECT}/components/instance-counts`]: jsonResponse({ [BUTTON]: 6 }),
  });
  const collab = fakeCollab(projectFixture(), { status: "synced" });
  const connection = collab.connect();
  const pool = createSubdocPool(connection.openSubdoc, { graceMs: 50 });
  const project = projectDoc(connection.doc);
  add(project, BUTTON, "app-button", "Button");
  add(project, LINK, "app-link", "Link");
  for (let index = 0; index < extra; index += 1) {
    const suffix = String(index).padStart(3, "0");
    add(project, ComponentId.parse(`comp00001${suffix}`), `app-item-${suffix}`, `Item ${suffix}`);
  }
  const opened: [string, unknown][] = [];
  setPanelController({
    open: (def: PanelDef, params: unknown) => opened.push([def.id, params]),
    close: () => undefined,
    isOpen: () => false,
  });
  const screen = await render(
    <div style={{ height: "100vh" }}>
      <ThemeProvider defaultTheme="light">
        <ToastProvider>
          <ApiProvider client={client}>
            <SubdocPoolContext value={pool}>
              <ProjectDocIdContext value={PROJECT_DOC}>
                <LibraryPage
                  project={project}
                  projectId={PROJECT}
                  canEdit={canEdit}
                  libraryName="Project library"
                />
              </ProjectDocIdContext>
            </SubdocPoolContext>
          </ApiProvider>
        </ToastProvider>
      </ThemeProvider>
    </div>,
  );
  const sections = () =>
    [...document.querySelectorAll<HTMLElement>(".lp-sec")].map((each) =>
      each.getAttribute("aria-label"),
    );
  const canvas = () => document.querySelector<HTMLElement>(".lp-canvas")!;
  /** Sections intersecting the scrolling canvas. */
  const onScreen = () => {
    const box = canvas().getBoundingClientRect();
    return [...document.querySelectorAll<HTMLElement>(".lp-sec")].filter((section) => {
      const rect = section.getBoundingClientRect();
      return rect.bottom > box.top && rect.top < box.bottom;
    });
  };
  const live = (section: HTMLElement) => section.querySelector("iframe") !== null;
  return { project, screen, opened, sections, canvas, onScreen, live };
}

describe("LibraryPage", () => {
  it("runs a live preview for every section on screen", async () => {
    await page.viewport(1440, 900);
    const { screen, onScreen, live, canvas } = await setup(true, 38);
    await expect.element(screen.getByText("40 components · auto-generated")).toBeVisible();
    expect(canvas().scrollHeight).toBeGreaterThan(canvas().clientHeight);
    await expect.poll(() => onScreen().every(live)).toBe(true);
    // A screenful of small sections: four rows of two.
    expect(onScreen().length).toBeGreaterThanOrEqual(8);
    expect(document.querySelectorAll(".lp-sec iframe").length).toBeLessThanOrEqual(
      MAX_LIBRARY_FRAMES,
    );
  });

  it("shows sections past the cap as loading", async () => {
    await page.viewport(1440, 2600);
    const { screen, onScreen, live } = await setup(true, 38);
    await expect.element(screen.getByText("40 components · auto-generated")).toBeVisible();
    await expect.poll(() => onScreen().filter(live).length).toBe(MAX_LIBRARY_FRAMES);
    const waiting = onScreen().filter((section) => !live(section));
    expect(waiting.length).toBeGreaterThan(0);
    for (const section of waiting) {
      const name = section.getAttribute("aria-label")!;
      expect(
        section.querySelector(`[role="status"][aria-label="Loading the preview of ${name}"]`),
      ).not.toBeNull();
    }
  });

  it("hands the frames over to the sections scrolled into view", async () => {
    await page.viewport(1440, 900);
    const { screen, onScreen, live, canvas } = await setup(true, 38);
    await expect.element(screen.getByText("40 components · auto-generated")).toBeVisible();
    await expect.poll(() => onScreen().every(live)).toBe(true);
    const first = document.querySelector<HTMLElement>('.lp-sec[aria-label="Button"]')!;
    expect(live(first)).toBe(true);

    canvas().scrollTop = canvas().scrollHeight;
    const last = document.querySelector<HTMLElement>('.lp-sec[aria-label="Item 037"]')!;
    await expect.poll(() => live(last)).toBe(true);
    await expect.poll(() => onScreen().every(live)).toBe(true);
    await expect.poll(() => live(first)).toBe(false);
    expect(document.querySelectorAll(".lp-sec iframe").length).toBeLessThanOrEqual(
      MAX_LIBRARY_FRAMES,
    );
  });

  it("shows each component with its variant count and uses, by category", async () => {
    const { screen, sections } = await setup();
    await expect.element(screen.getByText("2 components · auto-generated")).toBeVisible();
    await expect.element(screen.getByRole("region", { name: "Actions" })).toBeVisible();
    expect(sections()).toEqual(["Button", "Link"]);
    const button = screen.getByRole("article", { name: "Button" });
    await expect.element(button.getByText("4 variants")).toBeVisible();
    await expect.element(button.getByText("6 uses")).toBeVisible();
    await expect.element(button.getByText("<app-button>")).toBeVisible();
  });

  it("reorders with the arrows, keeps the order as components change, and regenerates", async () => {
    const { project, screen, sections } = await setup();
    const regenerate = screen.getByRole("button", { name: "Regenerate" });
    await expect.element(regenerate).toBeDisabled();
    await screen.getByRole("button", { name: "Move Link up" }).click();
    await expect.poll(sections).toEqual(["Link", "Button"]);
    await expect.element(screen.getByText("Order updated")).toBeVisible();
    expect(Object.keys(readPageOrder(project.library.y))).toHaveLength(2);

    // A rename regenerates the page; the order set by hand stays.
    updateComponentMeta(project, BUTTON, { name: "Action button" }, "user");
    await expect.poll(sections).toEqual(["Link", "Action button"]);

    await regenerate.click();
    await expect.poll(sections).toEqual(["Action button", "Link"]);
    expect(readPageOrder(project.library.y)).toEqual({});
  });

  it("opens the component editor from a section", async () => {
    const { screen, opened } = await setup();
    await screen
      .getByRole("article", { name: "Link" })
      .getByRole("button", { name: "Edit" })
      .click();
    expect(opened).toEqual([["component.editor", { componentId: LINK }]]);
  });

  it("is read only without the right to edit", async () => {
    const { screen } = await setup(false);
    await expect.element(screen.getByRole("button", { name: "Move Link up" })).toBeDisabled();
    expect(document.querySelector(".lp-sec")?.getAttribute("draggable")).toBe("false");
    await expect
      .element(screen.getByText("Drag sections", { exact: false }))
      .not.toBeInTheDocument();
  });
});
