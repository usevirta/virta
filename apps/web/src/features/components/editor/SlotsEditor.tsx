import {
  addComponentItem,
  isComponentSlotName,
  removeComponentItem,
  updateComponentItem,
  type Component,
  type ComponentSlot,
  type ProjectDocAccessor,
} from "@virta/schema";
import { useT } from "../../../i18n/hooks";
import { useDraft } from "../../../panels/right/design/use-draft";
import { Button, Icon, Input, Section, Text, useToast } from "../../../ui";
import { freshName } from "./item-names";
import { useComponentEdit } from "./use-component-edit";

type Props = {
  project: ProjectDocAccessor;
  component: Component;
  editable: boolean;
};

/**
 * Slots of a component (07 · Component): where instances put their own content (children marked
 * `slot="name"`, or unmarked ones for the default slot, named ""), with the content shown when an
 * instance gives none.
 */
export function SlotsEditor({ project, component, editable }: Props) {
  const t = useT("common");
  const edit = useComponentEdit();
  const add = () => {
    const taken = new Set(component.slots.map((slot) => slot.name));
    edit(
      addComponentItem(
        project,
        component.id,
        "slots",
        { name: freshName("slot", taken), default: "" },
        "user",
      ),
    );
  };
  return (
    <Section
      title={t("components.editor.slots.title")}
      actions={
        <Button variant="ghost" size="sm" disabled={!editable} onClick={add}>
          <Icon name="plus" />
          {t("components.editor.slots.add")}
        </Button>
      }
    >
      {component.slots.length === 0 ? (
        <Text variant="micro">{t("components.editor.slots.empty")}</Text>
      ) : (
        component.slots.map((slot) => (
          <SlotRow
            key={slot.id}
            project={project}
            component={component}
            slot={slot}
            editable={editable}
          />
        ))
      )}
    </Section>
  );
}

function SlotRow({ project, component, slot, editable }: Props & { slot: ComponentSlot }) {
  const t = useT("common");
  const edit = useComponentEdit();
  const id = slot.id ?? "";
  const update = (patch: Partial<Omit<ComponentSlot, "id">>) =>
    edit(updateComponentItem(project, component.id, "slots", id, patch, "user"));
  const toast = useToast();
  const label = slot.name === "" ? t("components.editor.slots.defaultSlot") : slot.name;
  // Slot names go into markup (`slot="..."`): only attribute-like names are accepted as new names.
  const name = useDraft(
    slot.name,
    (next) => {
      if (next.trim() === slot.name || isComponentSlotName(next.trim()))
        update({ name: next.trim() });
      else toast({ message: t("components.editor.slots.invalidName"), icon: "warning" });
    },
    !editable,
  );
  const fallback = useDraft(slot.default ?? "", (next) => update({ default: next }), !editable);
  // Only a changed name is checked: a name stored before the rule stays as it is until renamed.
  const typed = name.value.trim();
  const invalid = typed !== slot.name && !isComponentSlotName(typed);
  const errorId = `ce-slot-error-${id}`;
  return (
    <div className="ce-slot">
      <Input
        size="sm"
        className="v-mono"
        aria-label={t("components.editor.slots.nameFor", { name: label })}
        placeholder={t("components.editor.slots.defaultSlot")}
        spellCheck={false}
        aria-invalid={invalid}
        aria-describedby={invalid ? errorId : undefined}
        {...name}
      />
      <Input
        size="sm"
        aria-label={t("components.editor.slots.defaultFor", { name: label })}
        placeholder={t("components.editor.slots.defaultPlaceholder")}
        {...fallback}
      />
      <Button
        icon
        variant="ghost"
        size="sm"
        aria-label={t("components.editor.slots.remove", { name: label })}
        disabled={!editable}
        onClick={() => {
          edit(removeComponentItem(project, component.id, "slots", id, "user"));
        }}
      >
        <Icon name="trash" />
      </Button>
      {invalid ? (
        <p id={errorId} className="ce-err ce-slot__err" role="alert">
          {t("components.editor.slots.invalidName")}
        </p>
      ) : null}
    </div>
  );
}
