import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { expect, test, type APIRequestContext } from "@playwright/test";
import {
  pageSourceToJSON,
  projectDoc,
  projectDocToJSON,
  tallyVotes,
  type Component,
} from "@virta/schema";
import { buildWireframeReadModel } from "@virta/schema/ops";
import * as Y from "yjs";
import { catalog } from "../apps/api/src/demo/content";
import { checkAltoProducts } from "./helpers/alto-products";
import { magicLinkFor } from "./helpers/mail";
import { API_URL, callTool, connectAgent } from "./helpers/mcp";

function readState<T>(encoded: string, read: (doc: Y.Doc) => T) {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, Buffer.from(encoded, "base64"));
    return read(doc);
  } finally {
    doc.destroy();
  }
}

async function checkAlto(request: APIRequestContext, projectId: string) {
  async function get<T>(path: string): Promise<T> {
    const response = await request.get(API_URL + "/projects/" + projectId + "/" + path);
    expect(response.ok(), path).toBe(true);
    return response.json() as Promise<T>;
  }
  const { items } = await get<{ items: { id: string; kind: string; name: string | null }[] }>(
    "versions",
  );
  expect(items.filter((v) => v.kind === "auto").length).toBeGreaterThanOrEqual(2);
  expect(items.map((v) => v.name)).toEqual(
    expect.arrayContaining(["Trail workshop", "Photo-led booking adopted", "Approved for release"]),
  );
  const release = items.find((v) => v.name === "Approved for release")!;
  const state = await get<{ root: { state: string }; sources: Record<string, string> }>(
    "versions/" + release.id + "/state",
  );
  const { boards, pages, tokens, library, snapshots } = readState(
    state.root.state,
    projectDocToJSON,
  );
  const website = Object.values(boards).find((b) => b.order === 0)!;
  const workshop = Object.values(boards).find((b) => b.order === 1)!;
  const frames = Object.values(website.nodes).filter((n) => n.type === "frame");
  const collection = Object.values(tokens.collections).find((c) => c.name === "Alto")!;
  checkAltoProducts({ boards, pages, tokens, snapshots }, state.sources);
  expect(collection.modes.map((m) => m.name)).toEqual(["Light", "Dark", "High contrast"]);
  expect(
    Object.values(collection.variables).some((v) =>
      Object.values(v.values).some((value) => typeof value === "object" && value.alias),
    ),
  ).toBe(true);
  expect(Object.keys(tokens.textStyles)).toHaveLength(8);
  for (const styles of [tokens.effectStyles, tokens.gridStyles])
    expect(Object.keys(styles)).toHaveLength(5);
  expect(frames.some((f) => f.modes?.[collection.id] === collection.modes[1]!.id)).toBe(true);
  const sitePages = Object.values(pages).filter((p) => frames.some((f) => f.pageId === p.id));
  expect(sitePages.map((p) => p.name).sort()).toEqual([...catalog.alto.screens].sort());
  for (const page of sitePages) {
    const pair = frames.filter((f) => f.pageId === page.id && !f.snapshotId);
    expect(pair.map((f) => f.viewport.breakpointId).sort()).toEqual(["desktop", "mobile"]);
    const { html } = readState(state.sources[page.sourceDocId]!, pageSourceToJSON);
    expect(html).toContain("<alto-button");
    expect(html).toContain("<alto-nav");
    if (page.name === "Home") expect(html).toContain("asset://@dolomites");
    if (page.name === "Booking") {
      expect(html).toContain('slot="action"');
      expect(html).toContain('label="Contact email"');
    }
    if (page.name === "About") expect(html).toMatch(/<span [^>]*data-vid="localtag"/);
    if (page.name === "Trail detail") {
      expect(html).toContain("{{trail}}");
      expect(pair.map((f) => f.dataset)).toEqual(["Summer", "Summer"]);
      expect(page.datasets["Summer"]).toMatchObject({ trail: "Fanes plateau" });
    }
  }
  expect(
    Object.values(website.startingPoints)
      .map((s) => s.name)
      .sort(),
  ).toEqual(["Book a day hike", "Discover the Dolomites"]);
  expect(Object.values(website.flows).map((f) => f.animation)).toEqual(
    expect.arrayContaining(["smart", "slide-left", "dissolve"]),
  );
  expect(Object.values(website.flows).some((f) => "action" in f.to && f.to.action === "back")).toBe(
    true,
  );
  const websiteStates = Object.values(snapshots).filter((s) =>
    sitePages.some((p) => p.id === s.pageId),
  );
  expect(websiteStates.map((s) => s.name).sort()).toEqual(["Itinerary expanded", "Menu open"]);
  for (const snapshot of websiteStates) {
    expect(snapshot.actions).toMatchObject([{ t: "click" }]);
    expect(frames.some((f) => f.snapshotId === snapshot.id)).toBe(true);
  }
  const aliases = await get<{ alias: string; assetId: string }[]>("asset-aliases");
  expect(aliases.map((a) => a.alias).sort()).toEqual([
    "alto",
    "arrow",
    "dolomites",
    "instrument",
    "menu",
    "peak",
  ]);
  expect(Object.values(library.iconSets)[0]?.icons).toHaveProperty("peak");
  expect(Object.values(library.fonts!)[0]?.family).toBe("Instrument Sans");
  const [kit] = await get<{ components: Component[] }[]>("libraries/content");
  expect(kit!.components).toHaveLength(30);
  expect(kit!.components.map((c) => c.tag)).toEqual(
    expect.arrayContaining([
      "alto-button",
      "alto-card",
      "alto-input",
      "alto-nav",
      "alto-tag",
      "alto-hut",
      "alto-modal",
      "alto-elevation",
      "alto-guide",
      "alto-tabs",
    ]),
  );
  expect(
    kit!.components.find((c) => c.tag === "alto-button")?.variants?.map((axis) => axis.name),
  ).toEqual(["kind", "size", "state"]);
  const nodes = Object.values(workshop.nodes);
  const stickies = nodes.filter((n) => n.type === "sticky");
  expect(new Set(stickies.map((s) => s.author)).size).toBe(2);
  expect(new Set(stickies.map((s) => s.color)).size).toBe(5);
  expect(
    nodes.filter(
      (n) => n.type === "connector" && n.start.nodeId && n.end.nodeId && n.endCap === "arrow",
    ),
  ).toHaveLength(15);
  expect(nodes.filter((n) => n.type === "section" && n.name)).toHaveLength(3);
  expect(nodes.filter((n) => n.type === "shape" && n.semantic)).toHaveLength(8);
  expect(
    nodes.some(
      (n) =>
        n.type === "image" && n.assetId === aliases.find((a) => a.alias === "dolomites")!.assetId,
    ),
  ).toBe(true);
  expect(nodes.some((n) => n.type === "text" && n.text)).toBe(true);
  expect(workshop.timer).toMatchObject({ endsAt: null, durationMs: 480000 });
  expect(workshop.voting?.active).toBe(false);
  expect(tallyVotes(workshop.voting!).total).toBe(6);
  const section = nodes.find((n) => n.type === "section" && n.role === "wireframe")!;
  const model = readState(state.root.state, (doc) =>
    buildWireframeReadModel(projectDoc(doc), section.id),
  );
  expect(model.brief).toContain("duration and price");
  expect(model.screens).toHaveLength(2);
  expect(model.links).toHaveLength(2);
  expect(model.proposals).toMatchObject([
    { label: "A", status: "adopted" },
    { label: "B", status: "active" },
  ]);
  expect(Object.values(workshop.flows).filter((f) => f.wireframeConnectorId)).toHaveLength(4);
  const threads =
    await get<{ id: string; status: string; anchor: { kind: string; boardId: string } }[]>(
      "threads",
    );
  expect(threads).toHaveLength(4);
  for (const board of [website, workshop]) {
    const onBoard = threads.filter((t) => t.anchor.boardId === board.id);
    expect(onBoard.map((t) => t.status).sort()).toEqual(["open", "resolved"]);
    for (const thread of onBoard) {
      expect(thread.anchor.kind).toBe(board === website ? "element" : "board");
      const { comments } = await get<{
        comments: { authorKind: string; reactions: { emoji: string }[] }[];
      }>("threads/" + thread.id);
      expect(comments).toHaveLength(2);
      if (board === workshop && thread.status === "open")
        expect(comments[1]!.authorKind).toBe("agent");
      expect(comments[0]!.reactions).toMatchObject([{ emoji: "👍" }]);
    }
  }
  expect(await get("git/sync")).toMatchObject({
    history: [{ status: "succeeded", profile: "static" }],
  });
  const { client } = await connectAgent(request, ["read"]);
  try {
    const structure = await callTool<{ pages: unknown[]; libraries: unknown[] }>(
      client,
      "project.get",
      { projectId },
    );
    expect(structure.pages).toHaveLength(Object.keys(pages).length);
    expect(structure.pages.length).toBeGreaterThanOrEqual(44);
    expect(structure.libraries).toContainEqual(
      expect.objectContaining({ kind: "linked", name: "Alto Outdoors", version: 1 }),
    );
  } finally {
    await client.close();
  }
}

test.use({ locale: "en-US", viewport: { width: 1920, height: 1080 } });
test("rebuilds the demo and presents each reviewed project", async ({ page, context, request }) => {
  test.setTimeout(540000);
  const email = "maya@virta-demo.test";
  for (let run = 0; run < 2; run++) {
    const { stdout } = await promisify(execFile)("pnpm", ["seed:demo"], { timeout: 210000 });
    expect(stdout).toContain(email);
    expect(stdout).toContain(catalog.alto.name + " ready");
  }
  await page.goto(await magicLinkFor(request, email));
  await expect(page).toHaveURL(/\/w\/virta-demo/);
  const errors: string[] = [];
  context.on("console", (message) => {
    // Chromium reports the script-free smart animate overlay (sandbox="") with this message.
    if (
      message.type() === "error" &&
      !message.text().startsWith("Blocked script execution in 'about:srcdoc'")
    )
      errors.push(message.text());
  });
  context.on("weberror", (event) => errors.push(event.error().message));
  for (const { name } of Object.values(catalog)) {
    await test.step(name, async () => {
      await page.goto("/w/virta-demo");
      await page.getByRole("link", { name }).click();
      const shell = page.getByRole("region", { name: "Project editor" });
      await expect(shell.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
      if (name === catalog.alto.name)
        await checkAlto(page.request, /\/p\/([0-9a-f-]{36})/.exec(page.url())![1]!);
      await shell.getByRole("button", { name: "Zoom to fit" }).click();
      const frames = page.locator("[data-node-type=frame]");
      await expect(frames).toHaveCount(
        name === catalog.alto.name
          ? 14
          : name === catalog.ridge.name
            ? 6
            : name === catalog.relay.name
              ? 4
              : 2,
      );
      for (const frame of await frames.all()) {
        await expect(frame.frameLocator("iframe").locator('[data-vid="next0001"]')).toBeVisible({
          timeout: 20000,
        });
      }
      await shell.getByRole("button", { name: "Comment", exact: true }).click();
      await page.locator(".cm-filter").getByRole("button", { name: "Comments" }).click();
      await expect(page.locator(".cm-entry")).toHaveCount(2);
      await page.keyboard.press("Escape");
      const [viewer] = await Promise.all([
        context.waitForEvent("page"),
        shell.getByRole("button", { name: "Present", exact: true }).first().click(),
      ]);
      await expect(viewer).toHaveURL(/\/proto\//);
      const current = viewer.frameLocator("[data-current] iframe");
      const title = current.locator("h1");
      await expect(title).toBeVisible({ timeout: 20000 });
      await expect(viewer.getByRole("button", { name: /Open comment by/i })).toBeVisible();
      if (name === catalog.alto.name) {
        await expect(title).toHaveText("Dolomites");
        await expect(current.locator("alto-button a")).toContainText("Explore trails");
        await expect(current.locator("img.photo")).toHaveJSProperty("complete", true);
        await expect
          .poll(() =>
            current
              .locator("img.photo")
              .evaluate((node) => (node as HTMLImageElement).naturalWidth),
          )
          .toBeGreaterThan(0);
      }
      const first = await title.innerText();
      await current.locator('[data-vid="next0001"]').click();
      await expect(title).not.toHaveText(first);
      await expect(title).toBeVisible();
      await viewer.close();
      expect(errors).toEqual([]);
    });
  }
});
