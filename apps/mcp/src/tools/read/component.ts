import { ComponentId, componentSourceDocId, type Component } from "@virta/schema";
import { type Db } from "@virta/schema/db";
import { z } from "zod";
import { contentTarget, contentOwner, cursorOwner } from "../content-target";
import { defineTool, type ToolRegistry } from "../registry";
import { CursorInput, found, jsonResult, limitInput, pageOf, paging, type Paging } from "./common";
import { sessionComponents, versionSource, type LibraryComponent } from "./libraries";
import { clipSource, readSource } from "./sources";
import type { AgentSession } from "../../session/agent-session";

const LibraryInput = z
  .union([z.literal("project"), z.uuid()])
  .describe('"project" for the project\'s own library, or the id of a linked library');

const libraryKey = ({ library }: LibraryComponent) =>
  library.kind === "project" ? "0" : `1:${library.id}`;

/** A component as listed: identity, library and the names of its props, slots and variants. */
function summaryOf({ library, component }: LibraryComponent) {
  return {
    id: component.id,
    tag: component.tag,
    name: component.name,
    ...(component.category === undefined ? {} : { category: component.category }),
    ...(component.description === undefined ? {} : { description: component.description }),
    encapsulation: component.encapsulation,
    library,
    props: component.props.map((prop) => prop.name),
    slots: component.slots.map((slot) => slot.name),
    variantAxes: (component.variants ?? []).map(({ name, values }) => ({ name, values })),
    variants: (component.variants ?? []).map((axis) => axis.name),
  };
}

/** The paging of `component.list`: its cursor holds to one project, library and search. */
export function componentPaging(
  projectId: string,
  filters: { library?: string | undefined; query?: string | undefined },
  options: { cursor?: string | undefined; limit: number },
): Paging {
  const needle = filters.query?.toLowerCase() ?? null;
  return paging("components", [projectId, filters.library ?? null, needle], options);
}

/**
 * Components of the project's library and of the libraries linked to it (12 · Tools,
 * `component.list`), optionally of one library or matching a text, paged by library and id.
 */
export async function componentPage(
  db: Db,
  session: AgentSession,
  page: Paging,
  filters: { library?: string | undefined; query?: string | undefined },
) {
  const project = await session.project();
  const needle = filters.query?.toLowerCase();
  const matching = (await sessionComponents(db, project, session, filters.library)).filter(
    (entry) =>
      needle === undefined ||
      entry.component.tag.includes(needle) ||
      entry.component.name.toLowerCase().includes(needle) ||
      (entry.component.category ?? "").toLowerCase().includes(needle),
  );
  const selected = pageOf(page, matching, (entry) => `${libraryKey(entry)}|${entry.component.id}`);
  return {
    total: matching.length,
    components: selected.items.map(summaryOf),
    nextCursor: selected.nextCursor,
  };
}

/**
 * One component with its props, slots, variants and sources (12 · Tools, `component.get`): a
 * project component's sources live, a linked library's as published in the version the project
 * reads.
 */
export async function componentDetail(
  db: Db,
  session: AgentSession,
  componentId: string,
  library: string,
) {
  const project = await session.project();
  const entry = found(
    (await sessionComponents(db, project, session, library)).find(
      (candidate) => candidate.component.id === componentId,
    ),
    "Component",
  );
  const component: Component = entry.component;
  let source: { fields: Record<string, string>; truncated: string[] } | null = null;
  if (entry.library.kind !== "linked") {
    source = await readSource<"template" | "css" | "js">(
      db,
      session,
      "component",
      componentSourceDocId(session.rootDocId, component.id),
    );
  } else if (entry.versionId !== undefined) {
    const published = await versionSource(db, entry.versionId, component.id);
    source = published ? clipSource(published) : null;
  }
  return {
    library: entry.library,
    component,
    source: source?.fields ?? null,
    ...(source && source.truncated.length > 0 ? { truncated: source.truncated } : {}),
  };
}

export function registerComponentTools(registry: ToolRegistry, deps: { db: Db }): void {
  registry.register(
    defineTool({
      name: "component.list",
      title: "List components",
      description:
        "List a workspace draft by libraryId (library scope) or project and linked components by projectId, with tags, props, slots, variant names and variantAxes with every value. Filter by library or text; paged: pass nextCursor back as cursor.",
      input: z.strictObject({
        ...contentTarget,
        library: LibraryInput.optional(),
        query: z.string().min(1).max(200).describe("Matches tag, name or category").optional(),
        cursor: CursorInput.optional(),
        limit: limitInput(100, 500),
      }),
      draftTarget: true,
      permission: "read",
      annotations: { readOnlyHint: true },
      handler: async ({ projectId, libraryId, library, query, cursor, limit }, { session }) => {
        // The cursor is checked before anything is read.
        const page = componentPaging(
          cursorOwner({ projectId, libraryId }),
          { library, query },
          { cursor, limit },
        );
        return jsonResult(
          await componentPage(
            deps.db,
            await session(contentOwner({ projectId, libraryId })),
            page,
            { library, query },
          ),
        );
      },
    }),
  );
  registry.register(
    defineTool({
      name: "component.get",
      title: "Get a component",
      description:
        "One component: props, slots, variant axes and, for the project's own components, its template, CSS and JS.",
      input: z.strictObject({
        ...contentTarget,
        componentId: ComponentId.describe("Component id"),
        library: LibraryInput.default("project"),
      }),
      draftTarget: true,
      permission: "read",
      annotations: { readOnlyHint: true },
      handler: async ({ projectId, libraryId, componentId, library }, { session }) =>
        jsonResult(
          await componentDetail(
            deps.db,
            await session(contentOwner({ projectId, libraryId })),
            componentId,
            library,
          ),
        ),
    }),
  );
}
