import { createElement, type ComponentType } from "react";
import { GroupNode, Section } from "../containers/Section";
import { FrameNode } from "../frame/FrameNode";
import { PlaceholderNode } from "./PlaceholderNode";
import type { NodeBox } from "./node-box";
import type { NodeId, NodeType, ProjectDocAccessor } from "@virta/schema";
import type * as Y from "yjs";

export type NodeRendererProps = {
  id: NodeId;
  box: NodeBox;
  /** The node's own map, for type-specific fields (validate on read: it comes from peers). */
  node: Y.Map<unknown>;
  project: ProjectDocAccessor;
};
export type NodeRenderer = ComponentType<NodeRendererProps>;

const renderers: Partial<Record<NodeType, NodeRenderer>> = {
  frame: FrameNode,
  section: Section,
  group: GroupNode,
};

/** Sets the renderer of a node type; returns the function that restores the previous one. */
export function registerNodeRenderer(type: NodeType, renderer: NodeRenderer): () => void {
  const previous = renderers[type];
  renderers[type] = renderer;
  return () => {
    if (previous) renderers[type] = previous;
    else delete renderers[type];
  };
}

/** Draws a node through the renderer of its type; types without one (later milestones) get a placeholder. */
export function NodeContent(props: NodeRendererProps) {
  return createElement(renderers[props.box.type] ?? PlaceholderNode, props);
}
