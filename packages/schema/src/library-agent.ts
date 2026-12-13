import { z } from "zod";
import { ComponentId } from "./doc/ids";
import {
  Component,
  ComponentSource,
  CopyPrefix,
  LibraryPrefix,
  MAX_INITIAL_SOURCE,
} from "./doc/library";

const library = z.strictObject({ libraryId: z.uuid() });
const target = library.extend({ projectId: z.uuid() });
const name = z.string().trim().min(1).max(120);
const initial = z.string().max(MAX_INITIAL_SOURCE);
export const libraryInputs = {
  "library.create": z.strictObject({
    name,
    prefix: z.string().trim().toLowerCase().max(32).pipe(LibraryPrefix),
  }),
  "library.update": library.extend({ name }),
  "library.delete": library,
  "library.addComponent": library.extend({
    componentId: ComponentId,
    source: z.strictObject({ template: initial, css: initial, js: initial }).optional(),
  }),
  "library.publish": library.extend({ notes: z.string().trim().max(5000).optional() }),
  "library.list": z.strictObject({}),
  "library.get": library.extend({
    versionId: z.uuid().optional(),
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
const changes = z.strictObject({
  base: count.nullable(),
  changes: z.array(z.union([token, component])),
});
export const libraryOutputs = {
  "library.create": library,
  "library.update": summary.extend({ prefix: z.string(), createdAt: z.iso.datetime() }),
  "library.delete": z.strictObject({ deleted: z.literal(true) }),
  "library.addComponent": z.strictObject({ sourceDocId: z.uuid() }),
  "library.publish": z.strictObject({
    versionId: z.uuid(),
    number: count,
    changes: z.array(z.union([token, component])),
  }),
  "library.list": z.strictObject({ libraries: z.array(summary) }),
  "library.get": summary.extend({
    prefix: z.string(),
    createdAt: z.iso.datetime(),
    versions: z
      .array(version.extend({ publishedBy: z.strictObject({ id: z.uuid(), name: z.string() }) }))
      .optional(),
    changes: changes.optional(),
    versionChanges: changes.optional(),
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
