import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { findLiveAgentSession } from "@virta/schema/agent-sessions";
import { readFontFaces } from "@virta/schema/ops";
import { projectWith } from "@virta/schema/ops/test-utils";
import { afterEach, expect, it, vi } from "vitest";
import { ToolRegistry, type McpActor } from "../registry";
import { registerAssetTools } from "./asset";
import type { AgentSessions } from "../../session/agent-session";
import type { Db } from "@virta/schema/db";
import type { Doc } from "yjs";

vi.mock("@virta/schema/agent-sessions", () => ({ findLiveAgentSession: vi.fn() }));
vi.mock(import("node:timers/promises"), async (original) => ({
  ...(await original()),
  setTimeout: vi.fn(),
}));
afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

function setup() {
  const project = projectWith([]);
  const actor: McpActor = {
    userId: randomUUID(),
    workspaceId: randomUUID(),
    credentialKind: "api_token",
    credentialId: randomUUID(),
    scopes: ["write"],
    clientName: "Studio",
  };
  const projectId = randomUUID();
  const agent = {
    id: randomUUID(),
    projectId,
    workspaceId: actor.workspaceId,
    rootDocId: randomUUID(),
    audit: vi.fn(),
    transact: vi.fn((_: string, edit: (doc: Doc) => void) =>
      project.doc.transact(() => edit(project.doc), "agent"),
    ),
  };
  vi.mocked(findLiveAgentSession).mockResolvedValue({
    id: agent.id,
    projectId,
    workspaceId: actor.workspaceId,
    userId: actor.userId,
    userName: "Editor",
    clientName: actor.clientName,
    role: "editor",
    projectRole: "editor",
    scopes: ["write"],
  });
  const sessions = { forProject: vi.fn().mockResolvedValue(agent) };
  const registry = new ToolRegistry({ sessions: sessions as unknown as AgentSessions });
  const where = vi.fn();
  const db = { select: () => ({ from: () => ({ where }) }) } as unknown as Db;
  const request = vi.fn<typeof fetch>();
  registerAssetTools(registry, { db, apiUrl: "https://api.example", request });
  const call = (name: string, args: Record<string, unknown>) =>
    registry.call(name, { projectId, ...args }, actor);
  const upload = (status: "pending" | "ready" | "rejected") => {
    const id = randomUUID();
    request
      .mockResolvedValueOnce(
        Response.json({
          status: "upload",
          uploadId: randomUUID(),
          upload: { url: "https://storage.example/icon", headers: {} },
        }),
      )
      .mockResolvedValueOnce(new Response())
      .mockResolvedValueOnce(Response.json({ id, status }));
    return id;
  };
  const icons = () =>
    call("iconSet.import", { name: "Navigation", svgs: { home: "<svg/>", back: "<svg></svg>" } });
  return { project, call, where, upload, icons, transact: agent.transact };
}

it("edits by font asset ID and refuses ambiguous removal", async () => {
  const { project, call, where } = setup();
  const first = randomUUID();
  const second = randomUUID();
  const set = (assetId: string | null, weight = 400) => {
    if (assetId) where.mockResolvedValueOnce([{ assetId }]);
    return call("font.set", { assetId, family: "Inter", style: "normal", weight });
  };
  await set(first);
  await set(second);
  const faces = readFontFaces(project);
  expect(faces.map((face) => face.id)).toEqual([first, second]);
  expect((await set(null)).isError).toBe(true);
  expect(readFontFaces(project)).toEqual(faces);
  await set(first, 700);
  expect(readFontFaces(project)).toEqual([{ ...faces[0], weight: 700 }, faces[1]]);
  await set(null);
  expect(readFontFaces(project).map((face) => face.id)).toEqual([first]);
});

it.each(["rejected", "pending", "worker rejection"] as const)(
  "never publishes icons on %s",
  async (state) => {
    const { project, upload, icons, where, transact } = setup();
    upload("ready");
    upload(state === "rejected" ? "rejected" : "pending");
    where.mockResolvedValue([
      { status: "ready" },
      { status: state === "pending" ? "pending" : "rejected" },
    ]);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.mocked(delay).mockImplementation(() => {
      vi.setSystemTime(Date.now() + 30001);
      return Promise.resolve();
    });
    const result = await icons();
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain(
      state === "pending" ? "still pending" : "Rejected SVG",
    );
    expect(transact).not.toHaveBeenCalled();
    expect(project.library.record("iconSets")?.ids()).toEqual([]);
  },
);

it("publishes only the sanitized asset IDs once every icon is ready", async () => {
  const { project, upload, icons, where, transact } = setup();
  const home = upload("ready");
  const back = upload("pending");
  where
    .mockResolvedValueOnce([{ status: "ready" }, { status: "pending" }])
    .mockResolvedValueOnce([{ status: "ready" }, { status: "ready" }]);
  vi.mocked(delay).mockImplementation(() => {
    expect(transact).not.toHaveBeenCalled();
    return Promise.resolve();
  });
  expect((await icons()).isError).not.toBe(true);
  expect(delay).toHaveBeenCalledOnce();
  expect(transact).toHaveBeenCalledOnce();
  const sets = project.library.record("iconSets")!;
  expect(sets.get(sets.ids()[0]!)).toMatchObject({ name: "Navigation", icons: { home, back } });
});
