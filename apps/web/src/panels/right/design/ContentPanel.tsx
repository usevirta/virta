import { MANAGED_CLASS_PREFIX } from "@virta/render/managed-css";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { useT } from "../../../i18n/hooks";
import { Badge, Button, Icon, Input, Prop, Section, Textarea, Tooltip } from "../../../ui";
import { AssetPickerButton } from "../../left/assets/AssetPicker";
import { defineDesignSection, type DesignSectionProps } from "./design-sections";
import { useApply } from "./use-apply";
import { useDraft } from "./use-draft";
import type { VisualElement } from "../../../editor/visual/useSelectedElement";

/** Attributes the panel lists as their own fields, by tag; `id` and `aria-label` for all. */
const FIELDS_BY_TAG: Readonly<Record<string, readonly string[]>> = {
  a: ["href"],
  area: ["href", "alt"],
  img: ["src", "alt"],
  video: ["src"],
  audio: ["src"],
  source: ["src"],
  iframe: ["src"],
  embed: ["src"],
  input: ["placeholder", "value", "type", "name"],
  textarea: ["placeholder", "name"],
  select: ["name"],
};
const COMMON_FIELDS = ["id", "aria-label"] as const;

/** Written by the vid normalizer: shown, never edited from the panel. */
const VID_ATTRIBUTE = "data-vid";
const CLASS_ATTRIBUTE = "class";

/** Empty means "no attribute", except for `alt` where an empty value marks a decorative image. */
const KEEP_EMPTY: ReadonlySet<string> = new Set(["alt"]);

/** The fields of an element: tag-specific ones, then the common ones. */
export function contentFields(tag: string): readonly string[] {
  return [...(FIELDS_BY_TAG[tag] ?? []), ...COMMON_FIELDS];
}

const isManagedClass = (name: string) => name.startsWith(MANAGED_CLASS_PREFIX);
const splitClasses = (value: string) => value.split(/\s+/).filter((name) => name !== "");

type Row = { name: string; value: string };

/** One attribute value, written on commit. */
function AttributeInput({
  id,
  label,
  value,
  disabled,
  placeholder,
  onCommit,
}: {
  id?: string;
  label: string;
  value: string;
  disabled: boolean;
  placeholder?: string;
  onCommit: (next: string) => void;
}) {
  const draft = useDraft(value, onCommit, disabled);
  return <Input id={id} size="sm" aria-label={label} placeholder={placeholder} {...draft} />;
}

function TextContent({ element, text }: { element: VisualElement; text: string }) {
  const t = useT("common");
  const apply = useApply(element);
  const draft = useDraft(
    text,
    (next) => {
      apply({ type: "text", text: next });
    },
    !element.editable,
  );
  return <Textarea className="vd-text" rows={2} aria-label={t("design.content.text")} {...draft} />;
}

function NewAttribute({ element, onDone }: { element: VisualElement; onDone: () => void }) {
  const t = useT("common");
  const apply = useApply(element);
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const nameInput = useRef<HTMLInputElement>(null);
  // The row opens on demand: the name is what the user types next.
  useEffect(() => {
    nameInput.current?.focus();
  }, []);
  const add = () => {
    const key = name.trim();
    if (key === "") {
      onDone();
      return;
    }
    const result = apply({ type: "attribute", name: key, value });
    if (result.status === "applied" || result.status === "unchanged") onDone();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      add();
    } else if (event.key === "Escape") {
      onDone();
    }
  };
  return (
    <div className="vd-attr vd-attr--new">
      <Input
        size="sm"
        className="vd-attr__name"
        aria-label={t("design.content.attributeName")}
        placeholder={t("design.content.attributeName")}
        ref={nameInput}
        value={name}
        onChange={(event) => {
          setName(event.currentTarget.value);
        }}
        onKeyDown={onKeyDown}
      />
      <Input
        size="sm"
        aria-label={t("design.content.attributeValue")}
        placeholder={t("design.content.attributeValue")}
        value={value}
        onChange={(event) => {
          setValue(event.currentTarget.value);
        }}
        onKeyDown={onKeyDown}
      />
      <Button size="sm" variant="ghost" icon aria-label={t("design.content.add")} onClick={add}>
        <Icon name="check" />
      </Button>
    </div>
  );
}

/**
 * Content (04 · Visual editor, mock `elementPanel` section Content): the text of a text-only
 * element, the attributes that matter for its tag (`src`, `alt`, `href`, ...) and every other
 * attribute (add, edit, remove). `data-vid` and the managed `virta-*` classes are read-only.
 * Writes to `html` through `element.apply`.
 */
export function ContentPanel({ element }: DesignSectionProps) {
  const t = useT("common");
  const apply = useApply(element);
  const baseId = useId();
  const [adding, setAdding] = useState(false);
  const written = element.written;
  if (written === null) return null;
  const disabled = !element.editable;
  const fields = contentFields(element.tag);
  const valueOf = (name: string) =>
    written.attributes.find((attr) => attr.name.toLowerCase() === name)?.value;
  const setAttribute = (name: string, value: string | null) => {
    apply({ type: "attribute", name, value });
  };
  const others: Row[] = written.attributes.filter(
    (attr) => !fields.includes(attr.name.toLowerCase()),
  );
  const classes = splitClasses(valueOf(CLASS_ATTRIBUTE) ?? "");
  // The text is edited only when the source and the render agree it is text only.
  const text = element.computed?.textOnly === false ? null : written.text;

  return (
    <Section
      className="vd-sec"
      data-testid="design-content"
      aria-label={t("design.content.title")}
      title={
        <span className="vd-sec__title">
          <Icon name="text" size="sm" />
          {t("design.content.title")}
        </span>
      }
    >
      {text !== null ? <TextContent element={element} text={text} /> : null}
      {fields.map((name) => {
        const id = `${baseId}-${name}`;
        return (
          <Prop
            key={name}
            label={name}
            htmlFor={id}
            className={name === "src" ? "vd-prop vd-prop--asset" : "vd-prop"}
          >
            <AttributeInput
              id={id}
              label={name}
              value={valueOf(name) ?? ""}
              disabled={disabled}
              placeholder={
                name === "src" ? t("design.content.srcPlaceholder") : t("design.content.unset")
              }
              onCommit={(next) => {
                setAttribute(name, next === "" && !KEEP_EMPTY.has(name) ? null : next);
              }}
            />
            {name === "src" ? (
              <AssetPickerButton
                disabled={disabled}
                onPick={(reference) => {
                  setAttribute(name, reference);
                }}
              />
            ) : null}
          </Prop>
        );
      })}
      {others.length > 0 || !disabled ? (
        <div className="vd-label">{t("design.content.attributes")}</div>
      ) : null}
      {others.map(({ name, value }) => {
        const key = name.toLowerCase();
        if (key === VID_ATTRIBUTE) {
          return (
            <div key={name} className="vd-attr">
              <span className="vd-attr__label">{name}</span>
              <Input size="sm" aria-label={name} value={value} readOnly disabled />
              <Tooltip content={t("design.content.managed")}>
                <span className="vd-attr__lock">
                  <Icon name="lock" size="sm" />
                </span>
              </Tooltip>
            </div>
          );
        }
        const isClass = key === CLASS_ATTRIBUTE;
        const shown = isClass
          ? splitClasses(value)
              .filter((c) => !isManagedClass(c))
              .join(" ")
          : value;
        return (
          <div key={name} className="vd-attr">
            <span className="vd-attr__label">{name}</span>
            <AttributeInput
              label={name}
              value={shown}
              disabled={disabled}
              onCommit={(next) => {
                // `apply` keeps the managed classes, whatever is typed.
                setAttribute(name, isClass && next.trim() === "" ? null : next);
              }}
            />
            <Button
              size="sm"
              variant="ghost"
              icon
              aria-label={t("design.content.remove", { name })}
              disabled={disabled || (isClass && classes.some(isManagedClass))}
              onClick={() => {
                setAttribute(name, null);
              }}
            >
              <Icon name="close" />
            </Button>
          </div>
        );
      })}
      {adding && !disabled ? (
        <NewAttribute
          element={element}
          onDone={() => {
            setAdding(false);
          }}
        />
      ) : null}
      {!disabled && !adding ? (
        <Button
          size="sm"
          variant="ghost"
          className="vd-add"
          onClick={() => {
            setAdding(true);
          }}
        >
          <Icon name="plus" />
          {t("design.content.addAttribute")}
        </Button>
      ) : null}
      {classes.length > 0 ? (
        <div className="vd-classes" aria-label={t("design.content.classes")}>
          {classes.map((name) => (
            <Badge key={name} tone={isManagedClass(name) ? "accent" : undefined}>
              {`.${name}`}
            </Badge>
          ))}
        </div>
      ) : null}
    </Section>
  );
}

defineDesignSection({ id: "content", order: 10, component: ContentPanel });
