import type { NodeRendererProps } from "./registry";

/** Stands in for node types whose renderer has not been registered yet. */
export function PlaceholderNode({ box }: NodeRendererProps) {
  return <div className="nd-placeholder" data-placeholder-type={box.type} />;
}
