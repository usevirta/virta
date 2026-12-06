import { Component, ComponentSlot, PropDef, VariantAxis } from "@virta/schema";
import { z } from "zod";
import { LIMITS } from "./diagnostics";
import { PROP_NAME } from "./props";
import { compileTemplate } from "./template";
import type { Diagnostic, DiagnosticReporter } from "./diagnostics";
import type { CompiledTemplate } from "./template";

/**
 * Attributes of the host that keep their HTML meaning (identity, styling, slotting, vid) or are
 * reserved for Virta, so they cannot be props or variant axes.
 */
function isReservedName(name: string): boolean {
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

const AttributeName = z
  .string()
  .regex(PROP_NAME, "must be a lowercase attribute name")
  .refine((name) => !isReservedName(name), "is a reserved attribute name");

/**
 * What the engine needs to render a component: its library metadata (07) plus the template and
 * css from its source document. Validated at the boundary, since definitions are serialized into
 * frames and workers.
 */
export const ComponentDefinition = z
  .object({
    tag: Component.shape.tag,
    props: z.array(PropDef.extend({ name: AttributeName })).default([]),
    slots: z
      .array(ComponentSlot.extend({ default: z.string().max(LIMITS.maxTemplateLength).optional() }))
      .default([]),
    variants: z.array(VariantAxis.extend({ name: AttributeName })).default([]),
    encapsulation: z.enum(["light", "shadow"]).default("light"),
    template: z.string().max(LIMITS.maxTemplateLength),
    css: z.string().max(LIMITS.maxCssLength).default(""),
  })
  .superRefine((definition, ctx) => {
    const names = new Set<string>();
    for (const name of [
      ...definition.props.map((prop) => prop.name),
      ...definition.variants.map((axis) => axis.name),
    ]) {
      if (names.has(name)) {
        ctx.addIssue({ code: "custom", message: `"${name}" is declared twice` });
      }
      names.add(name);
    }
  });
export type ComponentDefinition = z.infer<typeof ComponentDefinition>;
export type ComponentDefinitionInput = z.input<typeof ComponentDefinition>;

/** A validated definition with its compiled template, ready to render. */
export interface CompiledComponent {
  tag: string;
  encapsulation: "light" | "shadow";
  css: string;
  props: readonly PropDef[];
  variants: readonly VariantAxis[];
  /** Attribute names that trigger a re-render: props then variant axes. */
  observedAttributes: readonly string[];
  template: CompiledTemplate;
}

export type ComponentRegistry = ReadonlyMap<string, CompiledComponent>;

export interface CompileComponentsResult {
  components: ComponentRegistry;
  diagnostics: Diagnostic[];
}

function compileOne(
  definition: ComponentDefinition,
  report: DiagnosticReporter,
): CompiledComponent | null {
  const observedAttributes = [
    ...definition.props.map((prop) => prop.name),
    ...definition.variants.map((axis) => axis.name),
  ];
  const slotDefaults = new Map<string, string>();
  for (const slot of definition.slots) {
    if (slot.default !== undefined && !slotDefaults.has(slot.name)) {
      slotDefaults.set(slot.name, slot.default);
    }
  }
  const template = compileTemplate(
    {
      tag: definition.tag,
      template: definition.template,
      names: new Set(observedAttributes),
      slotDefaults,
    },
    report,
  );
  if (!template) return null;
  return {
    tag: definition.tag,
    encapsulation: definition.encapsulation,
    css: definition.css,
    props: definition.props,
    variants: definition.variants,
    observedAttributes,
    template,
  };
}

/**
 * Validates and compiles definitions. Invalid ones, duplicates (first wins) and templates over
 * the limits are reported and left out; the others are returned keyed by tag.
 */
export function compileComponents(definitions: readonly unknown[]): CompileComponentsResult {
  const diagnostics: Diagnostic[] = [];
  const report: DiagnosticReporter = (diagnostic) => diagnostics.push(diagnostic);
  const components = new Map<string, CompiledComponent>();
  for (const input of definitions) {
    const parsed = ComponentDefinition.safeParse(input);
    if (!parsed.success) {
      const tag =
        typeof input === "object" &&
        input !== null &&
        "tag" in input &&
        typeof input.tag === "string"
          ? input.tag
          : undefined;
      diagnostics.push({
        code: "invalid_definition",
        ...(tag !== undefined ? { tag } : {}),
        message: z.prettifyError(parsed.error),
      });
      continue;
    }
    const definition = parsed.data;
    if (components.has(definition.tag)) {
      report({ code: "duplicate_tag", tag: definition.tag, message: "Tag defined twice" });
      continue;
    }
    const compiled = compileOne(definition, report);
    if (compiled) components.set(compiled.tag, compiled);
  }
  return { components, diagnostics };
}
