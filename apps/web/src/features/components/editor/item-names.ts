import type { Component } from "@virta/schema";

/** Names of the host attributes a component defines: props and variant axes share them. */
export function attributeNames(component: Pick<Component, "props" | "variants">): Set<string> {
  return new Set([
    ...component.props.map((prop) => prop.name),
    ...(component.variants ?? []).map((axis) => axis.name),
  ]);
}

/** `base` followed by the first number that makes it a name not in `taken` (`axis1`, `axis2`...). */
export function freshName(base: string, taken: ReadonlySet<string>): string {
  for (let index = 1; ; index += 1) {
    const name = `${base}${index}`;
    if (!taken.has(name)) return name;
  }
}
