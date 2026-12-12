import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { createBearerAuthenticate } from "../../auth";
import { ToolRegistry } from "../registry";
import { registerLibraryWrites } from "../write/library";
import { registerLibraryReads } from "./library";
import type { McpCredential } from "@virta/schema/oauth";
import type { IncomingMessage } from "node:http";

const credential: McpCredential = {
  userId: randomUUID(),
  workspaceId: randomUUID(),
  role: "admin",
  kind: "api_token",
  scopes: ["read", "write"],
  credentialId: randomUUID(),
  clientName: "Studio",
};
async function setup() {
  const request = vi.fn<typeof fetch>();
  const registry = new ToolRegistry();
  const api = { apiUrl: "https://api.example/", request };
  registerLibraryReads(registry, api);
  registerLibraryWrites(registry, api);
  const auth = createBearerAuthenticate({
    resource: "https://example/mcp",
    clientKey: () => "test",
    verifier: { verify: () => Promise.resolve(credential) },
  });
  const actor = await auth({ headers: { authorization: "Bearer test-only" } } as IncomingMessage);
  return { request, actor, registry };
}

const target = { projectId: randomUUID(), libraryId: randomUUID() };

it("forwards explicit null to follow publications and rejects a missing pin or extra workspace", async () => {
  const { request, actor, registry } = await setup();
  const version = { id: randomUUID(), number: 1 };
  const link = {
    libraryId: target.libraryId,
    name: "Acme",
    prefix: "acme",
    following: true,
    pinned: version,
    latest: { ...version, publishedAt: new Date().toISOString(), changelog: "" },
    componentPins: [],
    updates: 0,
  };
  request.mockResolvedValueOnce(Response.json(link));
  const input = { ...target, versionId: null };
  expect((await registry.call("library.pin", input, actor)).structuredContent).toEqual(link);
  expect(request.mock.calls[0]?.[0]).toBe("https://api.example/agent-api/library.pin");
  expect(JSON.parse(request.mock.calls[0]?.[1]?.body as string)).toEqual(input);
  expect((await registry.call("library.pin", target, actor)).structuredContent).toMatchObject({
    code: "validation",
  });
  expect(
    (await registry.call("library.list", { workspaceId: randomUUID() }, actor)).structuredContent,
  ).toMatchObject({ code: "validation" });
  expect(request).toHaveBeenCalledTimes(1);
});

it("requires write for previews and propagates copy conflicts", async () => {
  const { request, actor, registry } = await setup();
  const input = {
    ...target,
    versionId: randomUUID(),
    options: { prefix: "acme-local", name: "Local", replace: true },
  };
  expect(
    (
      await registry.call(
        "library.copy",
        { ...input, preview: true },
        { ...actor, scopes: ["read"] },
      )
    ).structuredContent,
  ).toMatchObject({ code: "forbidden" });
  expect(request).not.toHaveBeenCalled();
  const error = {
    code: "conflict",
    message: "Prefix already in use",
    details: { field: "prefix" },
  };
  request.mockResolvedValueOnce(Response.json({ error }, { status: 409 }));
  expect((await registry.call("library.copy", input, actor)).structuredContent).toEqual({
    code: error.code,
    message: error.message,
    field: "prefix",
  });
});

it("validates published component previews and refuses unexpected draft fields", async () => {
  const { request, actor, registry } = await setup();
  const source = {
    id: "0123456789ab",
    tag: "acme-card",
    name: "Card",
    props: [],
    slots: [],
    encapsulation: "light",
    template: "<div></div>",
    css: "",
    js: "",
  };
  const result = {
    updates: {
      following: false,
      pinned: null,
      latest: null,
      versions: [],
      changes: [
        {
          kind: "component",
          id: source.id,
          name: source.name,
          tag: source.tag,
          change: "added",
          before: null,
          after: source,
        },
      ],
    },
    usage: { instances: 1 },
  };
  request
    .mockResolvedValueOnce(Response.json(result))
    .mockResolvedValueOnce(Response.json({ ...result, draft: source }));
  expect((await registry.call("library.updates", target, actor)).structuredContent).toEqual(result);
  expect((await registry.call("library.updates", target, actor)).structuredContent).toMatchObject({
    code: "conflict",
  });
});
