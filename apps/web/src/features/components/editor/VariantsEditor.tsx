import {
  addComponentItem,
  removeComponentItem,
  updateComponentItem,
  type Component,
  type ProjectDocAccessor,
  type VariantAxis,
} from "@virta/schema";
import { useState } from "react";
import { useT } from "../../../i18n/hooks";
import { useDraft } from "../../../panels/right/design/use-draft";
import { Button, Chip, Icon, Input, Section, Text } from "../../../ui";
import { attributeNames, freshName } from "./item-names";
import { useComponentEdit } from "./use-component-edit";

type Props = {
  project: ProjectDocAccessor;
  component: Component;
  editable: boolean;
};

/**
 * Variant axes of a component (07 · Component): each axis is an attribute of the instance host
 * with a list of values (`size`: sm, md, lg). Values are added by typing then Enter or a comma,
 * removed from their chip; an axis keeps at least one value.
 */
export function VariantsEditor({ project, component, editable }: Props) {
  const t = useT("common");
  const edit = useComponentEdit();
  const axes = component.variants ?? [];
  const add = () => {
    edit(
      addComponentItem(
        project,
        component.id,
        "variants",
        { name: freshName("axis", attributeNames(component)), values: ["a", "b"] },
        "user",
      ),
    );
  };
  return (
    <Section
      title={t("components.editor.variants.title")}
      actions={
        <Button variant="ghost" size="sm" disabled={!editable} onClick={add}>
          <Icon name="plus" />
          {t("components.editor.variants.add")}
        </Button>
      }
    >
      {axes.length === 0 ? (
        <Text variant="micro">{t("components.editor.variants.empty")}</Text>
      ) : (
        axes.map((axis) => (
          <AxisRow
            key={axis.id}
            project={project}
            component={component}
            axis={axis}
            editable={editable}
          />
        ))
      )}
    </Section>
  );
}

function AxisRow({ project, component, axis, editable }: Props & { axis: VariantAxis }) {
  const t = useT("common");
  const edit = useComponentEdit();
  const id = axis.id ?? "";
  const update = (patch: Partial<Omit<VariantAxis, "id">>) =>
    edit(updateComponentItem(project, component.id, "variants", id, patch, "user"));
  const name = useDraft(axis.name, (next) => update({ name: next.trim() }), !editable);
  const [value, setValue] = useState("");
  const addValue = () => {
    const next = value.trim();
    if (next === "") return;
    if (axis.values.includes(next) || update({ values: [...axis.values, next] })) setValue("");
  };
  return (
    <div
      className="ce-axis"
      role="group"
      aria-label={t("components.editor.variants.axis", { name: axis.name })}
    >
      <Input
        size="sm"
        className="v-mono"
        aria-label={t("components.editor.variants.name")}
        spellCheck={false}
        {...name}
      />
      <div className="ce-chips">
        {axis.values.map((entry) => (
          <Chip key={entry} className="ce-chip">
            {entry}
            <Button
              icon
              variant="ghost"
              size="sm"
              className="ce-chip__remove"
              aria-label={t("components.editor.variants.removeValue", { value: entry })}
              disabled={!editable || axis.values.length === 1}
              onClick={() => {
                update({ values: axis.values.filter((other) => other !== entry) });
              }}
            >
              <Icon name="close" size="sm" />
            </Button>
          </Chip>
        ))}
        <Input
          size="sm"
          className="ce-chipin"
          aria-label={t("components.editor.variants.addValue", { name: axis.name })}
          placeholder={t("components.editor.variants.valuePlaceholder")}
          value={value}
          disabled={!editable}
          onChange={(event) => {
            setValue(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Enter" || event.key === ",") {
              event.preventDefault();
              addValue();
            }
          }}
          onBlur={addValue}
        />
      </div>
      <Button
        icon
        variant="ghost"
        size="sm"
        aria-label={t("components.editor.variants.remove", { name: axis.name })}
        disabled={!editable}
        onClick={() => {
          edit(removeComponentItem(project, component.id, "variants", id, "user"));
        }}
      >
        <Icon name="trash" />
      </Button>
    </div>
  );
}
