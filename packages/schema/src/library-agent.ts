import { z } from "zod";
import { ComponentId } from "./doc/ids";
import { Component, ComponentSource, CopyPrefix } from "./doc/library";

const library = z.strictObject({ libraryId: z.uuid() });
const target = library.extend({ projectId: z.uuid() });
export const libraryInputs = {
  "library.list": z.strictObject({}),
  "library.get": library.extend({
    include: z
      .array(z.enum(["versions", "changes"]))
      .max(2)
      .optional(),
  }),
  "library.updates": target,
  "library.link": target,
  "library.unlink": target,
  "library.pin": target.extend({ versionId: z.uuid().nullable() }),
  "library.acceptUpdate": target.extend({ componentId: ComponentId }),
  "library.copy": target.extend({
    versionId: z.uuid(),
    options: z.strictObject({
      name: z.string().trim().min(1).max(120),
      prefix: CopyPrefix,
      replace: z.boolean(),
    }),
    preview: z.boolean().optional(),
  }),
};

const count = z.int().nonnegative();
const summary = z.strictObject({
  id: z.uuid(),
  name: z.string(),
  latestVersion: count.nullable(),
  hasDraftChanges: z.boolean().nullable(),
  linkedProjects: count,
});
const ref = z.strictObject({ id: z.uuid(), number: count });
const version = ref.extend({ changelog: z.string(), publishedAt: z.iso.datetime() });
const change = z.strictObject({
  change: z.enum(["added", "changed", "removed"]),
  id: z.string(),
  name: z.string(),
});
const token = change.extend({
  kind: z.literal("token"),
  type: z.enum(["variable", "textStyle", "effectStyle", "gridStyle"]),
});
const component = change.extend({ kind: z.literal("component"), tag: z.string() });
const source = z.intersection(Component, ComponentSource).nullable();
const position = z.strictObject({
  pinned: ref.nullable(),
  latest: version.nullable(),
  following: z.boolean(),
});
const link = position.extend({
  libraryId: z.uuid(),
  name: z.string(),
  prefix: z.string(),
  componentPins: z.array(z.strictObject({ componentId: ComponentId, number: count })),
  updates: count,
});
export const libraryOutputs = {
  "library.list": z.strictObject({ libraries: z.array(summary) }),
  "library.get": summary.extend({
    prefix: z.string(),
    createdAt: z.iso.datetime(),
    versions: z
      .array(version.extend({ publishedBy: z.strictObject({ id: z.uuid(), name: z.string() }) }))
      .optional(),
    changes: z
      .strictObject({ base: count.nullable(), changes: z.array(z.union([token, component])) })
      .optional(),
  }),
  "library.updates": z.strictObject({
    updates: position.extend({
      versions: z.array(version),
      changes: z.array(z.union([token, component.extend({ before: source, after: source })])),
    }),
    usage: z.strictObject({ instances: count }),
  }),
  "library.link": link,
  "library.pin": link,
  "library.unlink": z.strictObject({}),
  "library.acceptUpdate": z.strictObject({}),
  "library.copy": z.strictObject({
    copied: z.uuid().nullable(),
    replacedInstances: count,
    preview: z
      .strictObject({ components: count, tokens: count, assets: count, instances: count })
      .optional(),
  }),
};
