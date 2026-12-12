import { randomUUID } from "node:crypto";
import { AssetId, CollectionId, ComponentId, componentSourceDocId, newId } from "@virta/schema";
import { assetAliases, assets, projects, projectMembersOverride } from "@virta/schema/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { MAX_UPLOAD_BYTES } from "../../lib/asset-download";
import {
  libraryTemplate,
  startReadHarness,
  TOKENS,
  type ReadHarness,
} from "../../testing/read-harness";
import type { Client } from "@modelcontextprotocol/client";

describe("project library tools", () => {
  let h: ReadHarness;
  let editor: Client;
  let reader: Client;
  const assetId = randomUUID();
  const uploadId = randomUUID();
  const answer = (value: unknown) => Promise.resolve(Response.json(value));
  const requests: string[] = [];
  let requestFailure: Response | undefined;
  let putFailure: Response | undefined;
  beforeAll(async () => {
    h = await startReadHarness(6, (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/agent-api/")) {
        expect(new Headers(init?.headers).get("authorization")).toBe("Bearer " + TOKENS.designer);
        if (url.endsWith("/component.count")) return answer({ instances: 2 });
        if (url.endsWith("/component.instances"))
          return answer({ counts: { [h.seeded.component]: 2 } });
        if (url.endsWith("/asset.alias")) return answer({ alias: "mark", assetId });
        if (url.endsWith("/asset.delete"))
          return answer({ deleted: false, usages: [{ kind: "page", via: ["id"] }] });
      }
      if (url === "https://store.test/upload") {
        expect(init?.headers).toEqual({ "content-type": "application/json" });
        expect(init?.method).toBe("PUT");
        expect(init?.body).toEqual(new Uint8Array(Buffer.from("{}")));
        requests.push("put");
        return Promise.resolve(putFailure ?? new Response(null));
      }
      expect(new Headers(init?.headers).get("authorization")).toMatch(/^Bearer [\w-]{43}$/);
      if (url.endsWith("/urls"))
        return answer({
          limits: { maxBytes: { file: 12345 } },
          ids: { [assetId]: { url: "https://render.test/a", expiresAt: "2030-01-01T00:00:00Z" } },
        });
      if (url.endsWith("/request")) {
        requests.push("request");
        if (requestFailure) return Promise.resolve(requestFailure);
        return answer({
          status: "upload",
          uploadId,
          upload: {
            url: "https://store.test/upload",
            headers: { "content-type": "application/json" },
          },
        });
      }
      expect(url).toMatch(/\/confirm$/);
      requests.push("confirm");
      return answer({ id: assetId, status: "ready" });
    });
    editor = await h.connect(TOKENS.editor);
    reader = await h.connect(TOKENS.reader);
    await h.db.insert(assets).values({
      id: assetId,
      workspaceId: h.seeded.workspace,
      projectId: h.seeded.project,
      createdBy: h.seeded.user,
      kind: "file",
      name: "data",
      mime: "application/json",
      size: 2,
      sha256: "a".repeat(64),
      storageKey: "data",
    });
  }, 120000);
  beforeEach(async () => {
    requests.length = 0;
    requestFailure = undefined;
    putFailure = undefined;
    await h.endSessions();
  });
  afterAll(async () => {
    await h.close();
  });
  const call = async (name: string, args: Record<string, unknown>, client = editor) =>
    (await client.callTool({ name, arguments: { projectId: h.seeded.project, ...args } }))
      .structuredContent;
  const upload = {
    name: "data.json",
    kind: "file",
    mime: "application/json",
    data: { type: "base64", value: "e30=" },
  };
  it("writes project masters under their source locks", async () => {
    const args = { name: "Card", tag: "site-card", sources: { template: "<div>Card</div>" } };
    const { componentId } = z
      .object({ componentId: ComponentId })
      .parse(await call("component.create", args));
    expect(
      await call("component.update", { componentId, sources: { css: "div { color: red }" } }),
    ).toEqual({ componentId });
    expect(await call("component.get", { componentId })).toMatchObject({
      source: { css: "div { color: red }" },
    });
    expect(
      await call("component.update", {
        componentId,
        instance: { pageId: h.seeded.page, vid: "abcd1234" },
        sources: { css: "" },
      }),
    ).toMatchObject({ code: "validation" });
    const lockId = componentSourceDocId(h.seeded.projectDoc, componentId);
    const grant = await h.locks.acquire(h.seeded.project, lockId, {
      actorId: h.seeded.user,
      actorKind: "user",
      actorName: "Ada",
    });
    try {
      expect(await call("component.update", { componentId, sources: { css: "" } })).toMatchObject({
        code: "locked",
        holder: "Ada",
      });
    } finally {
      await h.locks.release(h.seeded.project, lockId, h.seeded.user, grant.token);
    }
  });
  async function instancePage(tag: string) {
    const page = await call("page.create", {
      name: "Controls",
      sources: { html: `<${tag}></${tag}><${tag}></${tag}>` },
    });
    const { pageId } = z.object({ pageId: z.string() }).parse(page);
    const html = async () => {
      const reply = await editor.readResource({
        uri: `virta://projects/${h.seeded.project}/pages/${pageId}`,
      });
      const [content] = reply.contents;
      if (!content || !("text" in content)) throw new Error("Missing page");
      return z.object({ html: z.string() }).parse(JSON.parse(content.text)).html;
    };
    const [first, second] = [...(await html()).matchAll(/data-vid="([a-z0-9]{8})"/g)].map(
      (match) => match[1],
    );
    expect(first).toBeTruthy();
    expect(second).toBeTruthy();
    return { pageId, html, first, second };
  }

  it("refuses direct edits to a linked master", async () => {
    expect(
      await call("component.update", {
        library: h.seeded.library,
        componentId: h.seeded.libraryComponents.v1,
        sources: { css: "" },
      }),
    ).toMatchObject({ code: "forbidden" });
  });

  it("refuses to apply an instance edit to a linked master", async () => {
    const { pageId, first } = await instancePage("acme-card");
    expect(
      await call("component.update", {
        library: h.seeded.library,
        componentId: h.seeded.libraryComponents.v1,
        sources: { css: "" },
        instance: { pageId, vid: first },
        onInstanceEdit: "apply",
      }),
    ).toMatchObject({ code: "forbidden" });
  });

  it("forks and detaches from the pinned publication", async () => {
    const { pageId, first, second, html } = await instancePage("acme-card");
    const master = { library: h.seeded.library, componentId: h.seeded.libraryComponents.v1 };
    const fork = z.object({ componentId: ComponentId }).parse(
      await call("component.update", {
        ...master,
        sources: { css: ".card { color: red }" },
        instance: { pageId, vid: first },
        onInstanceEdit: "fork",
      }),
    );
    expect(fork.componentId).not.toBe(master.componentId);
    expect(await call("component.get", fork)).toMatchObject({
      source: { template: libraryTemplate(1), css: ".card { color: red }" },
    });
    expect(await html()).toContain("<site-acme-card-copy");
    expect(
      await call("component.update", {
        ...master,
        sources: { css: "" },
        instance: { pageId, vid: second },
        onInstanceEdit: "detach",
      }),
    ).toMatchObject({ pageId, vid: second });
    const result = await html();
    expect(result).toContain("card v1");
    expect(result).not.toContain("<acme-card");
    expect(await call("component.get", master)).toMatchObject({
      source: { template: libraryTemplate(1), css: "" },
    });
  });

  it("cannot update another project's component", async () => {
    expect(
      await call("component.update", {
        componentId: h.seeded.otherComponent,
        sources: { css: "" },
      }),
    ).toMatchObject({ code: "not_found" });
  });

  it("reports missing and unlinked component IDs as not found", async () => {
    for (const target of [
      { componentId: newId<"ComponentId">() },
      { library: h.seeded.library, componentId: h.seeded.libraryComponents.v2 },
    ]) {
      expect(await call("component.update", { ...target, sources: { css: "" } })).toMatchObject({
        code: "not_found",
      });
    }
  });

  it("applies, forks and detaches the selected instance", async () => {
    const { pageId, html, first, second } = await instancePage("site-button");
    const update = (vid: string | undefined, onInstanceEdit: string, template: string) =>
      call("component.update", {
        componentId: h.seeded.component,
        instance: { pageId, vid },
        onInstanceEdit,
        sources: { template },
      });
    expect(await update(first, "apply", "<button>Apply</button>")).toMatchObject({
      componentId: h.seeded.component,
    });
    const fork = z
      .object({ componentId: ComponentId })
      .parse(await update(first, "fork", "<button>Fork</button>"));
    expect(fork.componentId).not.toBe(h.seeded.component);
    expect(await html()).toContain("<site-button-copy");
    expect(await update(second, "detach", "<button>Detached</button>")).toMatchObject({
      pageId,
      vid: second,
    });
    expect(await html()).toContain("Detached");
    expect(await call("component.get", { componentId: h.seeded.component })).toMatchObject({
      source: { template: expect.stringContaining("Apply") as string },
    });
  });
  it("validates and changes token records through the shared operations", async () => {
    const op = async (operation: Record<string, unknown>) => call("tokens.update", { operation });
    const { collectionId } = z
      .object({ collectionId: CollectionId })
      .parse(await op({ action: "collection.create", name: "Spacing" }));
    expect(
      await op({ action: "collection.rename", collectionId, name: "Distances" }),
    ).toMatchObject({ action: "collection.rename" });
    expect(
      await op({ action: "variable.create", collectionId, name: "gap", type: "number" }),
    ).toHaveProperty("variableId");
    expect(await op({ action: "collection.delete", collectionId })).toMatchObject({
      action: "collection.delete",
    });
  });
  it("edits variable metadata and duplicates a collection without a source lock", async () => {
    const writer = await h.connect(TOKENS.writerWithoutLock);
    const op = (operation: Record<string, unknown>) => call("tokens.update", { operation }, writer);
    const { collectionId } = z
      .object({ collectionId: CollectionId })
      .parse(await op({ action: "collection.create", name: "Brand" }));
    const { variableId } = z
      .object({ variableId: z.string() })
      .parse(await op({ action: "variable.create", collectionId, name: "ink", type: "color" }));
    for (const [action, value] of [
      ["variable.scopes", ["fill"]],
      ["variable.describe", "Primary ink"],
      ["variable.cssName", "--brand-ink"],
      ["variable.hide", true],
    ] as const) {
      expect(await op({ action, collectionId, variableId, value })).toEqual({ variableId });
    }
    const copy = z
      .object({ collectionId: CollectionId })
      .parse(await op({ action: "collection.duplicate", collectionId }));
    expect(copy.collectionId).not.toBe(collectionId);
    expect(await call("tokens.get", copy, writer)).toMatchObject({ total: 1 });
  });
  describe("design tools", () => {
    let designer: Client;
    beforeAll(async () => {
      designer = await h.connect(TOKENS.designer);
    });
    const design = (name: string, args: Record<string, unknown>, client?: Client) =>
      call(name, args, client ?? designer);
    it("bridges counts and aliases and refuses in-use deletions", async () => {
      expect(await design("component.instances", {})).toEqual({
        counts: { [h.seeded.component]: 2 },
      });
      expect(await design("component.delete", { componentId: h.seeded.component })).toEqual({
        deleted: false,
        instances: 2,
      });
      expect(await design("asset.alias", { op: "set", alias: "mark", assetId })).toEqual({
        alias: "mark",
        assetId,
      });
      expect(await design("asset.delete", { assetId })).toMatchObject({
        deleted: false,
        usages: [{ kind: "page" }],
      });
    });
    it("edits component metadata and previews tokens before applying them", async () => {
      const componentId = h.seeded.component;
      const patch = {
        componentId,
        category: "Controls",
        props: [{ name: "label", type: "string" }],
      };
      expect(await design("component.updateMeta", patch)).toMatchObject({ category: "Controls" });
      expect(await design("component.get", { componentId }, reader)).toMatchObject({
        component: { category: "Controls", props: patch.props },
      });
      const input = {
        format: "tailwind",
        mode: "merge",
        content: "@theme { --color-moss: #128856; }",
      };
      const before = await design("tokens.get", {});
      expect(await design("tokens.import", { ...input, dryRun: true })).toMatchObject({
        applied: false,
      });
      expect(await design("tokens.get", {})).toEqual(before);
      expect(await design("tokens.import", input)).toMatchObject({ applied: true });
      await h.db
        .insert(projectMembersOverride)
        .values({ projectId: h.seeded.project, userId: h.seeded.user, role: "viewer" });
      try {
        expect(await design("component.updateMeta", patch)).toMatchObject({ code: "forbidden" });
        const exporter = await h.connect(TOKENS.exporter);
        expect(await design("tokens.export", { format: "css" }, exporter)).toMatchObject({
          text: expect.stringContaining("#128856") as string,
        });
      } finally {
        await h.db
          .delete(projectMembersOverride)
          .where(eq(projectMembersOverride.projectId, h.seeded.project));
      }
    });

    it("checks origins before writing and pins ready assets", async () => {
      const style = randomUUID();
      await h.db.insert(assets).values({
        id: style,
        workspaceId: h.seeded.workspace,
        projectId: h.seeded.project,
        createdBy: h.seeded.user,
        kind: "style",
        name: "app.css",
        mime: "text/css",
        size: 5,
        sha256: "b".repeat(64),
        storageKey: "app.css",
      });
      const input = { kind: "css", assetId: style };
      const before = await design("project.get", {});
      expect(
        await design("import.add", { ...input, origins: ["https://unlisted.example"] }),
      ).toMatchObject({ code: "validation" });
      expect(await design("project.get", {})).toEqual(before);
      const { importId } = z
        .object({ importId: z.string() })
        .parse(await design("import.add", input));
      const imports = z
        .object({ imports: z.array(z.unknown()) })
        .parse(await design("project.get", {})).imports;
      expect(imports).toContainEqual({
        id: importId,
        entry: { ...input, sha256: "b".repeat(64), name: "app.css" },
      });
      expect(await design("import.update", { importId, enabled: false })).toEqual({});
      expect(await design("import.update", { importId, remove: true })).toEqual({});
    });
  });
  it("uploads through a signed ticket and exposes scoped metadata and attachments", async () => {
    expect(await call("asset.upload", upload)).toMatchObject({ uri: `asset://${assetId}` });
    expect(requests).toEqual(["request", "put", "confirm"]);
    expect(await call("asset.list", {}, reader)).toMatchObject({
      assets: expect.arrayContaining([
        expect.objectContaining({
          id: assetId,
          url: "https://render.test/a",
          expiresAt: "2030-01-01T00:00:00Z",
        }),
      ]) as unknown[],
    });
    expect(await call("asset.get", { assetId }, reader)).toMatchObject({
      name: "data",
      status: "ready",
      limits: { maxBytes: { file: 12345 } },
      url: "https://render.test/a",
      expiresAt: "2030-01-01T00:00:00Z",
    });
    expect(await call("page.attach", { pageId: h.seeded.page, assetId })).toEqual({
      pageId: h.seeded.page,
      assetId,
    });
    expect(
      await call("asset.upload", {
        ...upload,
        data: { type: "url", value: "https://127.0.0.1/data" },
      }),
    ).toMatchObject({ code: "validation" });
    expect(await call("asset.get", { assetId: AssetId.parse(randomUUID()) })).toMatchObject({
      code: "not_found",
    });
  });
  it("rejects pending and other-project attachments in the same workspace", async () => {
    const { workspace: workspaceId, user: createdBy, project, page: pageId } = h.seeded;
    const other = randomUUID();
    await h.db
      .insert(projects)
      .values({ id: other, workspaceId, createdBy, name: "Sibling", slug: "sibling" });
    for (const [projectId, status] of [
      [project, "pending"],
      [other, "ready"],
    ] as const) {
      const id = randomUUID();
      await h.db.insert(assets).values({
        id,
        workspaceId,
        createdBy,
        projectId,
        status,
        kind: "file",
        name: "private",
        mime: upload.mime,
        size: 2,
        sha256: "a".repeat(64),
        storageKey: "data",
      });
      expect(await call("page.attach", { pageId, assetId: id })).toMatchObject({
        code: "not_found",
      });
    }
  });

  it("rejects disallowed MIME types before requesting a ticket", async () => {
    expect(await call("asset.upload", { ...upload, mime: "text/html" })).toMatchObject({
      code: "validation",
      message: "Media type not allowed for asset kind",
    });
    expect(requests).toEqual([]);
  });

  it("checks decoded size even when the base64 length fits", async () => {
    // The HTTP body limit applies before base64 decoding, so exercise tools/call directly.
    const result = await h.callAsEditor("asset.upload", {
      ...upload,
      projectId: h.seeded.project,
      data: { type: "base64", value: Buffer.alloc(MAX_UPLOAD_BYTES + 1).toString("base64") },
    });
    expect(result.structuredContent).toMatchObject({
      code: "validation",
      message: "Invalid asset size",
    });
    expect(requests).toEqual([]);
  });

  it("caps aliases and reports truncation", async () => {
    await h.db.insert(assetAliases).values(
      Array.from({ length: 2001 }, (_, i) => ({
        projectId: h.seeded.project,
        assetId,
        alias: `file-${String(i)}`,
      })),
    );
    const list = z
      .object({
        truncated: z.boolean(),
        assets: z.array(z.object({ id: z.string(), aliases: z.array(z.string()) })),
      })
      .parse(await call("asset.list", {}, reader));
    expect(list.truncated).toBe(true);
    expect(list.assets.find((row) => row.id === assetId)?.aliases).toHaveLength(2000);
  });

  it.each([
    [200, "Asset API request returned an invalid response"],
    [502, "Asset API request failed (HTTP 502)"],
  ] as const)("maps a non-JSON ticket response with HTTP %i", async (status, message) => {
    requestFailure = new Response("unexpected", { status });
    expect(await call("asset.upload", upload)).toMatchObject({ code: "conflict", message });
    expect(requests).toEqual(["request"]);
  });

  it("preserves API domain errors", async () => {
    const error = { code: "forbidden", message: "Upload refused" };
    requestFailure = Response.json({ error }, { status: 403 });
    expect(await call("asset.upload", upload)).toMatchObject(error);
  });

  it("stops before confirmation when storage rejects the PUT", async () => {
    putFailure = new Response(null, { status: 503 });
    expect(await call("asset.upload", upload)).toMatchObject({
      code: "conflict",
      message: "Asset storage PUT failed (HTTP 503)",
    });
    expect(requests).toEqual(["request", "put"]);
  });

  it("enforces project, scope and input boundaries per tool", async () => {
    for (const [name, args] of Object.entries({
      "component.create": { name: "Card", tag: "site-card" },
      "component.update": { componentId: h.seeded.component, sources: { css: "" } },
      "tokens.update": { operation: { action: "collection.create", name: "Test" } },
      "asset.upload": upload,
      "page.attach": { pageId: h.seeded.page, assetId },
      "asset.list": {},
      "asset.get": { assetId },
    })) {
      if (!["asset.list", "asset.get"].includes(name))
        expect(await call(name, args, reader)).toMatchObject({ code: "forbidden" });
      expect(await call(name, { ...args, projectId: h.seeded.otherProject })).toMatchObject({
        code: "forbidden",
      });
      expect(await call(name, { ...args, extra: 1 })).toMatchObject({ code: "validation" });
    }
  });
});
