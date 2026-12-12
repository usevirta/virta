import { compileComponents } from "@virta/components/definition";
import { expandHtml } from "@virta/components/expand";
import { detach } from "@virta/render/html-ops";
import { copyDetachedStyles } from "@virta/render/managed-css";
import {
  MAX_INITIAL_SOURCE,
  ComponentId,
  ComponentTag,
  PageId,
  readComponents,
  Vid,
  componentSourceDoc,
  componentSourceDocId,
  createComponent,
  forkComponent,
  forkTag,
  refreshPartVids,
  newId,
  validateComponentTag,
  replaceInstanceTag,
  unforkComponent,
  type ComponentSource,
  type NewComponent,
} from "@virta/schema";
import { docs, type Db } from "@virta/schema/db";
import { ConflictError, DomainError, ForbiddenError } from "@virta/schema/errors";
import { readBreakpointSettings } from "@virta/schema/ops";
import { applyEdits, collectVidElements } from "@virta/schema/vid";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { workspaceApi, type AgentApi } from "../../lib/agent-api";
import { reconcilePageHtml, writeSource } from "../../lib/page-write";
import { contentTarget, contentOwner } from "../content-target";
import { found, jsonResult, MAX_SOURCE_CHARS } from "../read/common";
import { libraryComponents, sessionComponents, versionSource } from "../read/libraries";
import { assertSourceSize, ownsSource, readSource } from "../read/sources";
import { defineTool, type ToolRegistry } from "../registry";
import { assertWrite, changeProject, invalid, writeHints } from "./common";
import { inSequence, whileLocked } from "./page";
import type { AgentSession } from "../../session/agent-session";

const field = z.string().max(MAX_SOURCE_CHARS);
const Sources = z.strictObject({
  template: field.optional(),
  css: field.optional(),
  js: field.optional(),
});
type Patch = z.output<typeof Sources>;

function merged(current: ComponentSource, patch: Patch): ComponentSource {
  const template =
    patch.template === undefined
      ? current.template
      : reconcilePageHtml(current.template, patch.template).html;
  if (template.length > MAX_SOURCE_CHARS) throw invalid("Component template too large");
  return { template, css: patch.css ?? current.css, js: patch.js ?? current.js };
}

async function publish(
  db: Db,
  agent: AgentSession,
  input: NewComponent,
  source: ComponentSource,
  from?: ComponentId,
) {
  const root = await agent.project();
  const linked = await libraryComponents(db, root, agent.projectId, agent.workspaceId);
  const scope = {
    otherTags: linked
      .filter((entry) => entry.library.kind !== "project")
      .map((entry) => entry.component.tag),
  };
  const id = componentSourceDocId(agent.rootDocId, input.id);
  return whileLocked(agent, id, async () => {
    await db
      .insert(docs)
      .values({ id, kind: "component", ownerId: agent.projectId, parentDocId: agent.rootDocId });
    let linkedLocally = false;
    try {
      await agent.transact(
        id,
        (doc) => {
          const target = componentSourceDoc(doc);
          for (const key of target.fields) target.replace(key, source[key], "agent");
        },
        { objectId: id },
      );
      await changeProject(db, agent, (project) => {
        const result = from
          ? forkComponent(project, from, input, scope, "agent")
          : createComponent(project, input, scope, "agent");
        if (!result.ok) throw invalid(result.error);
        linkedLocally = true;
      });
    } catch (error) {
      if (!linkedLocally || error instanceof ForbiddenError)
        await db.delete(docs).where(eq(docs.id, id));
      throw error;
    }
  });
}

export function registerComponentWrites(registry: ToolRegistry, deps: AgentApi & { db: Db }) {
  const { db } = deps;
  const identity = { tag: ComponentTag.max(200), name: z.string().trim().min(1).max(200) };
  const initial = z.string().max(MAX_INITIAL_SOURCE).optional();
  for (const tool of ["component.create", "library.addComponent"] as const)
    registry.register(
      defineTool({
        name: tool,
        title: "Create a component",
        description:
          tool === "component.create"
            ? "Create a project or draft master and initialize its sources."
            : "Create a global library draft master with initial template, CSS and JavaScript.",
        draftTarget: true,
        permission: tool === "component.create" ? "write" : "library",
        annotations: writeHints(false),
        input:
          tool === "component.create"
            ? z.strictObject({ ...contentTarget, ...identity, sources: Sources.optional() })
            : z.strictObject({
                libraryId: z.uuid(),
                ...identity,
                sources: z
                  .strictObject({ template: initial, css: initial, js: initial })
                  .optional(),
              }),
        handler: async (input, ctx) => {
          const { tag, name, sources, libraryId } = input;
          const agent = await ctx.session(contentOwner(input));
          await assertWrite(db, agent);
          const componentId = newId<"ComponentId">();
          if (libraryId)
            return inSequence(agent, async () => {
              const root = await agent.project();
              const error = validateComponentTag(
                tag,
                root.library.get("prefix"),
                readComponents(root).map((component) => component.tag),
              );
              if (error) throw invalid(error);
              const source = {
                template: sources?.template ?? "",
                css: sources?.css ?? "",
                js: sources?.js ?? "",
              };
              if (Object.values(source).some((value) => value.length > MAX_INITIAL_SOURCE))
                throw invalid("Component source too large");
              await workspaceApi(deps, ctx, "library.addComponent", {
                libraryId,
                componentId,
                source,
              });
              await changeProject(db, agent, (draft) => {
                const result = createComponent(
                  draft,
                  { id: componentId, tag, name, slots: [{ name: "" }] },
                  {},
                  "agent",
                );
                if (!result.ok) throw invalid(result.error);
              });
              return jsonResult({ componentId });
            });
          await inSequence(agent, () =>
            publish(
              db,
              agent,
              { id: componentId, tag, name },
              merged({ template: "", css: "", js: "" }, sources ?? {}),
            ),
          );
          return jsonResult({ componentId });
        },
      }),
    );
  registry.register(
    defineTool({
      name: "component.update",
      title: "Edit a component",
      description:
        "Replace selected master source fields. For an instance choose apply, fork, or detach. For linked-library instances, set library to the library UUID and choose fork or detach. To apply to a global master, target libraryId and supply instance.projectId. Detach expands the template and its managed styles into the page.",
      draftTarget: true,
      permission: "write",
      annotations: writeHints(true),
      input: z.strictObject({
        ...contentTarget,
        componentId: ComponentId,
        library: z.union([z.literal("project"), z.uuid()]).default("project"),
        sources: Sources,
        instance: z
          .strictObject({ projectId: z.uuid().optional(), pageId: PageId, vid: Vid })
          .optional(),
        onInstanceEdit: z.enum(["apply", "fork", "detach"]).optional(),
      }),
      handler: async (
        { projectId, libraryId, componentId, sources, instance, onInstanceEdit, library },
        { session },
      ) => {
        if (Boolean(instance) !== Boolean(onInstanceEdit) || !Object.keys(sources).length)
          throw invalid("Supply source fields and an explicit choice for an instance");
        const agent = await session(contentOwner({ projectId, libraryId }));
        await assertWrite(db, agent);
        return inSequence(agent, async () => {
          const project = await agent.project();
          const entries = await sessionComponents(db, project, agent, library);
          const entry = found(
            entries.find((candidate) => candidate.component.id === componentId),
            "Component",
          );
          const master = entry.component;
          const local = entry.library.kind !== "linked";
          if (!local && (!instance || onInstanceEdit === "apply"))
            throw new ForbiddenError("The session cannot edit a global library draft");
          const id = componentSourceDocId(agent.rootDocId, componentId);
          if (local) {
            found((await ownsSource(db, agent, "component", id)) ? id : null, "Component source");
            await assertSourceSize(db, "component", id);
          }
          const apply = () =>
            whileLocked(agent, id, async () => {
              await agent.transact(
                id,
                (doc) => {
                  const target = componentSourceDoc(doc);
                  const next = merged(target.toJSON(), sources);
                  for (const key of target.fields)
                    if (sources[key] !== undefined) target.replace(key, next[key], "agent");
                },
                { objectId: id },
              );
              return jsonResult({ componentId });
            });
          if (!instance) return apply();
          if (libraryId) {
            if (!instance.projectId || onInstanceEdit !== "apply")
              throw invalid("Draft instance edits require apply and instance.projectId");
            const context = await session(instance.projectId);
            const linked = await context.project();
            const published = found(
              (
                await libraryComponents(
                  db,
                  linked,
                  instance.projectId,
                  context.workspaceId,
                  libraryId,
                )
              ).find((e) => e.component.id === componentId),
              "Linked master",
            );
            const page = found(linked.pages.get(instance.pageId), "Page");
            const read = found(
              await readSource<"html">(db, context, "page", page.sourceDocId),
              "Page source",
            );
            if (read.truncated.length) throw invalid("Page source too large");
            const hosts = collectVidElements(read.fields.html).filter(
              (el) => el.attribute?.value === instance.vid,
            );
            if (hosts.length !== 1 || hosts[0]?.tagName !== published.component.tag)
              throw invalid("Instance does not match the master");
            return apply();
          }
          if (instance.projectId && instance.projectId !== projectId)
            throw invalid("Instance project mismatch");
          const page = found(project.pages.get(instance.pageId), "Page");
          found(
            (await ownsSource(db, agent, "page", page.sourceDocId)) ? page.sourceDocId : null,
            "Page source",
          );
          return whileLocked(agent, page.sourceDocId, async () => {
            const read = found(
              await readSource<"html" | "managedCss">(db, agent, "page", page.sourceDocId),
              "Page source",
            );
            if (read.truncated.length) throw invalid("Page source too large");
            const html = read.fields.html;
            const hosts = collectVidElements(html).filter(
              (el) => el.attribute?.value === instance.vid,
            );
            if (hosts.length !== 1 || hosts[0]?.tagName !== master.tag)
              throw invalid("Instance does not match the master");
            if (onInstanceEdit === "apply") return apply();
            const source = local
              ? await readSource<keyof ComponentSource>(db, agent, "component", id)
              : null;
            if (source?.truncated.length) throw invalid("Component source too large");
            const published = entry.versionId
              ? await versionSource(db, entry.versionId, componentId)
              : null;
            const current = found(source?.fields ?? published, "Component source");
            if (Object.values(current).some((value) => value.length > MAX_SOURCE_CHARS))
              throw invalid("Component source too large");
            const next = merged(current, sources);
            const save = async (
              value: string,
              detached?: { generated: readonly string[]; managedCss: string },
            ) => {
              if (value.length > MAX_SOURCE_CHARS) throw invalid("Page source too large");
              await writeSource(
                db,
                agent,
                page.sourceDocId,
                instance.pageId,
                { html: value },
                "replace",
                read.baseHash,
                false,
                detached,
              );
            };
            if (onInstanceEdit === "detach") {
              if (sources.js !== undefined)
                throw invalid("Detached markup cannot carry master JavaScript");
              const compiled = compileComponents([{ ...master, ...next }]).components;
              const definition = compiled.get(master.tag);
              if (!definition) throw invalid("Invalid component definition");
              let expanded;
              try {
                expanded = detach(html, instance.vid, ({ html: fragment }) => ({
                  html: expandHtml(fragment, compiled, { markers: true, shallow: true }).html,
                  encapsulation: definition.encapsulation,
                  attributes: new Set(definition.observedAttributes),
                }));
              } catch {
                throw invalid("The instance cannot be detached");
              }
              const cloned = copyDetachedStyles(
                read.fields.managedCss,
                next.css,
                expanded.managed,
                instance.vid,
                readBreakpointSettings(project),
              );
              await save(expanded.html, { generated: expanded.created, managedCss: cloned.css });
              return jsonResult({ pageId: instance.pageId, vid: instance.vid });
            }
            const forkId = newId<"ComponentId">();
            const prefix = project.library.get("prefix");
            const base = master.tag.startsWith(prefix + "-")
              ? master.tag
              : prefix + "-" + master.tag;
            if (validateComponentTag(base + "-copy", prefix, []) !== null)
              throw invalid("Invalid project library prefix");
            const tag = forkTag(project, base);
            const edits = replaceInstanceTag(html, instance.vid, tag);
            if (!edits) throw new ConflictError("Instance cannot be retagged");
            await publish(
              db,
              agent,
              { ...master, id: forkId, tag, name: master.name + " copy", previewSnapshotIds: [] },
              refreshPartVids(next),
              local ? componentId : undefined,
            );
            try {
              await save(applyEdits(html, edits));
            } catch (error) {
              // Only unwind a definite refusal. A lost acknowledgement may have retagged the page.
              if (!(error instanceof DomainError)) throw error;
              await changeProject(db, agent, (root) => unforkComponent(root, forkId, "agent"));
              await db
                .delete(docs)
                .where(eq(docs.id, componentSourceDocId(agent.rootDocId, forkId)));
              throw error;
            }
            return jsonResult({ componentId: forkId });
          });
        });
      },
    }),
  );
}
