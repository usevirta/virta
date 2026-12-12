import { Fragment, useEffect } from "react";
import { useInstance } from "../../../editor/visual/useInstance";
import { usePartElement } from "../../../editor/visual/usePartElement";
import { instanceEdits } from "../../../features/components/instance-edit";
import { InstanceEditDialog } from "../../../features/components/InstanceEditDialog";
import { useT } from "../../../i18n/hooks";
import { openPanel } from "../../../shell/panels/registry";
import { Button, Icon } from "../../../ui";
import { designSections } from "./design-sections";
import { ElementHeader } from "./ElementHeader";
import type { VisualElement } from "../../../editor/visual/useSelectedElement";

/** The Code tab of the inspector, which shows the selected element's tag. */
const CODE_TAB = "inspector.code";

/**
 * The Design tab for an element selected in frame edit mode (04 · Visual editor, mock
 * `elementPanel`): the element header, notices about what cannot be edited, the registered
 * property panels (`defineDesignSection`) and the way to its code.
 */
export function ElementDesign({ element: selected }: { element: VisualElement }) {
  const t = useT("common");
  const instance = useInstance(selected.sourceDocId, selected.vid);
  // An element the master renders: its edits ask where they go (07 · Edit from instance).
  const part = instance !== null && instance.templateVid !== null;
  const element = usePartElement(selected, instance);
  // A held edit belongs to this selection: leaving it drops the edit.
  useEffect(
    () => () => {
      instanceEdits.close();
    },
    [selected.frameId, selected.vid],
  );
  const notice =
    element.vid === null
      ? t("design.element.notInSource")
      : part
        ? t("design.element.instancePart", { tag: instance.tag })
        : element.missing
          ? t("design.element.notRendered")
          : element.declarations === null
            ? t("design.element.sheetInvalid")
            : null;
  return (
    <div className="vd" data-testid="design-element">
      <ElementHeader element={element} />
      {notice !== null ? (
        <p className="vd-notice" role="status">
          <Icon name="warning" size="sm" />
          <span>{notice}</span>
        </p>
      ) : null}
      {element.vid !== null ? (
        // Panels start fresh for every element: no draft carries over to the next one.
        <Fragment key={element.vid}>
          {designSections().map(({ id, component: Panel }) => (
            <Panel key={id} element={element} />
          ))}
        </Fragment>
      ) : null}
      <InstanceEditDialog />
      <div className="vd-foot">
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            openPanel(CODE_TAB);
          }}
        >
          <Icon name="code" />
          {t("design.element.viewInCode")}
        </Button>
      </div>
    </div>
  );
}
