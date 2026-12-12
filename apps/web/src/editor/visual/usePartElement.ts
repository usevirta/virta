import { readDeclarations } from "@virta/render/managed-css";
import { componentSourceDocId } from "@virta/schema";
import { readBreakpointSettings, sameBreakpointSettings } from "@virta/schema/ops";
import { useCallback, useContext, useMemo } from "react";
import { ProjectDocIdContext, useComponentSource } from "../../collab/usePageSource";
import { useYValue } from "../../collab/useYValue";
import { instanceEdits } from "../../features/components/instance-edit";
import { useLeftPanel } from "../../panels/left/left-context";
import { readSourceElement, type VisualElement, type WrittenElement } from "./useSelectedElement";
import type { ApplyResult, VisualEdit } from "./apply";
import type { ResolvedInstance } from "./useInstance";

const sameJson = <T>(a: T, b: T) => a === b || JSON.stringify(a) === JSON.stringify(b);

/**
 * The selection as the Design tab panels see it, with its instance (`element.instance`). An
 * element a component instance expands to (07 · Edit from instance) shows what its master writes
 * for it: its attributes and text in the template, its `.virta-<template vid>` declarations in the
 * master css. Its edits are held (`held`) and the user chooses in `InstanceEditDialog` whether
 * they go to the master, to a new component for this instance, or to a detached copy.
 */
export function usePartElement(
  element: VisualElement,
  instance: ResolvedInstance | null,
): VisualElement {
  const projectDocId = useContext(ProjectDocIdContext);
  const project = useLeftPanel()?.project ?? null;
  const part = instance?.templateVid ?? null;
  const masterDocId =
    part !== null && instance && projectDocId !== null
      ? componentSourceDocId(projectDocId, instance.component.id)
      : null;
  const { source: master } = useComponentSource(masterDocId);
  const template = master?.text("template") ?? null;
  const css = master?.text("css") ?? null;
  const settings = useYValue(
    project?.meta.y ?? null,
    () => (project ? readBreakpointSettings(project) : null),
    (a, b) => (a === null || b === null ? a === b : sameBreakpointSettings(a, b)),
  );
  const written = useYValue(
    template,
    (): WrittenElement | null =>
      template && part !== null ? readSourceElement(template.toJSON(), part).written : null,
    sameJson,
  );
  const breakpointId = element.breakpoint?.breakpoint.id ?? null;
  const declarations = useYValue(
    css,
    (): Readonly<Record<string, string>> | null => {
      if (!css || part === null || !settings || breakpointId === null) return {};
      try {
        return readDeclarations(css.toJSON(), part, breakpointId, settings);
      } catch {
        return null;
      }
    },
    sameJson,
  );
  const { lock } = element;
  const hold = useCallback(
    (edit: VisualEdit): ApplyResult => {
      if (!instance || !lock.canWriteNow()) return { status: "locked" };
      instanceEdits.request({ instance, element, edit, mode: "apply" });
      return { status: "held" };
    },
    [instance, element, lock],
  );
  return useMemo(() => {
    if (!instance || part === null) return { ...element, instance };
    return {
      ...element,
      instance,
      written: written ?? null,
      declarations: declarations === undefined ? {} : declarations,
      placement: null,
      apply: hold,
    };
  }, [element, instance, part, written, declarations, hold]);
}
