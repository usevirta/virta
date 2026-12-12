/**
 * Frames render the components of the project library (M5-03) with the real runtime and the real
 * component engine: a page instance expands and runs its component js, a master edit reloads the
 * frames using it, and the dataset and the snapshot apply in their order around the expansion.
 */
import { componentScriptElement } from "@virta/render/components";
import { renderTemplate } from "@virta/render/template";
import {
  addComponent,
  ComponentId,
  componentSourceDocId,
  SnapshotId,
  type Action,
  type ProjectDocAccessor,
} from "@virta/schema";
import componentEngine from "virtual:virta-component-engine";
import { describe, expect, inject, it, vi } from "vitest";
import { inlineRuntimeDocument, PAGE, PROJECT_DOC, renderFrame, SOURCE } from "./frame-test-utils";
import { linkedLibrariesStore, type LinkedComponent } from "./linked-libraries";
import { COMPONENT_UPDATE_DEBOUNCE_MS } from "./useComponentDefs";
import type { FrameEnv } from "./frame-env";
import type { FrameDocumentInput } from "./FrameHost";

const runtime = vi.hoisted(() => ({ code: "", engine: "" }));

/**
 * The real runtime inlined, placeholders resolved and components defined as `composeFrameDocument`
 * does: after the reset sheet, before the page sheets.
 */
function compose(input: FrameDocumentInput): string {
  const html = input.dataset ? renderTemplate(input.source.html, input.dataset) : input.source.html;
  const document = inlineRuntimeDocument(runtime.code, {
    ...input,
    source: { ...input.source, html },
  });
  const script = componentScriptElement({
    engine: runtime.engine,
    definitions: input.components ?? [],
    pageTexts: [input.source.html, input.source.js],
  });
  // A replacer function: the engine source contains `$` patterns a replacement string would expand.
  const page = '<style data-virta-sheet="page">';
  return document.replace(page, () => `${script}${page}`);
}

vi.mock("./frame-env", () => {
  const env: FrameEnv = { compose: (input) => compose(input) };
  return { useFrameEnv: (wanted: boolean) => (wanted ? env : null) };
});

runtime.code = inject("runtimeBundle");
runtime.engine = componentEngine;

const BADGE = ComponentId.parse("comp00000001");
const BADGE_SOURCE = componentSourceDocId(PROJECT_DOC, BADGE);
const SNAPSHOT = SnapshotId.parse("snap00000001");

const BADGE_TEMPLATE =
  '<span class="badge">{{label}}<input class="badge-check" type="checkbox"></span>';

function addBadge(project: ProjectDocAccessor) {
  addComponent(
    project,
    {
      id: BADGE,
      tag: "app-badge",
      name: "Badge",
      props: [{ name: "label", type: "string" }],
      slots: [],
      encapsulation: "light",
    },
    "system",
  );
}

/** Answers `probe` with what the page shows of its badge. */
const PROBE_JS = `addEventListener("message", (event) => {
  if (event.data !== "probe") return;
  const badge = document.querySelector(".badge");
  parent.postMessage({
    probe: {
      text: badge ? badge.textContent : null,
      color: badge ? getComputedStyle(badge).color : null,
      checked: document.querySelector(".badge-check")?.checked ?? null,
      // The instance by its vid: naming its tag here would make every page use the component.
      ready: document.querySelector("[data-vid=a1b2c3d4]")?.dataset.ready ?? null,
      sheets: [...document.head.querySelectorAll("style")].map(
        (style) => style.dataset.virtaSheet ?? "component:" + style.dataset.virtaComponent,
      ),
    },
  }, "*");
});`;

type Probe = {
  text: string | null;
  color: string | null;
  checked: boolean | null;
  ready: string | null;
  sheets: string[];
};

async function renderBadgeFrame(
  options: {
    actions?: Action[];
    html?: string;
    redirect?: boolean;
    /** Linked library components (M5-12) the project reads. */
    linked?: LinkedComponent[];
  } = {},
) {
  const rendered = await renderFrame(
    { x: 40, y: 120, w: 400, h: 200, snapshotId: options.actions ? SNAPSHOT : null },
    (project, nodes) => {
      addBadge(project);
      if (options.linked)
        linkedLibrariesStore(project).set({ components: options.linked, tokens: [] });
      // A peer names another document (here the page source) as the master's source.
      if (options.redirect)
        project.library.record("components")?.at(BADGE)?.y.set("sourceDocId", SOURCE);
      project.pages.at(PAGE)?.update({ datasets: { Default: { name: "Ada" } } }, "system");
      if (options.actions) {
        project.snapshots.set(
          SNAPSHOT,
          { id: SNAPSHOT, pageId: PAGE, name: "Checked", actions: options.actions },
          "system",
        );
      }
      return nodes;
    },
  );
  await expect.poll(() => rendered.collab.subdoc(SOURCE)).toBeDefined();
  rendered.write({
    html: options.html ?? '<app-badge data-vid="a1b2c3d4" label="{{name}}"></app-badge>',
    js: PROBE_JS,
  });
  /** Writes the master's sources as the lock holder's collab server would deliver them. */
  const master = async (fields: { template?: string; css?: string; js?: string }) => {
    await expect.poll(() => rendered.collab.subdoc(BADGE_SOURCE)).toBeDefined();
    const doc = rendered.collab.subdoc(BADGE_SOURCE);
    if (!doc) throw new Error("The component source is not open");
    doc.transact(() => {
      for (const [field, value] of Object.entries(fields)) {
        const text = doc.getText(field);
        text.delete(0, text.length);
        text.insert(0, value);
      }
    });
  };
  const probe = async (): Promise<Probe> => {
    let answer: Probe | null = null;
    const onMessage = (event: MessageEvent) => {
      const data: unknown = event.data;
      if (event.source !== rendered.iframe()?.contentWindow || !data || typeof data !== "object")
        return;
      if ("probe" in data) answer = data.probe as Probe;
    };
    window.addEventListener("message", onMessage);
    try {
      await expect
        .poll(() => {
          rendered.iframe()?.contentWindow?.postMessage("probe", "*");
          return answer;
        })
        .not.toBeNull();
    } finally {
      window.removeEventListener("message", onMessage);
    }
    return answer as unknown as Probe;
  };
  return { ...rendered, master, probe };
}

/** A master of a linked workspace library at some version (M5-12). */
const linkedBadge = (color: string): LinkedComponent => ({
  id: ComponentId.parse("acmebadge001"),
  tag: "acme-badge",
  name: "Badge",
  props: [{ name: "label", type: "string" }],
  slots: [],
  encapsulation: "light",
  template: BADGE_TEMPLATE,
  css: `.badge { color: ${color}; }`,
  js: "",
});

describe("frame components", () => {
  it("expands a library component used by the page and follows edits of its master", async () => {
    const frame = await renderBadgeFrame();
    await frame.master({ template: BADGE_TEMPLATE, css: ".badge { color: rgb(200, 0, 0); }" });
    await expect.poll(frame.probe).toMatchObject({ text: "Ada", color: "rgb(200, 0, 0)" });

    // Editing the master's CSS reloads the frame using it, after the debounce.
    await frame.master({ css: ".badge { color: rgb(0, 0, 200); }" });
    await expect
      .poll(frame.probe, { timeout: 5000 + COMPONENT_UPDATE_DEBOUNCE_MS })
      .toMatchObject({ text: "Ada", color: "rgb(0, 0, 200)" });
    expect(frame.iframe()?.srcdoc).toContain("VirtaComponents.define(");
  });

  it("renders a master from its own source whatever source a peer names on it", async () => {
    const frame = await renderBadgeFrame({ redirect: true });
    await frame.master({ template: BADGE_TEMPLATE });
    await expect.poll(frame.probe).toMatchObject({ text: "Ada" });
    expect(frame.collab.subdocsOpened()).toContain(BADGE_SOURCE);
  });

  it("runs the component js as a setup hook and places its css after the reset sheet", async () => {
    const frame = await renderBadgeFrame();
    await frame.master({
      template: BADGE_TEMPLATE,
      css: ".badge { color: rgb(200, 0, 0); }",
      js: 'element.dataset.ready = context.root === element ? "light" : "shadow";',
    });
    await expect.poll(frame.probe).toMatchObject({
      text: "Ada",
      ready: "light",
      sheets: ["reset", "component:app-badge", "page", "managed"],
    });
  });

  it("composes no components into a page that uses none", async () => {
    const frame = await renderBadgeFrame({ html: '<p data-vid="a1b2c3d4">Plain</p>' });
    await expect.poll(() => frame.iframe()?.srcdoc ?? "").toContain("Plain");
    expect(frame.iframe()?.srcdoc).not.toContain("VirtaComponents");
    // The component source is never opened for a page that does not use it.
    expect(frame.collab.subdocsOpened()).not.toContain(BADGE_SOURCE);
  });

  it("fills the dataset before the expansion and replays the snapshot after it", async () => {
    // The snapshot checks a checkbox that only exists inside the expanded component.
    const frame = await renderBadgeFrame({
      actions: [
        {
          t: "check",
          target: { vid: "zzzzzzzz", fallback: { css: ".badge-check" } },
          checked: true,
        },
      ],
    });
    await frame.master({ template: BADGE_TEMPLATE, css: ".badge { color: rgb(200, 0, 0); }" });
    await expect
      .poll(frame.probe)
      .toMatchObject({ text: "Ada", color: "rgb(200, 0, 0)", checked: true });
    expect(document.querySelector("[data-testid=frame-snapshot-error]")).toBeNull();
  });

  it("renders a linked library's component at the version the project reads, then the next", async () => {
    const frame = await renderBadgeFrame({
      html: '<acme-badge data-vid="a1b2c3d4" label="{{name}}"></acme-badge>',
      linked: [linkedBadge("rgb(0, 120, 0)")],
    });
    await expect.poll(frame.probe).toMatchObject({ text: "Ada", color: "rgb(0, 120, 0)" });
    // Its master is read-only content from the API: no source document is opened for it.
    expect(frame.collab.subdocsOpened()).not.toContain(BADGE_SOURCE);

    // Accepting an update swaps the linked content: the frame reloads with the new version.
    linkedLibrariesStore(frame.project).set({
      components: [linkedBadge("rgb(0, 0, 200)")],
      tokens: [],
    });
    await expect.poll(frame.probe).toMatchObject({ text: "Ada", color: "rgb(0, 0, 200)" });
  });
});
