import { randomUUID } from "node:crypto";
import {
  ConflictError,
  DocId,
  createComponent,
  effectiveScopes,
  LibraryId,
  newId,
} from "@virta/schema";
import {
  prepareProposal,
  planProposalSources,
  publishProposal,
  buildWireframeReadModel,
  createSticky,
  locateWireframe,
} from "@virta/schema/ops";
import { BOARD, emptyProject, DESKTOP, MOBILE } from "@virta/schema/ops/test-utils";
import { expect, it, vi } from "vitest";
import * as Y from "yjs";
import { z } from "zod";
import { createWireframeProposal } from "../../lib/wireframe-proposal";
import { ToolRegistry, type McpActor } from "../registry";
import { registerWireframeWrites } from "./wireframe";
import { editWireframe } from "./wireframe-edit";
import type { AgentSessions } from "../../session/agent-session";
import type { CallRateLimiter } from "../../session/rate-limit";
import type { Db } from "@virta/schema/db";

vi.mock("../read/sources", () => ({
  ownsSource: () => true,
  assertSourceSize: () => undefined,
}));
vi.mock("@virta/schema/agent-sessions", () => ({
  findLiveAgentSession: () => ({ projectRole: "editor", scopes: ["write", "wireframe", "lock"] }),
}));

vi.mock("../../lib/wireframe-proposal", () => ({ createWireframeProposal: vi.fn() }));

it("requires every grant before opening a session and audits detached conflicts as writes", async () => {
  const actor: McpActor = {
    userId: randomUUID(),
    workspaceId: randomUUID(),
    credentialKind: "api_token",
    credentialId: randomUUID(),
    scopes: ["read", "wireframe", "write", "lock"],
    clientName: "Studio",
  };
  const agent = { id: randomUUID(), audit: vi.fn() };
  const sessions = { forProject: vi.fn().mockResolvedValue(agent) };
  const limiter = { credential: vi.fn(), session: vi.fn() };
  const registry = new ToolRegistry({
    sessions: sessions as unknown as AgentSessions,
    limiter: limiter as unknown as CallRateLimiter,
  });
  const db = {} as Db;
  registerWireframeWrites(registry, { db });
  const name = "wireframe.generate";
  const request = {
    sectionId: newId<"NodeId">(),
    mode: "replace",
    proposalId: "A",
    pages: [{ screenKey: "main", html: "<p>Hello</p>", css: "" }],
  };
  const input = { projectId: randomUUID(), ...request };
  for (const grant of ["wireframe", "write", "lock"]) {
    const result = await registry.call(name, input, {
      ...actor,
      scopes: actor.scopes.filter((s) => s !== grant),
    });
    expect(result.structuredContent).toMatchObject({ code: "forbidden" });
  }
  expect(
    (await registry.call(name, { ...input, extra: true }, actor)).structuredContent,
  ).toMatchObject({ code: "validation" });
  expect(
    (
      await registry.call(name, input, {
        ...actor,
        scopes: effectiveScopes(actor.scopes, "viewer"),
      })
    ).structuredContent,
  ).toMatchObject({ code: "forbidden" });
  expect(
    (
      await registry.call(
        name,
        { ...input, pages: [{ screenKey: "main", html: " ", css: "" }] },
        actor,
      )
    ).structuredContent,
  ).toMatchObject({ code: "validation" });
  expect(sessions.forProject).not.toHaveBeenCalled();
  for (const tool of registry.list()) expect(tool.annotations?.destructiveHint).toBe(true);
  vi.mocked(createWireframeProposal).mockResolvedValue({
    status: "confirmation-required",
    proposalId: "A",
  });
  const result = await registry.call(name, input, actor);
  expect(result.structuredContent).toMatchObject({
    code: "conflict",
    message: expect.stringContaining("side-by-side") as string,
  });
  expect(createWireframeProposal).toHaveBeenCalledWith(db, agent, request);
  expect(limiter.credential).toHaveBeenCalledWith(actor.credentialId, "write");
  expect(limiter.session).toHaveBeenCalledWith(agent.id, actor.credentialId, "write");
  expect(agent.audit).toHaveBeenCalledWith("agent.action", name, { ok: false });
});

it("dispatches edits through the board ops and confines them to the selected section", () => {
  const root = emptyProject([DESKTOP, MOBILE]);
  const components = { projectId: randomUUID(), linked: [] };
  const create = (x: number) =>
    editWireframe(
      root,
      undefined,
      {
        op: "template",
        payload: { boardId: BOARD, template: "login", x, y: 0 },
      },
      components,
    ).sectionId;
  const id = create(0);
  const other = create(5000);
  const model = buildWireframeReadModel(root, id);
  const screen = model.screens[0]!.sketches[0]!.root;
  const {
    connectorId,
    from: { blockId },
  } = model.links[0]!;
  const { nodes } = locateWireframe(root, id);
  const edit = (change: Parameters<typeof editWireframe>[2]) =>
    editWireframe(root, id, change, components);
  const component = {
    libraryId: LibraryId.parse(components.projectId),
    componentId: newId<"ComponentId">(),
  };
  createComponent(
    root,
    {
      id: component.componentId,
      tag: "app-btn",
      name: "Button",
      variants: [{ name: "tone", values: ["primary"] }],
    },
    {},
    "user",
  );
  for (const name of ["tone", "other"]) {
    const attrs = { [name]: "unknown" };
    expect(() =>
      edit({ op: "component", payload: { x: 0, y: 0, component: { ...component, attrs } } }),
    ).toThrow();
  }
  expect(() => edit({ op: "component", payload: { x: 5000, y: 0, component } })).toThrow();
  const [nodeId] = edit({ op: "component", payload: { x: 0, y: 0, component } }).nodeIds;
  edit({ op: "attribute", payload: { nodeId: nodeId!, name: "tone", value: "primary" } });
  for (const name of ["tone", "unknown"])
    expect(() =>
      edit({ op: "attribute", payload: { nodeId: nodeId!, name, value: "invalid" } }),
    ).toThrow();
  expect(nodes.get(nodeId!)).toMatchObject({ component: { attrs: { tone: "primary" } } });
  edit({ op: "link", payload: { connectorId, trigger: "hover" } });
  expect(buildWireframeReadModel(root, id).links[0]?.trigger).toBe("hover");
  expect(() =>
    editWireframe(
      root,
      other,
      { op: "link", payload: { connectorId, trigger: "press" } },
      components,
    ),
  ).toThrow();
  edit({ op: "block", payload: { nodeId: blockId, semantic: "badge" } });
  edit({ op: "repeat", payload: { nodeId: blockId, repeat: 3 } });
  edit({ op: "layout", payload: { nodeId: blockId, layout: { kind: "grid", columns: 2 } } });
  expect(nodes.get(blockId)).toMatchObject({
    semantic: "badge",
    repeat: 3,
    layout: { kind: "grid", columns: 2 },
  });
  const sticky = createSticky(root, BOARD, { x: 0, y: 0, w: 200, h: 100 });
  edit({ op: "annotation", payload: { stickyId: sticky.id, targetId: blockId } });
  expect(nodes.get(sticky.id)).toMatchObject({ annotates: blockId });
  edit({ op: "screen", payload: { nodeId: screen.id, screen: { key: "Store" } } });
  edit({ op: "breakpoint", payload: { nodeId: screen.id, breakpointId: MOBILE.id } });
  expect(
    buildWireframeReadModel(root, id).screens.find((s) => s.key === "Store")?.sketches,
  ).toHaveLength(2);
  expect(() =>
    edit({ op: "breakpoint", payload: { nodeId: screen.id, breakpointId: MOBILE.id } }),
  ).toThrow();
});

it("leaves reviewed alternatives intact if the lease is lost during source reads", async () => {
  const project = emptyProject([DESKTOP, MOBILE]);
  const projectId = randomUUID();
  const { sectionId } = editWireframe(
    project,
    undefined,
    { op: "template", payload: { boardId: BOARD, template: "login", x: 0, y: 0 } },
    { projectId, linked: [] },
  );
  const pages = buildWireframeReadModel(project, sectionId).screens.map(({ key }) => ({
    screenKey: key,
    html: "<p>Preview</p>",
    css: "",
  }));
  function generate() {
    const ready = prepareProposal(project, { sectionId, mode: "side-by-side", pages });
    if (ready.status !== "ready") throw new Error("Unexpected confirmation");
    const sources = planProposalSources(ready, new Map());
    return publishProposal(
      project,
      ready,
      sources,
      new Map(sources.map(({ screenKey }) => [screenKey, DocId.parse(randomUUID())])),
      "user",
    );
  }
  const { proposalId } = generate();
  generate();
  const source = new Y.Doc();
  let loseLock = false,
    held = false;
  const agent = {
    id: randomUUID(),
    audit: vi.fn(),
    project: () => project,
    heldLocks: () => [],
    lock: () => {
      held = true;
      return { token: "lease" };
    },
    unlock: vi.fn(),
    doc: () => {
      if (loseLock) held = false;
      return source;
    },
    assertLock: () => {
      if (!held) throw new ConflictError("Lock expired");
    },
    transact: async (
      _id: string,
      change: (doc: Y.Doc) => void,
      options: { beforeChange?: () => Promise<void> },
    ) => {
      await options.beforeChange?.();
      change(project.doc);
    },
  };
  const registry = new ToolRegistry({
    sessions: { forProject: () => agent } as unknown as AgentSessions,
  });
  registerWireframeWrites(registry, { db: {} as Db });
  const actor: McpActor = {
    userId: randomUUID(),
    workspaceId: randomUUID(),
    credentialKind: "api_token",
    credentialId: randomUUID(),
    scopes: ["read", "write", "wireframe", "lock"],
    clientName: "Studio",
  };
  const input = { projectId, sectionId, proposalId, action: "discard" };
  const review = await registry.call("wireframe.adopt", input, actor);
  const { reviewId } = z.object({ reviewId: z.string() }).parse(review.structuredContent);
  loseLock = true;
  const result = await registry.call(
    "wireframe.adopt",
    { ...input, confirm: true, reviewId },
    actor,
  );
  expect(result.structuredContent).toMatchObject({ code: "conflict", message: "Lock expired" });
  expect(locateWireframe(project, sectionId).meta.proposals.map((p) => p.status)).toEqual([
    "active",
    "active",
  ]);
  expect(agent.unlock).toHaveBeenCalledTimes(2);
});
