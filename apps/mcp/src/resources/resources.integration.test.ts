import { randomUUID } from "node:crypto";
import { libraries } from "@virta/schema/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { startReadHarness, TOKENS, type ReadHarness } from "../testing/read-harness";
import type { Client } from "@modelcontextprotocol/client";

const NodeShape = z.looseObject({
  id: z.string(),
  type: z.string(),
  z: z.number().int(),
  x: z.number(),
  y: z.number(),
  w: z.number(),
  h: z.number(),
  rotation: z.number(),
  locked: z.boolean(),
});

const ProjectShape = z.strictObject({
  id: z.uuid(),
  name: z.string(),
  slug: z.string(),
  role: z.string(),
  archived: z.boolean(),
  breakpoints: z.array(z.looseObject({ id: z.string(), width: z.number() })),
  defaultBreakpointId: z.string().nullable(),
  defaultFont: z.string().nullable(),
  imports: z.array(z.looseObject({})),
  writeTailwind: z.boolean(),
  boards: z.array(
    z.strictObject({
      id: z.string(),
      name: z.string(),
      nodeCount: z.number(),
      frameCount: z.number(),
      flowCount: z.number(),
    }),
  ),
  pages: z.array(
    z.strictObject({
      id: z.string(),
      name: z.string(),
      kind: z.string(),
      title: z.string().nullable(),
      snapshotCount: z.number(),
    }),
  ),
  libraries: z.array(z.looseObject({ kind: z.enum(["project", "linked"]) })),
  truncated: z.strictObject({ boards: z.boolean(), pages: z.boolean(), libraries: z.boolean() }),
});

describe("MCP resources", () => {
  let harness: ReadHarness;
  let client: Client;

  const read = async (uri: string) => {
    const result = await client.readResource({ uri });
    return result.contents;
  };
  const readJson = async (uri: string): Promise<unknown> => {
    const [content] = await read(uri);
    if (!content || !("text" in content)) throw new Error(`no text content for ${uri}`);
    expect(content).toMatchObject({ uri, mimeType: "application/json" });
    return JSON.parse(content.text);
  };

  beforeAll(async () => {
    harness = await startReadHarness(4);
    client = await harness.connect();
  }, 120_000);

  afterAll(async () => {
    await harness.close();
  });

  it("lists the resource templates, and the projects and libraries of the credential's workspace", async () => {
    const { seeded } = harness;
    const { resourceTemplates } = await client.listResourceTemplates();
    expect(resourceTemplates.map((template) => template.uriTemplate).sort()).toEqual([
      "virta://libraries/{id}/components",
      "virta://projects/{id}",
      "virta://projects/{id}/boards/{boardId}",
      "virta://projects/{id}/guide",
      "virta://projects/{id}/pages/{pageId}",
      "virta://projects/{id}/tokens",
    ]);
    const { resources } = await client.listResources();
    const uris = resources.map((resource) => resource.uri);
    expect(uris).toEqual(
      expect.arrayContaining([
        "virta://workspaces",
        `virta://projects/${seeded.project}`,
        `virta://libraries/${seeded.library}/components`,
      ]),
    );
    expect(uris.join(" ")).not.toContain(seeded.otherProject);
    expect(uris.join(" ")).not.toContain(seeded.otherLibrary);
  });

  it("keeps local copies out of workspace library discovery", async () => {
    const { db, seeded } = harness;
    const id = randomUUID();
    await db.insert(libraries).values({
      id,
      scope: "project",
      projectId: seeded.project,
      workspaceId: seeded.workspace,
      docId: seeded.projectDoc,
      name: "Local copy",
      prefix: "acme-local",
    });
    const uri = `virta://libraries/${id}/components`;
    const { resources } = await client.listResources();
    expect(resources.map((resource) => resource.uri)).not.toContain(uri);
    await expect(read(uri)).rejects.toMatchObject({ code: -32602, data: { uri } });
  });

  it("serves the editing guide with the project's tokens and pinned component contracts", async () => {
    const uri = `virta://projects/${harness.seeded.project}/guide`;
    const [content] = await read(uri);
    expect(content).toMatchObject({ uri, mimeType: "text/plain" });
    const guide = content && "text" in content && content.text;
    expect(guide).not.toContain("--private-ink");
    expect(guide).not.toContain("sec-private");
    expect(guide).toMatchInlineSnapshot(`
"Start with session.whoami for the current workspace, role and effective scopes. Use workspace.get and member.list with read. audit.list requires members and admin permission. Check tools/list for registered actions and destructiveHint before making changes. Each call needs all required grants and live permissions. Project restrictions can narrow them further.

Request only the scopes needed. projects, guests and shareLinks require project creation rights. members and overrides require member management rights. library and libraryPublish require global library edit rights. export and git require export and Git connection rights respectively. These scopes require explicit consent. Never request credentials, change your own privileges or edit the workspace import allowlist.

Use project.list and project.get to find imports, boards and pages. Inspect board.get, flow.list, snapshot.list and snapshot.get with read access. Read virta://projects/{id}/pages/{pageId} for the page name, kind, metadata, attachments and sources. HTML is body content, CSS and JS are authored sources, and managedCss belongs to the visual editor and is read-only. Edit authored CSS only.

Create a version in Virta before large changes. page.create and page.update need write scope and project edit permission. Writing sources also needs lock scope. page.update takes a temporary lock. For a sequence, use page.lock, keep the same session active for renewal, then call page.unlock. A locked result identifies the holder. For a patch, pass the page's baseHash and a unified diff per changed source field. On conflict, read the page again.

Preserve existing data-vid attributes. Leave new elements without vids so the server can assign them. Review orphaned_refs before retrying with force. Editing a generated page detaches it from its wireframe.

Read wireframe.read before wireframe.generate (wireframe, write and lock scopes). Send one page per screen key, using @media for breakpoint differences. Preserve {{placeholders}} and use the exact library tag and attributes for component blocks. Put data-wf="<blockId>" on each link source element. Generation converts markers to flows, strips the attributes and reports unlinkedConnectorIds. Use side-by-side to keep existing work. For replace, supply proposalId and review detached edits before using force.

Use var(--…) for tokenized values and report values the tokens do not cover. Inspect modes and styles with tokens.get. Prefer available components and inspect their contracts with component.list and component.get. Reference assets as asset://<id> or asset://@<alias>.

Project catalog
{"tokens":["--color-bg","--color-brand-accent","--color-brand-primary","--color-line","--color-text"],"components":[{"tag":"acme-card","props":[],"slots":[]},{"tag":"site-button","props":["label"],"slots":[]}],"truncated":false}"
`);
  });

  it("counts one resources/list request as one read call", async () => {
    const before = await harness.readerCalls();
    await client.listResources();
    expect(await harness.readerCalls()).toBe(before + 1);
  });

  it("lists no library or project to a caller who is not a member of the workspace", async () => {
    const outsider = await harness.connect(TOKENS.outsider);
    const { resources } = await outsider.listResources();
    expect(resources.map((resource) => resource.uri)).toEqual(["virta://workspaces"]);
  });

  it("reads the credential's workspace only", async () => {
    expect(await readJson("virta://workspaces")).toEqual({
      workspaces: [
        {
          id: harness.seeded.workspace,
          name: "Studio",
          slug: expect.any(String) as string,
          role: "editor",
        },
      ],
    });
  });

  it("reads a project's structure", async () => {
    const { seeded } = harness;
    const project = ProjectShape.parse(await readJson(`virta://projects/${seeded.project}`));
    expect(project).toMatchObject({ id: seeded.project, name: "Site", role: "editor" });
    expect(project.boards).toEqual([
      { id: seeded.board, name: "Main", nodeCount: 4, frameCount: 2, flowCount: 1 },
      { id: seeded.emptyBoard, name: "Scratch", nodeCount: 0, frameCount: 0, flowCount: 0 },
    ]);
    expect(project.pages).toEqual([
      { id: seeded.page, name: "Home", kind: "screen", title: "Welcome", snapshotCount: 2 },
      { id: seeded.hugePage, name: "Huge", kind: "screen", title: null, snapshotCount: 0 },
    ]);
    expect(project.libraries).toEqual([
      { kind: "project", componentCount: 1 },
      { kind: "linked", id: seeded.library, name: "Acme UI", version: 1, pinned: true },
    ]);
  });

  it("reads a board's nodes in stacking order with their content", async () => {
    const { seeded } = harness;
    const board = z
      .strictObject({
        id: z.string(),
        name: z.string(),
        nodeCount: z.number(),
        flowCount: z.number(),
        nodes: z.array(NodeShape),
        truncated: z.boolean(),
      })
      .parse(await readJson(`virta://projects/${seeded.project}/boards/${seeded.board}`));
    expect(board).toMatchObject({ name: "Main", nodeCount: 4, flowCount: 1, truncated: false });
    expect(board.nodes.map((node) => [node.id, node.z])).toEqual([
      [seeded.frames.left, 0],
      [seeded.frames.right, 1],
      [seeded.sticky, 2],
      [seeded.text, 3],
    ]);
    expect(board.nodes[1]).toMatchObject({
      type: "frame",
      pageId: seeded.page,
      snapshotId: seeded.snapshot,
      x: 2000,
    });
    const sticky = board.nodes[2];
    expect(sticky?.["textTruncated"]).toBe(true);
    expect((sticky?.["text"] as string).length).toBe(2_000);
  });

  it("reads a page's metadata and sources", async () => {
    const { seeded } = harness;
    expect(await readJson(`virta://projects/${seeded.project}/pages/${seeded.page}`)).toEqual({
      id: seeded.page,
      name: "Home",
      kind: "screen",
      meta: { title: "Welcome", tags: [] },
      datasets: {},
      deterministic: false,
      allowFrames: false,
      attachments: [],
      baseHash: expect.stringMatching(/^[0-9a-f]{64}$/) as string,
      html: seeded.pageHtml,
      css: "h1 { color: var(--color-text); }",
      js: "",
      managedCss: "",
      truncated: [],
    });
  });

  it("closes a page's source document once read, and refuses an oversized one unopened", async () => {
    const { seeded } = harness;
    await readJson(`virta://projects/${seeded.project}/pages/${seeded.page}`);
    expect(harness.collabClients.length).toBeGreaterThan(0);
    expect(harness.collabClients.some((collab) => collab.isOpen(seeded.pageSourceDoc))).toBe(false);
    const huge = `virta://projects/${seeded.project}/pages/${seeded.hugePage}`;
    await expect(read(huge)).rejects.toMatchObject({
      code: -32602,
      data: { code: "validation", issues: [{ code: "too_large" }] },
    });
    expect(harness.collabClients.some((collab) => collab.isOpen(seeded.hugeSourceDoc))).toBe(false);
  });

  it("reads the tokens as JSON and as generated CSS", async () => {
    const { seeded } = harness;
    const uri = `virta://projects/${seeded.project}/tokens`;
    const contents = await read(uri);
    expect(contents.map((content) => content.mimeType)).toEqual(["application/json", "text/css"]);
    const [json, css] = contents.map((content) => ("text" in content ? content.text : ""));
    const tokens = z
      .strictObject({
        collections: z.array(z.looseObject({ id: z.string(), variableCount: z.number() })),
        variables: z.array(
          z.looseObject({ id: z.string(), collectionId: z.string(), cssName: z.string() }),
        ),
        styles: z.looseObject({ text: z.array(z.unknown()) }),
        truncated: z.strictObject({
          collections: z.boolean(),
          variables: z.boolean(),
          css: z.boolean(),
        }),
      })
      .parse(JSON.parse(json ?? ""));
    expect(tokens.collections).toEqual([
      expect.objectContaining({ id: seeded.collection, name: "Colors", variableCount: 5 }),
    ]);
    expect(tokens.variables.map((variable) => variable.cssName).sort()).toEqual([
      "--color-bg",
      "--color-brand-accent",
      "--color-brand-primary",
      "--color-line",
      "--color-text",
    ]);
    expect(css).toContain("--color-brand-primary: #000000;");
  });

  it("reads a library's components at its latest published version", async () => {
    const { seeded } = harness;
    const library = z
      .strictObject({
        id: z.uuid(),
        name: z.string(),
        scope: z.enum(["workspace", "project"]),
        version: z.number().nullable(),
        components: z.array(z.looseObject({ id: z.string(), tag: z.string() })),
        truncated: z.boolean(),
      })
      .parse(await readJson(`virta://libraries/${seeded.library}/components`));
    expect(library).toMatchObject({ name: "Acme UI", scope: "workspace", version: 2 });
    expect(library.components.map((component) => component.tag).sort()).toEqual([
      "acme-badge",
      "acme-card",
    ]);
  });

  it("refuses a project or library outside the credential's workspace with forbidden", async () => {
    const { seeded } = harness;
    for (const uri of [
      `virta://projects/${seeded.otherProject}`,
      `virta://projects/${seeded.otherProject}/boards/${seeded.board}`,
      `virta://projects/${seeded.otherProject}/pages/${seeded.page}`,
      `virta://projects/${seeded.otherProject}/tokens`,
      `virta://libraries/${seeded.otherLibrary}/components`,
    ]) {
      await expect(read(uri), uri).rejects.toMatchObject({
        code: -32001,
        data: { code: "forbidden" },
      });
    }
  });

  it("answers resource not found for unknown or malformed targets", async () => {
    const { seeded } = harness;
    for (const uri of [
      `virta://projects/${randomUUID()}`,
      "virta://projects/not-a-uuid",
      `virta://projects/${seeded.project}/boards/zzzzzzzzzzzz`,
      `virta://projects/${seeded.project}/pages/zzzzzzzzzzzz`,
      `virta://libraries/${randomUUID()}/components`,
    ]) {
      await expect(read(uri), uri).rejects.toMatchObject({ code: -32602, data: { uri } });
    }
  });

  it("needs the read scope", async () => {
    const writer = await harness.connect(TOKENS.writer);
    await expect(writer.readResource({ uri: "virta://workspaces" })).rejects.toMatchObject({
      data: { code: "forbidden" },
    });
  });
});
