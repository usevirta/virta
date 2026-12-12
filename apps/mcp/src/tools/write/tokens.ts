import {
  CollectionId,
  ModeId,
  VarId,
  VariableType,
  VariableScope,
  VariableValue,
  TextStyle,
  GridStyle,
  Effect,
  StyleId,
  MAX_EFFECTS_PER_STYLE,
  type ProjectDocAccessor,
} from "@virta/schema";
import * as ops from "@virta/tokens";
import { z } from "zod";
import { contentTarget, contentOwner } from "../content-target";
import { jsonResult } from "../read/common";
import { defineTool, type ToolRegistry } from "../registry";
import { changeProject, checkSize, writeHints } from "./common";
import { registerTokenTransfer } from "./token-transfer";
import type { Db } from "@virta/schema/db";

const name = z.string().trim().min(1).max(200);
const collection = { collectionId: CollectionId };
const mode = { ...collection, modeId: ModeId };
const variable = { ...collection, variableId: VarId };
const text = TextStyle.omit({ id: true }).strict();
const grid = GridStyle.omit({ id: true }).strict();
const effect = z.strictObject({ name, effects: z.array(Effect).max(MAX_EFFECTS_PER_STYLE) });
const Operation = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("collection.duplicate"), ...collection }),
  z.strictObject({
    action: z.literal("variable.scopes"),
    ...variable,
    value: z.array(VariableScope),
  }),
  z.strictObject({ action: z.literal("variable.hide"), ...variable, value: z.boolean() }),
  z.strictObject({
    action: z.literal("variable.describe"),
    ...variable,
    value: z.string().nullable(),
  }),
  z.strictObject({
    action: z.literal("variable.cssName"),
    ...variable,
    value: z.string().nullable(),
  }),
  z.strictObject({ action: z.literal("collection.create"), name }),
  z.strictObject({ action: z.literal("collection.rename"), ...collection, name }),
  z.strictObject({ action: z.literal("collection.delete"), ...collection }),
  z.strictObject({ action: z.literal("mode.create"), ...collection, name }),
  z.strictObject({ action: z.literal("mode.rename"), ...mode, name }),
  z.strictObject({ action: z.literal("mode.default"), ...mode }),
  z.strictObject({ action: z.literal("mode.delete"), ...mode }),
  z.strictObject({ action: z.literal("variable.create"), ...collection, name, type: VariableType }),
  z.strictObject({ action: z.literal("variable.rename"), ...variable, name }),
  z.strictObject({
    action: z.literal("variable.set"),
    ...variable,
    modeId: ModeId,
    value: VariableValue,
  }),
  z.strictObject({
    action: z.literal("variable.alias"),
    ...variable,
    modeId: ModeId,
    target: VarId,
  }),
  z.strictObject({ action: z.literal("variable.delete"), ...variable }),
  z.strictObject({ action: z.literal("text.create"), style: text }),
  z.strictObject({ action: z.literal("text.update"), styleId: StyleId, style: text.partial() }),
  z.strictObject({ action: z.literal("text.delete"), styleId: StyleId }),
  z.strictObject({ action: z.literal("effect.create"), style: effect }),
  z.strictObject({ action: z.literal("effect.update"), styleId: StyleId, style: effect.partial() }),
  z.strictObject({ action: z.literal("effect.delete"), styleId: StyleId }),
  z.strictObject({ action: z.literal("grid.create"), style: grid }),
  z.strictObject({ action: z.literal("grid.update"), styleId: StyleId, style: grid.partial() }),
  z.strictObject({ action: z.literal("grid.delete"), styleId: StyleId }),
]);
function apply(root: ProjectDocAccessor, op: z.output<typeof Operation>) {
  checkSize(op);
  switch (op.action) {
    case "collection.duplicate":
      return { collectionId: ops.duplicateCollection(root, op.collectionId, "agent") };
    case "variable.scopes":
      ops.setScopes(root, op.collectionId, op.variableId, op.value, "agent");
      return { variableId: op.variableId };
    case "variable.hide":
      ops.setHiddenFromPublishing(root, op.collectionId, op.variableId, op.value, "agent");
      return { variableId: op.variableId };
    case "variable.describe":
      ops.setDescription(root, op.collectionId, op.variableId, op.value ?? undefined, "agent");
      return { variableId: op.variableId };
    case "variable.cssName":
      ops.setCssName(root, op.collectionId, op.variableId, op.value ?? undefined, "agent");
      return { variableId: op.variableId };

    case "collection.create":
      return ops.createCollection(root, { name: op.name }, "agent");
    case "collection.rename":
      ops.renameCollection(root, op.collectionId, op.name, "agent");
      break;
    case "collection.delete":
      ops.deleteCollection(root, op.collectionId, "agent");
      break;
    case "mode.create":
      return { modeId: ops.addMode(root, op.collectionId, op.name, "agent") };
    case "mode.rename":
      ops.renameMode(root, op.collectionId, op.modeId, op.name, "agent");
      break;
    case "mode.default":
      ops.setDefaultMode(root, op.collectionId, op.modeId, "agent");
      break;
    case "mode.delete":
      ops.deleteMode(root, op.collectionId, op.modeId, "agent");
      break;
    case "variable.create":
      return {
        variableId: ops.createVariable(
          root,
          op.collectionId,
          { name: op.name, type: op.type },
          "agent",
        ).id,
      };
    case "variable.rename":
      ops.renameVariable(root, op.collectionId, op.variableId, op.name, "agent");
      break;
    case "variable.set":
      ops.setValue(root, op.collectionId, op.variableId, op.modeId, op.value, "agent");
      break;
    case "variable.alias":
      ops.setAlias(root, op.collectionId, op.variableId, op.modeId, op.target, "agent");
      break;
    case "variable.delete":
      ops.deleteVariable(root, op.collectionId, op.variableId, "agent");
      break;
    case "text.create":
      return { styleId: ops.createTextStyle(root, op.style, "agent").id };
    case "text.update":
      ops.updateTextStyle(root, op.styleId, op.style, "agent");
      break;
    case "text.delete":
      ops.deleteTextStyle(root, op.styleId, "agent");
      break;
    case "effect.create":
      return { styleId: ops.createEffectStyle(root, op.style, "agent").id };
    case "effect.update":
      ops.updateEffectStyle(root, op.styleId, op.style, "agent");
      break;
    case "effect.delete":
      ops.deleteEffectStyle(root, op.styleId, "agent");
      break;
    case "grid.create":
      return { styleId: ops.createGridStyle(root, op.style, "agent").id };
    case "grid.update":
      ops.updateGridStyle(root, op.styleId, op.style, "agent");
      break;
    case "grid.delete":
      ops.deleteGridStyle(root, op.styleId, "agent");
      break;
  }
  return { action: op.action };
}
export function registerTokenWrites(registry: ToolRegistry, { db }: { db: Db }) {
  registerTokenTransfer(registry, db);
  registry.register(
    defineTool({
      name: "tokens.update",
      title: "Edit project tokens",
      description:
        "Apply one collection, mode, variable or style operation. Delete actions remove the target. Creation returns the new id.",
      draftTarget: true,
      permission: "write",
      annotations: writeHints(true),
      input: z.strictObject({ ...contentTarget, operation: Operation }),
      handler: async ({ projectId, libraryId, operation }, { session }) =>
        jsonResult(
          await changeProject(db, await session(contentOwner({ projectId, libraryId })), (root) =>
            apply(root, operation),
          ),
        ),
    }),
  );
}
