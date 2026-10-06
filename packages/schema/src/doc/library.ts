import { z } from "zod";
import { AssetId, ComponentId, DocId, IconSetId, SnapshotId } from "./ids";

/** The `virta-` tag prefix is reserved for system components such as `<virta-icon>`. */
export const RESERVED_TAG_PREFIX = "virta";

const customElementTag = z
  .string()
  .regex(
    /^[a-z][a-z0-9]*(-[a-z0-9]+)+$/,
    "must be a valid custom element name (lowercase, with a hyphen)",
  );

export const LibraryPrefix = z
  .string()
  .regex(/^[a-z][a-z0-9]*$/, "must be lowercase alphanumeric")
  .refine((prefix) => prefix !== RESERVED_TAG_PREFIX, "the virta prefix is reserved");
export type LibraryPrefix = z.infer<typeof LibraryPrefix>;

export const PropDef = z.object({
  name: z.string().min(1),
  type: z.enum(["string", "number", "boolean", "enum", "asset", "token"]),
  default: z.unknown().optional(),
  options: z.array(z.string()).optional(),
});
export type PropDef = z.infer<typeof PropDef>;

export const VariantAxis = z.object({
  name: z.string().min(1),
  values: z.array(z.string()).min(1),
});
export type VariantAxis = z.infer<typeof VariantAxis>;

export const ComponentSlot = z.object({
  name: z.string(),
  default: z.string().optional(),
});
export type ComponentSlot = z.infer<typeof ComponentSlot>;

/**
 * Component metadata stored in the library content. Template, css and js live
 * in the component's own source document, referenced by `sourceDocId` (02).
 */
export const Component = z.object({
  id: ComponentId,
  tag: customElementTag.refine(
    (tag) => !tag.startsWith(`${RESERVED_TAG_PREFIX}-`),
    "the virta- tag prefix is reserved for system components",
  ),
  name: z.string(),
  description: z.string().optional(),
  category: z.string().optional(),
  sourceDocId: DocId,
  props: z.array(PropDef),
  slots: z.array(ComponentSlot),
  variants: z.array(VariantAxis).optional(),
  encapsulation: z.enum(["light", "shadow"]),
  previewSnapshotIds: z.array(SnapshotId).optional(),
});
export type Component = z.infer<typeof Component>;

/** JSON content of a component source document. */
export const ComponentSource = z.object({
  template: z.string(),
  css: z.string(),
  js: z.string(),
});
export type ComponentSource = z.infer<typeof ComponentSource>;

export const IconSet = z.object({
  id: IconSetId,
  name: z.string(),
  icons: z.record(z.string(), AssetId),
});
export type IconSet = z.infer<typeof IconSet>;

export const LibraryContent = z
  .object({
    prefix: LibraryPrefix,
    components: z.record(ComponentId, Component),
    iconSets: z.record(IconSetId, IconSet),
  })
  .superRefine((library, ctx) => {
    for (const [id, component] of Object.entries(library.components)) {
      if (!component.tag.startsWith(`${library.prefix}-`)) {
        ctx.addIssue({
          code: "custom",
          path: ["components", id, "tag"],
          message: `tag must start with the library prefix "${library.prefix}-"`,
        });
      }
    }
  });
export type LibraryContent = z.infer<typeof LibraryContent>;
