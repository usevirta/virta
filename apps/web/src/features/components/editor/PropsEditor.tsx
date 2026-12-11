import {
  addComponentItem,
  removeComponentItem,
  updateComponentItem,
  type Component,
  type PropDef,
  type ProjectDocAccessor,
} from "@virta/schema";
import { useT } from "../../../i18n/hooks";
import { useDraft } from "../../../panels/right/design/use-draft";
import { Button, Checkbox, Icon, Input, Section, Select, Table, Text } from "../../../ui";
import { attributeNames, freshName } from "./item-names";
import { useComponentEdit } from "./use-component-edit";

type Props = {
  project: ProjectDocAccessor;
  component: Component;
  editable: boolean;
};

export const PROP_TYPES = ["string", "number", "boolean", "enum", "asset", "token"] as const;
type PropType = PropDef["type"];

/** A default as text: strings and numbers as written, anything else (unexpected) empty. */
export const defaultText = (value: unknown): string =>
  typeof value === "string" || typeof value === "number" || typeof value === "boolean"
    ? String(value)
    : "";

/** Options typed as a comma separated list. */
const parseOptions = (text: string) =>
  [...new Set(text.split(",").map((option) => option.trim()))].filter((option) => option !== "");

/**
 * The fields a prop gets when its type changes: a default of the new type (false, 0, the first
 * option, or none) and options for an enum.
 */
export function retype(prop: PropDef, type: PropType): Partial<Omit<PropDef, "id">> {
  switch (type) {
    case "boolean":
      return { type, default: false };
    case "number":
      return { type, default: 0 };
    case "enum": {
      const options = prop.options && prop.options.length > 0 ? prop.options : ["a", "b"];
      return { type, options, default: options[0] };
    }
    default:
      return { type, default: "" };
  }
}

/**
 * Props of a component (07 · Component): attributes of the instance host with a type, a default
 * and, for an enum, its options. Each field is written on its own (Enter or blur for text).
 */
export function PropsEditor({ project, component, editable }: Props) {
  const t = useT("common");
  const edit = useComponentEdit();
  const add = () => {
    edit(
      addComponentItem(
        project,
        component.id,
        "props",
        { name: freshName("prop", attributeNames(component)), type: "string", default: "" },
        "user",
      ),
    );
  };
  return (
    <Section
      title={t("components.editor.props.title")}
      actions={
        <Button variant="ghost" size="sm" disabled={!editable} onClick={add}>
          <Icon name="plus" />
          {t("components.editor.props.add")}
        </Button>
      }
    >
      {component.props.length === 0 ? (
        <Text variant="micro">{t("components.editor.props.empty")}</Text>
      ) : (
        <Table className="ce-table">
          <thead>
            <tr>
              <th>{t("components.editor.props.name")}</th>
              <th>{t("components.editor.props.type")}</th>
              <th>{t("components.editor.props.default")}</th>
              <th>{t("components.editor.props.options")}</th>
              <th>
                <span className="v-visually-hidden">{t("components.editor.props.actions")}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {component.props.map((prop) => (
              <PropRow
                key={prop.id}
                project={project}
                component={component}
                prop={prop}
                editable={editable}
              />
            ))}
          </tbody>
        </Table>
      )}
    </Section>
  );
}

function PropRow({ project, component, prop, editable }: Props & { prop: PropDef }) {
  const t = useT("common");
  const edit = useComponentEdit();
  const id = prop.id ?? "";
  const update = (patch: Partial<Omit<PropDef, "id">>) =>
    edit(updateComponentItem(project, component.id, "props", id, patch, "user"));
  const name = useDraft(prop.name, (next) => update({ name: next.trim() }), !editable);
  const options = useDraft(
    (prop.options ?? []).join(", "),
    (next) => {
      const list = parseOptions(next);
      if (list.length === 0) return;
      const current = typeof prop.default === "string" ? prop.default : "";
      update({ options: list, default: list.includes(current) ? current : list[0] });
    },
    !editable,
  );
  const text = useDraft(
    defaultText(prop.default),
    (next) => {
      if (prop.type === "number") {
        const value = Number(next);
        update({ default: next.trim() === "" || !Number.isFinite(value) ? 0 : value });
      } else {
        update({ default: next });
      }
    },
    !editable,
  );
  const names = { name: prop.name };

  let defaultControl;
  if (prop.type === "boolean") {
    const checked = prop.default === true;
    defaultControl = (
      <Checkbox
        aria-label={t("components.editor.props.defaultFor", names)}
        checked={checked}
        disabled={!editable}
        onChange={(event) => {
          update({ default: event.target.checked });
        }}
      >
        {checked ? t("components.editor.props.true") : t("components.editor.props.false")}
      </Checkbox>
    );
  } else if (prop.type === "enum") {
    defaultControl = (
      <Select
        size="sm"
        aria-label={t("components.editor.props.defaultFor", names)}
        value={typeof prop.default === "string" ? prop.default : ""}
        disabled={!editable}
        onChange={(event) => {
          update({ default: event.target.value });
        }}
      >
        {(prop.options ?? []).map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </Select>
    );
  } else {
    defaultControl = (
      <Input
        size="sm"
        aria-label={t("components.editor.props.defaultFor", names)}
        inputMode={prop.type === "number" ? "decimal" : undefined}
        placeholder={
          prop.type === "token"
            ? t("components.editor.props.tokenPlaceholder")
            : prop.type === "asset"
              ? t("components.editor.props.assetPlaceholder")
              : undefined
        }
        {...text}
      />
    );
  }

  return (
    <tr>
      <td>
        <Input
          size="sm"
          className="v-mono"
          aria-label={t("components.editor.props.nameFor", names)}
          spellCheck={false}
          {...name}
        />
      </td>
      <td>
        <Select
          size="sm"
          aria-label={t("components.editor.props.typeFor", names)}
          value={prop.type}
          disabled={!editable}
          onChange={(event) => {
            update(retype(prop, event.target.value as PropType));
          }}
        >
          {PROP_TYPES.map((type) => (
            <option key={type} value={type}>
              {type}
            </option>
          ))}
        </Select>
      </td>
      <td>{defaultControl}</td>
      <td>
        {prop.type === "enum" ? (
          <Input
            size="sm"
            aria-label={t("components.editor.props.optionsFor", names)}
            placeholder={t("components.editor.props.optionsPlaceholder")}
            {...options}
          />
        ) : (
          <span className="ce-na">{t("components.editor.props.notApplicable")}</span>
        )}
      </td>
      <td>
        <Button
          icon
          variant="ghost"
          size="sm"
          aria-label={t("components.editor.props.removeFor", names)}
          disabled={!editable}
          onClick={() => {
            edit(removeComponentItem(project, component.id, "props", id, "user"));
          }}
        >
          <Icon name="trash" />
        </Button>
      </td>
    </tr>
  );
}
