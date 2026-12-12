import { locate } from "@virta/render/html-ops";
import { cssName } from "@virta/tokens";
import { useId } from "react";
import { usePageSource } from "../../../collab/usePageSource";
import { useProjectTokens } from "../../../editor/visual/TokenPicker";
import {
  COMPONENT_EDITOR,
  type ComponentEditorParams,
} from "../../../features/components/editor/ComponentEditor";
import { useT } from "../../../i18n/hooks";
import { openPanel } from "../../../shell/panels/registry";
import { Button, Icon, Input, Prop, Section, Select, Text, Toggle, useToast } from "../../../ui";
import { defineDesignSection, type DesignSectionProps } from "./design-sections";
import { useApplyTo } from "./use-apply";
import { useDraft } from "./use-draft";
import type { SlotContent } from "../../../editor/visual/instance-model";
import type { ResolvedInstance } from "../../../editor/visual/useInstance";
import type { PropDef } from "@virta/schema";
import "./component-panel.css";

/** Attribute value turning off a boolean prop whose default is true. */
const FALSE_VALUE = "false";

/** Escapes text for markup the panel inserts (an empty slot's placeholder). */
const escapeText = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** A text value written on commit (string, number and asset props, slot text). */
function DraftInput({
  id,
  label,
  value,
  disabled,
  placeholder,
  mono,
  onCommit,
}: {
  id?: string;
  label: string;
  value: string;
  disabled: boolean;
  placeholder?: string;
  mono?: boolean;
  onCommit: (next: string) => void;
}) {
  const draft = useDraft(value, onCommit, disabled);
  return (
    <Input
      id={id}
      size="sm"
      aria-label={label}
      placeholder={placeholder}
      className={mono ? "v-mono" : undefined}
      {...draft}
    />
  );
}

/** The variables of the project as a token prop takes them: `--name`, grouped by collection. */
function TokenSelect({
  id,
  label,
  value,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  disabled: boolean;
  onChange: (next: string | null) => void;
}) {
  const t = useT("common");
  const tokens = useProjectTokens();
  const groups = Object.values(tokens.collections).map((collection) => ({
    name: collection.name,
    names: Object.values(collection.variables).map((variable) => cssName(variable)),
  }));
  const known = groups.some((group) => group.names.includes(value));
  return (
    <Select
      id={id}
      size="sm"
      className="v-mono"
      aria-label={label}
      value={value}
      disabled={disabled}
      onChange={(event) => {
        onChange(event.currentTarget.value === "" ? null : event.currentTarget.value);
      }}
    >
      <option value="">{t("design.component.default")}</option>
      {value !== "" && !known ? <option value={value}>{value}</option> : null}
      {groups.map((group) => (
        <optgroup key={group.name} label={group.name}>
          {group.names.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </optgroup>
      ))}
    </Select>
  );
}

/** One prop of the instance, with the control its type calls for. */
function PropControl({
  def,
  raw,
  disabled,
  write,
}: {
  def: PropDef;
  /** The attribute as written; null when absent (the default applies). */
  raw: string | null;
  disabled: boolean;
  write: (value: string | null) => void;
}) {
  const t = useT("common");
  const id = useId();
  const fallback =
    typeof def.default === "string" || typeof def.default === "number" ? String(def.default) : "";
  switch (def.type) {
    case "enum": {
      const options = def.options ?? [];
      const shown =
        raw !== null && options.includes(raw)
          ? raw
          : options.includes(fallback)
            ? fallback
            : (options[0] ?? "");
      return (
        <Prop label={def.name} htmlFor={id} className="vd-prop">
          <Select
            id={id}
            size="sm"
            value={shown}
            disabled={disabled}
            onChange={(event) => {
              write(event.currentTarget.value);
            }}
          >
            {options.map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </Select>
        </Prop>
      );
    }
    case "boolean": {
      const byDefault = def.default === true;
      const on = raw === null ? byDefault : raw.trim().toLowerCase() !== "false";
      return (
        <Prop label={def.name} className="vd-prop">
          <Toggle
            label={def.name}
            checked={on}
            disabled={disabled}
            onChange={(event) => {
              const next = event.currentTarget.checked;
              // Presence means true; `="false"` turns off a prop that defaults to true.
              write(next ? "" : byDefault ? FALSE_VALUE : null);
            }}
          />
        </Prop>
      );
    }
    case "token":
      return (
        <Prop label={def.name} htmlFor={id} className="vd-prop">
          <TokenSelect
            id={id}
            label={def.name}
            value={raw ?? ""}
            disabled={disabled}
            onChange={write}
          />
        </Prop>
      );
    case "number":
    case "string":
    case "asset":
      return (
        <Prop label={def.name} htmlFor={id} className="vd-prop">
          <DraftInput
            id={id}
            label={def.name}
            value={raw ?? ""}
            disabled={disabled}
            mono={def.type === "asset"}
            placeholder={
              def.type === "asset" ? t("design.component.assetPlaceholder") : fallback || undefined
            }
            onCommit={(next) => {
              write(next === "" ? null : next);
            }}
          />
        </Prop>
      );
  }
}

/** One slot of the instance: its text edited in place, or a way to its content. */
function SlotRow({
  slot,
  instance,
  disabled,
  applyTo,
  select,
}: {
  slot: SlotContent;
  instance: ResolvedInstance;
  disabled: boolean;
  applyTo: ReturnType<typeof useApplyTo>;
  select: (vid: string) => void;
}) {
  const t = useT("common");
  const id = useId();
  const label = slot.name === "" ? t("design.component.defaultSlot") : slot.name;
  let control;
  switch (slot.kind) {
    case "hostText":
      control = (
        <DraftInput
          id={id}
          label={label}
          value={slot.text}
          disabled={disabled}
          onCommit={(text) => {
            applyTo(instance.hostVid, { type: "text", text });
          }}
        />
      );
      break;
    case "text":
      control = (
        <DraftInput
          id={id}
          label={label}
          value={slot.text}
          disabled={disabled}
          onCommit={(text) => {
            applyTo(slot.vid, { type: "text", text });
          }}
        />
      );
      break;
    case "empty": {
      const text = escapeText(t("design.component.slotText"));
      const markup =
        slot.name === "" ? `<span>${text}</span>` : `<span slot="${slot.name}">${text}</span>`;
      control = (
        <Button
          size="sm"
          variant="ghost"
          disabled={disabled}
          onClick={() => {
            applyTo(instance.hostVid, { type: "insertInto", markup });
          }}
        >
          <Icon name="plus" />
          {t("design.component.addContent")}
        </Button>
      );
      break;
    }
    case "element":
      control = (
        <Button
          size="sm"
          variant="ghost"
          disabled={slot.vid === null}
          onClick={() => {
            if (slot.vid !== null) select(slot.vid);
          }}
        >
          <Icon name="target" />
          {t("design.component.selectContent")}
        </Button>
      );
      break;
  }
  return (
    <Prop
      label={label}
      htmlFor={slot.kind === "text" || slot.kind === "hostText" ? id : undefined}
      className="vd-prop"
    >
      {control}
    </Prop>
  );
}

/**
 * Component (07 · Instance, mock `elementPanel` section Component `.ed-inst`): for an instance,
 * or an element inside one (the panel then edits its host), the master, its variant axes and
 * props as controls by type, the content of its slots, "Go to master" and "Detach". Overrides are
 * attributes and children of the host in the page source, written through `applyTo`.
 */
export function ComponentPanel({ element }: DesignSectionProps) {
  const t = useT("common");
  const toast = useToast();
  const applyTo = useApplyTo(element);
  const { source } = usePageSource(element.sourceDocId);
  const instance = element.instance ?? null;
  if (instance === null) return null;
  const { component, hostVid } = instance;
  const disabled = !element.lock.canWrite;
  const raw = (name: string) =>
    instance.attributes.find((attr) => attr.name.toLowerCase() === name)?.value ?? null;
  const write = (name: string, value: string | null) => {
    applyTo(hostVid, { type: "attribute", name, value });
  };
  /** Selects an element of the page by vid, with its tag as the page source now writes it. */
  const select = (vid: string) => {
    const html = source?.get("html") ?? "";
    let tag: string;
    try {
      tag = locate(html).elements.get(vid)?.tagName ?? "";
    } catch {
      tag = "";
    }
    element.selectElement({ vid, tag });
  };
  return (
    <Section
      className="vd-sec"
      data-testid="design-component"
      aria-label={t("design.component.title")}
      title={
        <span className="vd-sec__title">
          <Icon name="component" size="sm" />
          {t("design.component.title")}
        </span>
      }
    >
      <div className="vd-inst">
        <Icon name="instance" />
        <div className="vd-inst__body">
          <b>{component.name}</b>
          <Text variant="micro">
            {instance.templateVid === null
              ? t("design.component.instance", { library: t("components.editor.projectLibrary") })
              : t("design.component.part", { tag: component.tag })}
          </Text>
        </div>
      </div>
      {(component.variants ?? []).map((axis) => {
        const current = raw(axis.name);
        const value = current !== null && axis.values.includes(current) ? current : axis.values[0];
        return (
          <Prop key={axis.id} label={axis.name} className="vd-prop">
            <Select
              size="sm"
              aria-label={axis.name}
              className="vd-inst__variant"
              value={value}
              disabled={disabled}
              onChange={(event) => {
                write(axis.name, event.currentTarget.value);
              }}
            >
              {axis.values.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </Select>
          </Prop>
        );
      })}
      {component.props.map((def) => (
        <PropControl
          key={def.id}
          def={def}
          raw={raw(def.name)}
          disabled={disabled}
          write={(value) => {
            write(def.name, value);
          }}
        />
      ))}
      {instance.slots.length > 0 ? (
        <>
          <div className="vd-label">{t("design.component.slots")}</div>
          {instance.slots.map((slot) => (
            <SlotRow
              key={slot.name}
              slot={slot}
              instance={instance}
              disabled={disabled}
              applyTo={applyTo}
              select={select}
            />
          ))}
        </>
      ) : null}
      <div className="vd-inst__actions">
        <Button
          size="sm"
          onClick={() => {
            openPanel(COMPONENT_EDITOR, {
              componentId: component.id,
            } satisfies ComponentEditorParams);
          }}
        >
          <Icon name="component" />
          {t("design.component.goToMaster")}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          icon
          aria-label={t("design.component.detach")}
          tip={t("design.component.detach")}
          disabled={disabled}
          onClick={() => {
            const result = applyTo(hostVid, { type: "detach", definitions: instance.definitions });
            if (result.status !== "applied") return;
            toast({ message: t("design.component.detached"), icon: "detach" });
            select(hostVid);
          }}
        >
          <Icon name="detach" />
        </Button>
      </div>
    </Section>
  );
}

defineDesignSection({ id: "component", order: 20, component: ComponentPanel });
