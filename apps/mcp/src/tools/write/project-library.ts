import {
  agentInputs,
  ComponentId,
  ComponentSlot,
  PropDef,
  VariantAxis,
  SnapshotId,
  COMPONENT_ITEM_KINDS,
  readComponent,
  updateComponentMeta,
  setComponentEncapsulation,
  addComponentItem,
  removeComponentItem,
  moveComponentItem,
  updateComponentItem,
  removeComponentPreviewSnapshot,
  addComponentPreviewSnapshot,
  moveComponentPreviewSnapshot,
  componentSourceDocId,
  deleteCountedComponent,
  projectDoc,
  migrateDoc,
  writeComponent,
  newId,
  type ComponentResult,
  type ProjectDocAccessor,
} from "@virta/schema";
import { ConflictError } from "@virta/schema/errors";
import * as Y from "yjs";
import { z } from "zod";
import { workspaceApi, type AgentApi } from "../../lib/agent-api";
import { contentTarget, contentOwner } from "../content-target";
import { found, jsonResult } from "../read/common";
import { defineTool, type ToolRegistry } from "../registry";
import { assertWrite, changeProject, checkSize, invalid, writeHints } from "./common";
import { inSequence, whileLocked } from "./page";
import type { Db } from "@virta/schema/db";

export const Metadata = z.strictObject({
  ...contentTarget,
  componentId: ComponentId,
  name: z.string().trim().min(1).max(200).optional(),
  description: z.string().nullable().optional(),
  category: z.string().nullable().optional(),
  encapsulation: z.enum(["light", "shadow"]).optional(),
  props: z.array(PropDef.strict()).max(250).optional(),
  slots: z.array(ComponentSlot.strict()).max(250).optional(),
  variants: z.array(VariantAxis.strict()).max(250).optional(),
  previewSnapshotIds: z.array(SnapshotId).max(250).optional(),
});

function checked<T extends object>(result: ComponentResult<T>) {
  if (!result.ok) throw invalid(result.error);
  return result;
}

function applyMetadata(root: ProjectDocAccessor, input: z.output<typeof Metadata>) {
  const { componentId: id, encapsulation, previewSnapshotIds: previews } = input;
  const current = found(readComponent(root, id), "Component");
  checked(updateComponentMeta(root, id, input, "agent"));
  if (encapsulation) checked(setComponentEncapsulation(root, id, encapsulation, "agent"));
  // Release names first, including across props and variant axes sharing an attribute.
  for (const kind of COMPONENT_ITEM_KINDS) {
    const items = input[kind];
    if (!items) continue;
    const retained = new Map(
      items.flatMap((item) => (item.id ? [[item.id, item.name] as const] : [])),
    );
    if (retained.size !== items.filter((item) => item.id).length)
      throw invalid("Duplicate item id");
    for (const item of current[kind] ?? []) {
      const key = found(item.id, "Item");
      if (!retained.has(key)) checked(removeComponentItem(root, id, kind, key, "agent"));
      else if (retained.get(key) !== item.name)
        checked(
          updateComponentItem(
            root,
            id,
            kind,
            key,
            { name: "temp-" + newId().toLowerCase() },
            "agent",
          ),
        );
    }
  }
  for (const kind of COMPONENT_ITEM_KINDS) {
    const items = input[kind];
    if (!items) continue;
    let before: string | null = null;
    for (const { id: key, ...fields } of [...items].reverse()) {
      if (key) {
        checked(updateComponentItem(root, id, kind, key, fields, "agent"));
        checked(moveComponentItem(root, id, kind, key, before, "agent"));
        before = key;
      } else before = checked(addComponentItem(root, id, kind, fields, "agent", before)).itemId;
    }
  }
  if (previews) {
    if (new Set(previews).size !== previews.length) throw invalid("Duplicate preview");
    const old = current.previewSnapshotIds ?? [];
    for (const key of old)
      if (!previews.includes(key)) checked(removeComponentPreviewSnapshot(root, id, key, "agent"));
    let before: SnapshotId | null = null;
    for (const key of [...previews].reverse()) {
      checked(
        old.includes(key)
          ? moveComponentPreviewSnapshot(root, id, key, before, "agent")
          : addComponentPreviewSnapshot(root, id, key, "agent", before),
      );
      before = key;
    }
  }
  return found(readComponent(root, id), "Component");
}

export function editMetadata(root: ProjectDocAccessor, input: z.output<typeof Metadata>) {
  checkSize(input);
  // Yjs transactions cannot roll back. Validate the entire ordered edit on a detached copy.
  const copy = new Y.Doc();
  try {
    migrateDoc(copy);
    const draft = projectDoc(copy);
    writeComponent(draft, found(readComponent(root, input.componentId), "Component"), "agent");
    applyMetadata(draft, input);
  } finally {
    copy.destroy();
  }
  return applyMetadata(root, input);
}

export function registerProjectLibrary(registry: ToolRegistry, deps: AgentApi & { db: Db }) {
  for (const [name, title, description, permission] of [
    [
      "asset.usages",
      "Find asset usages",
      "List references by asset or for a single project asset.",
      "read",
    ],
    [
      "component.instances",
      "Find component instances",
      "Count all uses or list page locations with a vid for one master.",
      "read",
    ],
    [
      "asset.delete",
      "Delete an asset",
      "Deletes an unused asset. force also deletes used project assets.",
      "write",
    ],
    [
      "asset.alias",
      "Set or delete an alias",
      "Set redirects the alias to assetId. Delete removes the alias.",
      "write",
    ],
    [
      "import.git",
      "Manage Git imports",
      "Create, inspect, rebuild, update ref or entry, or remove a Git import. Remove deletes its published imports.",
      "git",
    ],
  ] as const) {
    registry.register(
      defineTool({
        name,
        title,
        description,
        permission,
        annotations:
          permission === "read"
            ? { readOnlyHint: true }
            : { ...writeHints(true), openWorldHint: permission === "git" },
        input: agentInputs[name],
        handler: async (input, ctx) => {
          await ctx.session(input.projectId);
          return jsonResult(await workspaceApi(deps, ctx, name, input));
        },
      }),
    );
  }
  registry.register(
    defineTool({
      name: "component.updateMeta",
      title: "Edit component metadata",
      description:
        "Edit a project or draft master. Supplied lists replace their order and membership. Include item IDs to keep existing items.",
      draftTarget: true,
      permission: "write",
      annotations: writeHints(true),
      input: Metadata,
      handler: async (input, { session }) =>
        jsonResult(
          await changeProject(deps.db, await session(contentOwner(input)), (root) =>
            editMetadata(root, input),
          ),
        ),
    }),
  );
  registry.register(
    defineTool({
      name: "component.delete",
      title: "Delete a component",
      description: "Delete a project or draft master. force leaves live instances unresolved.",
      draftTarget: true,
      permission: ["write", "lock"],
      annotations: writeHints(true),
      input: z.strictObject({
        ...contentTarget,
        componentId: ComponentId,
        force: z.boolean().optional(),
      }),
      handler: async ({ force, ...input }, ctx) => {
        const agent = await ctx.session(contentOwner(input));
        await assertWrite(deps.db, agent);
        return inSequence(agent, () =>
          whileLocked(agent, componentSourceDocId(agent.rootDocId, input.componentId), async () => {
            const tag = found(
              readComponent(await agent.project(), input.componentId),
              "Component",
            ).tag;
            const { instances } = input.projectId
              ? await workspaceApi(deps, ctx, "component.count", {
                  projectId: input.projectId,
                  componentId: input.componentId,
                })
              : { instances: 0 };
            if (instances && !force) return jsonResult({ deleted: false, instances });
            await changeProject(deps.db, agent, (root) => {
              if (readComponent(root, input.componentId)?.tag !== tag)
                throw new ConflictError("Component changed during count");
              checked(deleteCountedComponent(root, input.componentId, "agent"));
            });
            return jsonResult({ deleted: true, instances });
          }),
        );
      },
    }),
  );
}
