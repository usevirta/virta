import { COMPONENT_TAG_PATTERN, isComponentSlotName, type Component } from "@virta/schema";
import {
  attributeString,
  defaultPropValue,
  escapeAttribute,
  escapeText,
  propAttribute,
  type HostAttributes,
} from "../../features/components/editor/playground";

/*
 * Instances inserted from the components panel (07 · Instance, M5-06): the markup of a new
 * instance of a library component, written into the page through the html ops (`insertInto`),
 * which give its elements their vids.
 */

/**
 * The host attributes a new instance starts with: the first value of each variant axis, then the
 * default of each prop that has one (a boolean only when true).
 */
export function instanceAttributes(
  component: Pick<Component, "props" | "variants">,
): HostAttributes {
  const attributes: [string, string][] = [];
  for (const axis of component.variants ?? []) {
    const value = axis.values[0];
    if (axis.name !== "" && value !== undefined) attributes.push([axis.name, value]);
  }
  for (const prop of component.props) {
    const value = propAttribute(prop, defaultPropValue(prop));
    if (value !== null) attributes.push([prop.name, value]);
  }
  return attributes;
}

/**
 * Markup of a new instance: the host with its starting attributes and a placeholder for each slot
 * to fill: a `<span slot="name">` per named slot and plain text for the default slot, holding the
 * slot's default content (the slot name when it has none, so the placeholder can be found).
 * Values are escaped; a tag or slot name outside the schema rules (data written by a bad peer) is
 * refused or skipped rather than written as markup.
 */
export function instanceMarkup(
  component: Pick<Component, "tag" | "props" | "slots" | "variants">,
  mode: "insert" | "preview" = "insert",
): string {
  if (!COMPONENT_TAG_PATTERN.test(component.tag)) throw new Error("Invalid component tag");
  const content = component.slots
    .filter((slot) => isComponentSlotName(slot.name))
    .map((slot) => {
      const text = escapeText(slot.default ?? "");
      if (slot.name === "") return text;
      // An absent child lets the engine render the template fallback, including nested markup.
      if (mode === "preview" && text === "") return "";
      const placeholder = text === "" ? escapeText(slot.name) : text;
      return `<span slot="${escapeAttribute(slot.name)}">${placeholder}</span>`;
    })
    .join("");
  return `<${component.tag}${attributeString(instanceAttributes(component))}>${content}</${component.tag}>`;
}
