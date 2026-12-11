import { z } from "zod";
import { AssetId, ComponentId, DocId, IconSetId, SnapshotId } from "./ids";

/** The `virta-` tag prefix is reserved for system components such as `<virta-icon>`. */
export const RESERVED_TAG_PREFIX = "virta";

/** Kebab-case custom element names: lowercase letters and digits in hyphen-separated words. */
export const COMPONENT_TAG_PATTERN = /^[a-z][a-z0-9]*(-[a-z0-9]+)+$/;

/** Hyphenated names the HTML standard reserves; they can never be custom element names. */
export const RESERVED_ELEMENT_NAMES: ReadonlySet<string> = new Set([
  "annotation-xml",
  "color-profile",
  "font-face",
  "font-face-src",
  "font-face-uri",
  "font-face-format",
  "font-face-name",
  "missing-glyph",
]);

const customElementTag = z
  .string()
  .regex(COMPONENT_TAG_PATTERN, "must be a valid custom element name (lowercase, with a hyphen)")
  .refine((tag) => !RESERVED_ELEMENT_NAMES.has(tag), "is a name reserved by HTML");

/** A component tag: a custom element name outside the reserved `virta-` prefix. */
export const ComponentTag = customElementTag.refine(
  (tag) => !tag.startsWith(`${RESERVED_TAG_PREFIX}-`),
  "the virta- tag prefix is reserved for system components",
);

/** Prop and variant axis names: lowercase attribute names, so HTML parsing never changes them. */
export const COMPONENT_ATTRIBUTE_PATTERN = /^[a-z_][a-z0-9_.-]*$/;

/**
 * Attributes of the host that keep their HTML meaning (identity, styling, slotting, vid) or are
 * reserved for Virta, so they cannot be props or variant axes.
 */
export function isReservedAttributeName(name: string): boolean {
  return (
    /^on/.test(name) ||
    name === "class" ||
    name === "id" ||
    name === "is" ||
    name === "slot" ||
    name === "style" ||
    name === "data-vid" ||
    name.startsWith("data-virta-")
  );
}

/** A prop or variant axis name the engine accepts (see `COMPONENT_ATTRIBUTE_PATTERN`). */
export const ComponentAttributeName = z
  .string()
  .regex(COMPONENT_ATTRIBUTE_PATTERN, "must be a lowercase attribute name")
  .refine((name) => !isReservedAttributeName(name), "is a reserved attribute name");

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
  tag: ComponentTag,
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
