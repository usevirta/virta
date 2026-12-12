import { renderableComponents, type Component } from "@virta/schema";
import { useMemo } from "react";
import { useComponentDefs } from "../../canvas/frame/useComponentDefs";
import { usePageSource } from "../../collab/usePageSource";
import { useYValue } from "../../collab/useYValue";
import { useLeftPanel } from "../../panels/left/left-context";
import {
  resolveInstance,
  slotContents,
  type InstanceRef,
  type SlotContent,
} from "./instance-model";
import { readSourceElement } from "./useSelectedElement";
import type { FrameComponentDefinition } from "@virta/render/components";

const sameJson = <T>(a: T, b: T) => a === b || JSON.stringify(a) === JSON.stringify(b);

/** The instance of the selection with what the panels need of it. */
export type ResolvedInstance = InstanceRef & {
  /** The master in the project library. */
  component: Component;
  /** The components the page renders with (detach needs them). */
  definitions: readonly FrameComponentDefinition[];
  /** The host's attributes as the page source writes them (props and variants among them). */
  attributes: readonly { name: string; value: string }[];
  /** What each slot of the master shows in this instance, in the master's slot order. */
  slots: readonly SlotContent[];
};

/**
 * The instance the element selected in edit mode belongs to (see `resolveInstance`), or null.
 * It follows the page source and the masters the page uses.
 */
export function useInstance(sourceDocId: string, vid: string | null): ResolvedInstance | null {
  const panel = useLeftPanel();
  const project = panel?.project ?? null;
  const { source } = usePageSource(sourceDocId);
  const definitions = useComponentDefs(project, source);
  const html = source?.text("html") ?? null;
  const text = useYValue(html, () => html?.toJSON() ?? "") ?? "";
  const components = useYValue(
    project?.library.y ?? null,
    () => (project ? renderableComponents(project) : []),
    sameJson,
  );
  return useMemo(() => {
    if (vid === null || !definitions || !components) return null;
    const ref = resolveInstance(text, definitions, vid);
    const component = ref && components.find((entry) => entry.tag === ref.tag);
    if (!ref || !component) return null;
    return {
      ...ref,
      component,
      definitions,
      attributes: readSourceElement(text, ref.hostVid).written?.attributes ?? [],
      slots: slotContents(
        text,
        ref.hostVid,
        component.slots.map((slot) => slot.name),
      ),
    };
  }, [text, definitions, components, vid]);
}
