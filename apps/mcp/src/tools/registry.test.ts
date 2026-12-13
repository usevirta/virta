import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport, McpServer } from "@modelcontextprotocol/server";
import { effectiveScopes, MCP_SCOPES, type McpScope, type PROJECT_ROLES } from "@virta/schema";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { registerAll } from "./register-all";
import { defineResource, defineTool, ToolRegistry, type McpActor } from "./registry";
import type { Db } from "@virta/schema/db";

const actor: McpActor = {
  userId: "u1",
  workspaceId: "w1",
  scopes: ["read"],
  credentialId: "t1",
  credentialKind: "api_token",
  clientName: "Laptop",
};

const echo = defineTool({
  name: "stub.echo",
  title: "Echo",
  description: "Echo",
  input: z.object({ text: z.string() }),
  permission: "read",
  handler: ({ text }) => Promise.resolve({ content: [{ type: "text", text }] }),
});

describe("ToolRegistry", () => {
  it("checks every required scope on each tools/list request", async () => {
    const registry = new ToolRegistry().register(echo).register({
      ...echo,
      name: "stub.edit",
      permission: ["write", "lock"],
    });
    let current: McpActor = { ...actor, scopes: ["read", "write"] };
    const server = new McpServer({ name: "test", version: "1" });
    registry.install(server, () => current);
    const client = new Client({ name: "test", version: "1" });
    const [local, remote] = InMemoryTransport.createLinkedPair();
    await server.connect(remote);
    await client.connect(local);
    try {
      expect((await client.listTools()).tools.map(({ name }) => name)).toEqual(["stub_echo"]);
      current = { ...actor, scopes: ["write", "lock"] };
      expect((await client.listTools()).tools.map(({ name }) => name)).toEqual(["stub_edit"]);
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("requires every scope before dispatch and during step-up", async () => {
    const registry = new ToolRegistry().register({
      ...echo,
      permission: ["library", "libraryPublish"],
    });
    const message = { method: "tools/call", params: { name: echo.name } };
    expect(registry.missingScope(message, ["library"])).toBe("libraryPublish");
    expect(registry.missingScope(message, ["libraryPublish"])).toBe("library");
    expect(
      (await registry.call(echo.name, { text: "ok" }, { ...actor, scopes: ["library"] }))
        .structuredContent,
    ).toMatchObject({ code: "forbidden" });
    expect(
      (
        await registry.call(
          echo.name,
          { text: "ok" },
          { ...actor, scopes: ["library", "libraryPublish"] },
        )
      ).isError,
    ).toBeFalsy();
  });

  it("refuses a second tool with the same name", () => {
    const registry = new ToolRegistry().register(echo);
    expect(() => registry.register(echo)).toThrow(/already registered/);
  });

  it("runs the checks in order: caller, scope, input, then the handler", async () => {
    const registry = new ToolRegistry()
      .register(echo)
      .register({ ...echo, name: "stub.write", permission: "write" });
    expect((await registry.call("stub.echo", { text: 1 }, null)).structuredContent).toMatchObject({
      code: "unauthenticated",
    });
    expect((await registry.call("stub.write", { text: 1 }, actor)).structuredContent).toMatchObject(
      {
        code: "forbidden",
      },
    );
    expect((await registry.call("stub.echo", { text: 1 }, actor)).structuredContent).toMatchObject({
      code: "validation",
      issues: [{ path: ["text"] }],
    });
    expect(await registry.call("stub.echo", { text: "ok" }, actor)).toEqual({
      content: [{ type: "text", text: "ok" }],
    });
  });

  it("explains why project tools cannot open a session when disabled", async () => {
    const registry = new ToolRegistry().register({
      ...echo,
      handler: async (_, { session }) => {
        await session("p1");
        return { content: [] };
      },
    });
    expect(await registry.call("stub.echo", { text: "ok" }, actor)).toMatchObject({
      isError: true,
      structuredContent: {
        code: "conflict",
        message: "Agent sessions are disabled: COLLAB_AGENT_TOKEN is not configured",
      },
    });
  });

  it("answers an unknown tool with not_found", async () => {
    expect((await new ToolRegistry().call("nope", {}, actor)).structuredContent).toMatchObject({
      code: "not_found",
    });
  });

  it("asks for the read scope to list or read resources once any is registered", () => {
    const read = { jsonrpc: "2.0", id: 1, method: "resources/read", params: { uri: "virta://x" } };
    const list = { jsonrpc: "2.0", id: 2, method: "resources/list" };
    expect(new ToolRegistry().missingScope(read, ["write"])).toBeNull();
    const registry = new ToolRegistry().registerResource(
      defineResource({
        name: "x",
        uri: "virta://x",
        title: "X",
        description: "X",
        mimeType: "application/json",
        variables: z.strictObject({}),
        read: (uri) => Promise.resolve([{ uri: uri.href, text: "{}" }]),
      }),
    );
    expect(registry.missingScope(read, ["write"])).toBe("read");
    expect(registry.missingScope([list], ["lock"])).toBe("read");
    expect(registry.missingScope(read, ["read"])).toBeNull();
  });

  it("refuses a second resource with the same URI or name", () => {
    const resource = defineResource({
      name: "x",
      uri: "virta://x",
      title: "X",
      description: "X",
      mimeType: "application/json",
      variables: z.strictObject({}),
      read: (uri) => Promise.resolve([{ uri: uri.href, text: "{}" }]),
    });
    const registry = new ToolRegistry().registerResource(resource);
    expect(() => registry.registerResource({ ...resource, name: "y" })).toThrow(/already/);
    expect(() => registry.registerResource({ ...resource, uri: "virta://y" })).toThrow(/already/);
  });
});

/**
 * The tools of 12 · MCP and the MX contracts, grouped by the scopes they require. A name missing
 * here or registered without being listed is a contract change that needs a decision.
 */
const CONTRACT: Record<string, readonly McpScope[]> = {
  // Reads: read.
  ...Object.fromEntries(
    `asset.get asset.list asset.usages board.get board.render comment.get comment.list
     comment.markRead comment.people component.get component.instances component.list flow.list
     library.get library.list library.updates lock.list member.list notification.list
     notification.read page.dom page.get page.render preferences.get preferences.update
     project.get project.list session.whoami snapshot.get snapshot.list tokens.get version.get
     version.list wireframe.read workspace.get`
      .split(/\s+/)
      .map((name) => [name, ["read"]]),
  ),
  // Project edits: write.
  ...Object.fromEntries(
    `asset.alias asset.delete asset.upload board.create board.delete board.update breakpoint.update
     component.create component.update component.updateMeta flow.create flow.delete flow.update
     font.set frame.duplicateAs iconSet.import import.add import.update library.acceptUpdate
     library.copy library.link library.pin library.unlink node.create node.delete node.duplicate
     node.group node.move node.reorder node.update page.attach page.create page.delete
     page.detach page.duplicate page.setDatasets page.updateMeta project.setSettings
     snapshot.create snapshot.repair snapshot.show snapshot.update startingPoint.update
     tokens.import tokens.update version.create version.delete version.restore
     version.restoreStatus version.update wireframe.edit wireframe.update workshop.timer
     workshop.vote`
      .split(/\s+/)
      .map((name) => [name, ["write"]]),
  ),
  "component.delete": ["write", "lock"],
  "page.update": ["write", "lock"],
  "page.lock": ["lock"],
  "page.unlock": ["lock"],
  "lock.request": ["lock"],
  "wireframe.adopt": ["wireframe", "write"],
  "wireframe.generate": ["wireframe", "write", "lock"],
  // One scope per group of the opt-in grants.
  ...Object.fromEntries(
    [
      "comment.create",
      "comment.react",
      "comment.reopen",
      "comment.reply",
      "comment.resolve",
      "comment.update",
    ].map((name) => [name, ["comment"]]),
  ),
  "project.create": ["projects"],
  "project.update": ["projects"],
  "project.archive": ["projects"],
  "guest.list": ["guests"],
  "guest.invite": ["guests"],
  "guest.update": ["guests"],
  "guest.remove": ["guests"],
  "shareLink.list": ["shareLinks"],
  "shareLink.create": ["shareLinks"],
  "shareLink.revoke": ["shareLinks"],
  "override.list": ["overrides"],
  "override.set": ["overrides"],
  "override.remove": ["overrides"],
  "audit.list": ["members"],
  "lock.forceRelease": ["members"],
  "member.add": ["members"],
  "member.resend": ["members"],
  "member.remove": ["members"],
  "member.setRole": ["members"],
  "workspace.rename": ["members"],
  "library.create": ["library"],
  "library.update": ["library"],
  "library.delete": ["library"],
  "library.addComponent": ["library"],
  "library.publish": ["libraryPublish"],
  "export.get": ["export"],
  "export.run": ["export"],
  "tokens.export": ["export"],
  "git.get": ["git"],
  "git.connect": ["git"],
  "git.disconnect": ["git"],
  "import.git": ["git"],
  "git.push": ["git", "export"],
};

const DESTRUCTIVE = [
  "asset.alias asset.delete board.delete breakpoint.update comment.update component.delete",
  "component.update component.updateMeta flow.delete flow.update font.set git.connect git.disconnect",
  "git.push guest.remove import.git import.update library.acceptUpdate library.copy library.delete",
  "library.unlink lock.forceRelease member.remove node.delete node.group node.move node.update",
  "page.delete page.detach page.setDatasets page.update page.updateMeta project.setSettings",
  "shareLink.revoke snapshot.repair snapshot.update startingPoint.update tokens.import",
  "tokens.update version.delete version.restore wireframe.adopt wireframe.edit wireframe.generate",
  "wireframe.update",
]
  .join(" ")
  .split(/\s+/)
  .sort();

/** Tools that reach outside Virta: invitations, publishing, Git, links and external downloads. */
const OPEN_WORLD = [
  "asset.upload",
  "git.connect",
  "git.get",
  "git.push",
  "guest.invite",
  "import.git",
  "library.publish",
  "member.add",
  "member.resend",
  "shareLink.create",
];

describe("tool registry against the MX contracts", () => {
  const registry = new ToolRegistry();
  registerAll(registry, { db: {} as Db, apiUrl: "http://api.invalid" });
  const tools = registry.list();
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  const scopesOf = (name: string): readonly McpScope[] => {
    const { permission } = byName.get(name)!;
    return typeof permission === "string" ? [permission] : permission;
  };

  it("registers every contract tool and nothing else", () => {
    expect(tools.map((tool) => tool.name).sort()).toEqual(Object.keys(CONTRACT).sort());
  });

  it("requires the scopes each contract names, all of them", () => {
    for (const [name, scopes] of Object.entries(CONTRACT)) {
      expect([name, [...scopesOf(name)].sort()]).toEqual([name, [...scopes].sort()]);
    }
    for (const tool of tools) {
      for (const scope of scopesOf(tool.name)) expect(MCP_SCOPES).toContain(scope);
    }
  });

  it("marks reads read only and never destructive", () => {
    for (const tool of tools) {
      const hints = tool.annotations ?? {};
      expect(typeof hints.readOnlyHint, tool.name).toBe("boolean");
      if (hints.readOnlyHint) expect(hints.destructiveHint ?? false, tool.name).toBe(false);
      else expect(typeof hints.destructiveHint, tool.name).toBe("boolean");
    }
  });

  it("sets destructiveHint on exactly the destructive tools and branches", () => {
    expect(
      tools
        .filter((tool) => tool.annotations?.destructiveHint === true)
        .map((tool) => tool.name)
        .sort(),
    ).toEqual(DESTRUCTIVE);
    // Every tool that deletes, removes, disconnects or restores says so. Clearing a project
    // restriction only widens access, so it is not one of them.
    for (const tool of tools.filter((tool) => tool.name !== "override.remove")) {
      if (/\.(delete|remove|revoke|disconnect|restore|forceRelease|unlink)$/.test(tool.name)) {
        expect(tool.annotations?.destructiveHint, tool.name).toBe(true);
      }
    }
  });

  it("sets openWorldHint on the tools that reach outside Virta", () => {
    expect(
      tools
        .filter((tool) => tool.annotations?.openWorldHint === true)
        .map((tool) => tool.name)
        .sort(),
    ).toEqual(OPEN_WORLD);
  });

  it("marks only repeatable calls idempotent", () => {
    expect(
      tools
        .filter((tool) => tool.annotations?.idempotentHint === true)
        .map((tool) => tool.name)
        .sort(),
    ).toEqual([
      "comment.resolve",
      "library.pin",
      "page.attach",
      "page.lock",
      "page.unlock",
      "project.archive",
    ]);
  });

  it("does not expose the excluded operations", () => {
    const excluded =
      /^(token|apiToken|oauth|auth|login|logout|magicLink|consent|session\.(end|logout|revoke)|billing|plan|subscription|figma|github|importOrigins|prototype|presence|follow|spotlight|branch|socket)\b/i;
    for (const tool of tools) {
      expect(tool.name, "token, OAuth, login and session administration").not.toMatch(excluded);
    }
    const names = new Set(byName.keys());
    for (const name of [
      "workspace.create",
      "workspace.delete",
      "workspace.leave",
      "workspace.setImportOrigins",
      "workspace.importOrigins",
      "project.delete",
      "member.leave",
      "shareLink.open",
      "shareLink.consume",
      "git.install",
      "git.callback",
    ]) {
      expect(names.has(name), name).toBe(false);
    }
    // No input takes credentials that the contracts keep out of reach.
    for (const tool of tools) {
      const shape = JSON.stringify(
        z.toJSONSchema(tool.input, { io: "input", unrepresentable: "any" }),
      );
      expect(shape, tool.name).not.toMatch(
        /figma[A-Za-z]*Token|personalToken|installationToken|apiTokenId|grantId/i,
      );
    }
    // Projects are archived, never deleted.
    expect(byName.get("project.archive")?.annotations?.idempotentHint).toBe(true);
  });

  describe("role matrix at the scope layer", () => {
    /** Tools a credential that was granted every scope may call under a role. */
    const reachable = (role: (typeof PROJECT_ROLES)[number]) => {
      const scopes = effectiveScopes(MCP_SCOPES, role);
      return tools
        .filter((tool) => scopesOf(tool.name).every((scope) => scopes.includes(scope)))
        .map((tool) => tool.name);
    };
    const ADMINISTRATION = [
      "audit.list",
      "guest.invite",
      "guest.update",
      "guest.remove",
      "library.publish",
      "lock.forceRelease",
      "member.add",
      "member.resend",
      "member.remove",
      "member.setRole",
      "override.set",
      "override.remove",
      "project.archive",
      "project.create",
      "shareLink.create",
      "workspace.rename",
    ];

    it("lets admins call every tool", () => {
      expect(reachable("admin").sort()).toEqual(tools.map((tool) => tool.name).sort());
    });

    it("keeps member and override administration to admins", () => {
      const editor = reachable("editor");
      for (const name of [
        "audit.list",
        "lock.forceRelease",
        "member.add",
        "member.resend",
        "member.remove",
        "member.setRole",
        "override.list",
        "override.set",
        "override.remove",
        "workspace.rename",
      ]) {
        expect(editor, name).not.toContain(name);
      }
      for (const name of [
        "project.create",
        "guest.invite",
        "shareLink.create",
        "library.publish",
        "git.push",
        "page.update",
        "export.run",
      ]) {
        expect(editor, name).toContain(name);
      }
    });

    it("limits viewers to reading, commenting and exporting", () => {
      const viewer = reachable("viewer");
      for (const name of [
        "project.get",
        "page.get",
        "comment.create",
        "comment.reply",
        "export.run",
        "tokens.export",
        "export.get",
      ]) {
        expect(viewer, name).toContain(name);
      }
      for (const name of [
        ...ADMINISTRATION,
        "page.update",
        "page.create",
        "node.create",
        "git.push",
        "git.get",
        "version.restore",
        "lock.request",
        "wireframe.generate",
        "library.create",
        "library.link",
      ]) {
        expect(viewer, name).not.toContain(name);
      }
    });

    it("lets guest-edit edit and export but never administer or use Git", () => {
      const guest = reachable("guest-edit");
      for (const name of [
        "page.update",
        "page.create",
        "node.create",
        "comment.create",
        "export.run",
        "wireframe.generate",
        "lock.request",
        "version.restore",
      ]) {
        expect(guest, name).toContain(name);
      }
      for (const name of [
        ...ADMINISTRATION,
        "git.get",
        "git.connect",
        "git.push",
        "import.git",
        "library.create",
        "library.addComponent",
      ]) {
        expect(guest, name).not.toContain(name);
      }
    });

    it("lets guest-comment comment and guest-view only read", () => {
      const commenter = reachable("guest-comment");
      expect(commenter).toContain("comment.create");
      expect(commenter).not.toContain("export.run");
      expect(commenter).not.toContain("page.update");
      const viewer = reachable("guest-view");
      expect(viewer).not.toContain("comment.create");
      expect(viewer.sort()).toEqual(
        tools
          .filter((tool) => scopesOf(tool.name).every((scope) => scope === "read"))
          .map((tool) => tool.name)
          .sort(),
      );
    });

    it("never lets a role below editor reach library drafts or publishing", () => {
      for (const role of ["viewer", "guest-edit", "guest-comment", "guest-view"] as const) {
        const names = reachable(role);
        for (const name of [
          "library.create",
          "library.update",
          "library.delete",
          "library.addComponent",
          "library.publish",
        ]) {
          expect(names, `${role} ${name}`).not.toContain(name);
        }
      }
    });

    it("ties every opt-in scope to the permission its role needs", () => {
      expect(effectiveScopes(["members", "overrides"], "editor")).toEqual(["read"]);
      expect(effectiveScopes(["libraryPublish", "git", "projects"], "editor")).toEqual([
        "read",
        "projects",
        "libraryPublish",
        "git",
      ]);
      expect(effectiveScopes(["export", "comment", "write"], "viewer")).toEqual([
        "read",
        "comment",
        "export",
      ]);
    });
  });
});
