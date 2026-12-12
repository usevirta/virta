import {
  ProjectSettings,
  resolveProjectRole,
  type BoardId,
  type PageId,
  type ProjectDocAccessor,
  type ProjectRole,
} from "@virta/schema";
import {
  projectMembersOverride,
  projects,
  workspaceMembers,
  workspaces,
  type Db,
} from "@virta/schema/db";
import { ForbiddenError } from "@virta/schema/errors";
import { readBoards, readImports } from "@virta/schema/ops";
import { and, asc, eq, gt, isNull, or } from "drizzle-orm";
import * as Y from "yjs";
import { z } from "zod";
import { defineTool, type McpActor, type ToolRegistry } from "../registry";
import {
  capped,
  CursorInput,
  encodeCursor,
  found,
  jsonResult,
  limitInput,
  MAX_LINKED_LIBRARIES,
  MAX_STRUCTURE_ITEMS,
  paging,
  ProjectIdInput,
} from "./common";
import { linkedLibraries } from "./libraries";
import type { AgentSession } from "../../session/agent-session";

export type ProjectSummary = {
  id: string;
  name: string;
  slug: string;
  role: ProjectRole;
  archived: boolean;
};

const PROJECT_LIST = "projects";

/** The credential's workspace as the caller sees it, or `forbidden` once they left it. */
export async function workspaceOf(
  db: Db,
  actor: McpActor,
): Promise<{ id: string; name: string; slug: string; role: string }> {
  const [row] = await db
    .select({
      id: workspaces.id,
      name: workspaces.name,
      slug: workspaces.slug,
      role: workspaceMembers.role,
    })
    .from(workspaces)
    .innerJoin(
      workspaceMembers,
      and(
        eq(workspaceMembers.workspaceId, workspaces.id),
        eq(workspaceMembers.userId, actor.userId),
      ),
    )
    .where(eq(workspaces.id, actor.workspaceId));
  return found(row, "Workspace");
}

/**
 * The projects of the credential's workspace (members see every project of their workspace, an
 * override only lowers their role), by name, paged with a keyset cursor. Archived projects are
 * left out unless asked for.
 */
export async function listProjects(
  db: Db,
  actor: McpActor,
  options: { cursor?: string | undefined; limit: number; includeArchived?: boolean },
): Promise<{ projects: ProjectSummary[]; nextCursor: string | null }> {
  const scope = [actor.workspaceId, options.includeArchived === true];
  const page = paging(PROJECT_LIST, scope, options);
  // The cursor carries the last project's id; its name (the sort key) is read back here.
  let after: { name: string; id: string } | null = null;
  if (page.after !== null) {
    const id = z.uuid().safeParse(page.after);
    const [last] = id.success
      ? await db
          .select({ name: projects.name, id: projects.id })
          .from(projects)
          .where(and(eq(projects.id, id.data), eq(projects.workspaceId, actor.workspaceId)))
      : [];
    after = found(last, "The cursor's project");
  }
  const rows = await db
    .select({
      id: projects.id,
      name: projects.name,
      slug: projects.slug,
      archivedAt: projects.archivedAt,
      workspaceRole: workspaceMembers.role,
      override: projectMembersOverride.role,
    })
    .from(projects)
    .innerJoin(
      workspaceMembers,
      and(
        eq(workspaceMembers.workspaceId, projects.workspaceId),
        eq(workspaceMembers.userId, actor.userId),
      ),
    )
    .leftJoin(
      projectMembersOverride,
      and(
        eq(projectMembersOverride.projectId, projects.id),
        eq(projectMembersOverride.userId, actor.userId),
      ),
    )
    .where(
      and(
        eq(projects.workspaceId, actor.workspaceId),
        options.includeArchived === true ? undefined : isNull(projects.archivedAt),
        after === null
          ? undefined
          : or(
              gt(projects.name, after.name),
              and(eq(projects.name, after.name), gt(projects.id, after.id)),
            ),
      ),
    )
    .orderBy(asc(projects.name), asc(projects.id))
    .limit(options.limit + 1);
  const selected = rows.slice(0, options.limit);
  const summaries = selected.flatMap((row) => {
    const role = resolveProjectRole(row.workspaceRole, null, row.override);
    return role === null
      ? []
      : [
          {
            id: row.id,
            name: row.name,
            slug: row.slug,
            role,
            archived: row.archivedAt !== null,
          },
        ];
  });
  const last = selected.at(-1);
  return {
    projects: summaries,
    nextCursor:
      rows.length > options.limit && last ? encodeCursor(PROJECT_LIST, scope, last.id) : null,
  };
}

/**
 * The structure of a project (12 · Tools, `project.get`): settings, boards, pages and the
 * libraries it uses, read live through the agent session. Each list is capped and flagged.
 */
export async function projectStructure(db: Db, session: AgentSession) {
  const project = await session.project();
  const [row] = await db
    .select({
      name: projects.name,
      slug: projects.slug,
      archivedAt: projects.archivedAt,
      workspaceRole: workspaceMembers.role,
      override: projectMembersOverride.role,
    })
    .from(projects)
    .leftJoin(
      workspaceMembers,
      and(
        eq(workspaceMembers.workspaceId, projects.workspaceId),
        eq(workspaceMembers.userId, session.actor.userId),
      ),
    )
    .leftJoin(
      projectMembersOverride,
      and(
        eq(projectMembersOverride.projectId, projects.id),
        eq(projectMembersOverride.userId, session.actor.userId),
      ),
    )
    .where(eq(projects.id, session.projectId));
  const info = found(row, "Project");
  // The role as it is now: an override may have changed since the session started.
  const role = resolveProjectRole(info.workspaceRole, null, info.override);
  if (role === null) throw new ForbiddenError("No access to the project");
  const settings = ProjectSettings.safeParse(project.meta.get("settings"));
  const boards = capped(readBoards(project), MAX_STRUCTURE_ITEMS);
  const pages = capped(pageEntries(project), MAX_STRUCTURE_ITEMS);
  const snapshots = snapshotCounts(project);
  const linked = capped(
    await linkedLibraries(db, session.projectId, session.workspaceId, MAX_LINKED_LIBRARIES + 1),
    MAX_LINKED_LIBRARIES,
  );
  return {
    id: session.projectId,
    name: info.name,
    slug: info.slug,
    role,
    archived: info.archivedAt !== null,
    defaultFont: settings.data?.defaultFont ?? null,
    writeTailwind: settings.data?.visualEditor.writeTailwind ?? false,
    imports: readImports(project),
    breakpoints: settings.success ? settings.data.breakpoints : [],
    defaultBreakpointId: settings.success ? settings.data.defaultBreakpointId : null,
    boards: boards.items.map((board) => boardCounts(project, board.id, board.name)),
    pages: pages.items.map(({ id, name, kind }) => ({
      id,
      name,
      kind,
      title: project.pages.get(id as PageId)?.meta.title ?? null,
      snapshotCount: snapshots.get(id) ?? 0,
    })),
    libraries: [
      {
        kind: "project",
        componentCount: project.library.record("components")?.size ?? 0,
      },
      ...linked.items.map((library) => ({
        kind: "linked",
        id: library.id,
        name: library.name,
        version: library.version?.number ?? null,
        pinned: library.pinned,
      })),
    ],
    truncated: {
      boards: boards.truncated,
      pages: pages.truncated,
      libraries: linked.truncated,
    },
  };
}

/** Node, frame and flow counts of a board, read from the stored maps without parsing nodes. */
function boardCounts(project: ProjectDocAccessor, id: BoardId, name: string) {
  const content = project.boards.at(id);
  const nodes = content?.record("nodes");
  let frames = 0;
  for (const node of nodes?.y.values() ?? []) {
    if (node instanceof Y.Map && node.get("type") === "frame") frames += 1;
  }
  return {
    id,
    name,
    nodeCount: nodes?.size ?? 0,
    frameCount: frames,
    flowCount: content?.record("flows")?.size ?? 0,
  };
}

const PageFields = z.object({ name: z.string(), kind: z.string() });

/** Every page's id, name and kind, by name, read from the stored maps (no page is parsed). */
function pageEntries(project: ProjectDocAccessor): { id: string; name: string; kind: string }[] {
  const pages: { id: string; name: string; kind: string }[] = [];
  for (const [id, entry] of project.pages.y.entries()) {
    if (!(entry instanceof Y.Map)) continue;
    const stored = entry as Y.Map<unknown>;
    const fields = PageFields.safeParse({ name: stored.get("name"), kind: stored.get("kind") });
    if (fields.success) pages.push({ id, ...fields.data });
  }
  return pages.sort((a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1));
}

/** How many snapshots each page has, in one pass that reads only their page ids. */
function snapshotCounts(project: ProjectDocAccessor): Map<string, number> {
  const counts = new Map<string, number>();
  for (const stored of project.snapshots.y.values()) {
    const pageId: unknown = stored instanceof Y.Map ? stored.get("pageId") : undefined;
    if (typeof pageId === "string") counts.set(pageId, (counts.get(pageId) ?? 0) + 1);
  }
  return counts;
}

export function registerProjectTools(registry: ToolRegistry, deps: { db: Db }): void {
  registry.register(
    defineTool({
      name: "project.list",
      title: "List projects",
      description:
        "Projects of the workspace the credential belongs to, by name, with your role on each. Paged: pass nextCursor back as cursor.",
      input: z.strictObject({
        cursor: CursorInput.optional(),
        limit: limitInput(50, 200),
        includeArchived: z.boolean().default(false).describe("Also list archived projects"),
      }),
      permission: "read",
      annotations: { readOnlyHint: true },
      handler: async ({ cursor, limit, includeArchived }, { actor }) =>
        jsonResult(await listProjects(deps.db, actor, { cursor, limit, includeArchived })),
    }),
  );
  registry.register(
    defineTool({
      name: "project.get",
      title: "Get a project",
      description:
        "Structure of a project: imports, breakpoints, boards (with node, frame and flow counts), pages (with snapshot counts) and the libraries it uses.",
      input: z.strictObject({ projectId: ProjectIdInput }),
      permission: "read",
      annotations: { readOnlyHint: true },
      handler: async ({ projectId }, { session }) =>
        jsonResult(await projectStructure(deps.db, await session(projectId))),
    }),
  );
}
