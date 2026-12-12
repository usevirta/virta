import { z } from "zod";
import { LockHolder, LockObjectId } from "./locks";

const project = z.strictObject({ projectId: z.uuid() });
const version = project.extend({ versionId: z.uuid() });
const lock = project.extend({ objectId: LockObjectId });
const confirmation = { confirm: z.literal(true) };
export const versionFields = z.object({
  name: z.string().trim().min(1).max(160),
  description: z.string().trim().max(4000).optional(),
});
export const lockRequestFields = z.object({
  message: z.string().max(500).optional(),
  pageName: z.string().max(200).optional(),
});
export const historyInputs = {
  "version.get": version,
  "version.update": version
    .extend({
      name: versionFields.shape.name.optional(),
      description: versionFields.shape.description.nullable(),
    })
    .refine(
      (v) => v.name !== undefined || v.description !== undefined,
      "Supply a name or description",
    ),
  "version.delete": version.extend(confirmation),
  "version.restore": version.extend({ ...confirmation, requestId: z.uuid() }),
  "version.restoreStatus": project.extend({ requestId: z.uuid() }),
  "lock.list": project,
  "lock.request": lock
    .extend({
      action: z.enum(["request", "cancel", "accept", "decline"]),
      requesterId: z.uuid().optional(),
      ...lockRequestFields.shape,
    })
    .refine(
      (v) => (v.action === "accept" || v.action === "decline") === (v.requesterId !== undefined),
      "Supply requesterId only when accepting or declining",
    )
    .refine(
      (v) => v.action === "request" || (v.message === undefined && v.pageName === undefined),
      "Only requests take a message or page name",
    ),
  "lock.forceRelease": lock.extend(confirmation),
};
export const historyOutputs = {
  "version.get": version.extend({
    rootId: z.uuid(),
    sourceCount: z.int().nonnegative(),
    differences: z.array(
      z.object({
        id: z.string(),
        kind: z.enum(["page", "component"]),
        name: z.string(),
        change: z.enum(["added", "removed", "changed"]),
      }),
    ),
  }),
  "version.update": z.strictObject({
    id: z.uuid(),
    kind: z.literal("named"),
    name: z.string(),
    description: z.string().nullable(),
    createdAt: z.iso.datetime(),
  }),
  "version.delete": z.strictObject({ deleted: z.literal(true) }),
  "version.restore": z.strictObject({ requestId: z.uuid() }),
  "version.restoreStatus": z.discriminatedUnion("status", [
    z.strictObject({ requestId: z.uuid(), status: z.literal("pending") }),
    z.strictObject({ requestId: z.uuid(), status: z.literal("failed"), error: z.string() }),
    z.strictObject({ requestId: z.uuid(), status: z.literal("ok"), safetyVersionId: z.uuid() }),
  ]),
  "lock.list": z.strictObject({
    locks: z.array(
      z.object({ objectId: LockObjectId, holder: LockHolder, since: LockHolder.shape.since }),
    ),
  }),
  "lock.request": z.strictObject({
    status: z.enum(["requested", "cancelled", "absent", "accepted", "declined"]),
    holder: LockHolder.optional(),
  }),
  "lock.forceRelease": z.strictObject({ released: z.boolean() }),
};
