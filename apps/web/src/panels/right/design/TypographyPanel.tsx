import { detachedValue, varReference } from "../../../editor/visual/token-binding";
import { TokenPicker, useProjectTokens } from "../../../editor/visual/TokenPicker";
import { FamilyPicker } from "../../../features/fonts/FontsManager";
import { useT } from "../../../i18n/hooks";
import { Field, Grid, Icon, Section, Segmented, Select } from "../../../ui";
import { useLeftPanel } from "../../left/left-context";
import { ColorRow } from "./ColorRow";
import { defineDesignSection, type DesignSectionProps } from "./design-sections";
import { fieldToLength, lengthToField, plainDeclarations } from "./layout-mapping";
import { StyleSelect } from "./StyleSelect";
import { TokenField } from "./TokenField";
import {
  FONT_WEIGHTS,
  TEXT_DECORATIONS,
  TEXT_TRANSFORMS,
  fieldToLineHeight,
  letterSpacingToField,
  lineHeightToField,
  readTextAlign,
  type TextAlign,
} from "./typography-mapping";
import { useApply } from "./use-apply";
import type { SegmentedOption } from "../../../ui";

/**
 * Typography (04 · Visual editor, mock `elementPanel` section Typography): font family, size,
 * weight, line height, letter spacing, color, alignment, transform and decoration, as loose
 * values or a project text style (its `.ts-<name>` class). Every value binds to project variables
 * and also takes a typed literal or `var(…)`.
 */
export function TypographyPanel({ element }: DesignSectionProps) {
  const t = useT("common");
  const project = useLeftPanel()?.project ?? null;
  const apply = useApply(element);
  const tokens = useProjectTokens();
  const declared = plainDeclarations(element.declarations ?? {});
  const computed = element.computed?.styles ?? {};
  const disabled = !element.editable;
  const write = (property: string, value: string | null) => {
    apply({ type: "style", decls: { [property]: value } });
  };
  const read = (property: string) => declared[property] ?? computed[property] ?? "";
  const setter = (property: string) => (value: string | null) => {
    write(property, value);
  };
  /** A typed field: a bound value shows the variable's name, a literal its field form. */
  const text = (
    property: string,
    toField: (value: string) => string,
    toValue: (input: string) => string | null,
  ) => {
    const bound = varReference(declared[property]) !== null;
    return {
      bound,
      value: bound ? (declared[property] ?? "") : toField(read(property)),
      onCommit: (input: string) => {
        write(property, toValue(input));
      },
    };
  };
  const asIs = (value: string) => value;
  const trimmed = (input: string) => (input.trim() === "" ? null : input.trim());

  const familyField = text("font-family", asIs, trimmed);
  const sizeField = text("font-size", lengthToField, fieldToLength);
  const weightField = text("font-weight", asIs, trimmed);
  const lineHeightField = text("line-height", lineHeightToField, fieldToLineHeight);
  const spacingField = text("letter-spacing", letterSpacingToField, fieldToLength);
  const setWeight = setter("font-weight");
  const setColor = setter("color");
  const setAlign = setter("text-align");
  const setTransform = setter("text-transform");
  const setDecoration = setter("text-decoration-line");
  const color = read("color");
  const weightRef = declared["font-weight"];
  const colorRef = declared.color;
  const weight = read("font-weight");
  const align = readTextAlign(read("text-align"));
  const transform = read("text-transform") || "none";
  const decoration = (read("text-decoration-line") || "none").split(/\s+/)[0] ?? "none";
  const aligns: SegmentedOption<TextAlign>[] = [
    { value: "left", icon: "textLeft", label: t("design.typography.left"), iconOnly: true },
    { value: "center", icon: "textCenter", label: t("design.typography.center"), iconOnly: true },
    { value: "right", icon: "textRight", label: t("design.typography.right"), iconOnly: true },
    {
      value: "justify",
      icon: "textJustify",
      label: t("design.typography.justify"),
      iconOnly: true,
    },
  ];
  const transformLabel = (value: (typeof TEXT_TRANSFORMS)[number]) => {
    switch (value) {
      case "none":
        return t("design.typography.transformNone");
      case "uppercase":
        return t("design.typography.uppercase");
      case "lowercase":
        return t("design.typography.lowercase");
      case "capitalize":
        return t("design.typography.capitalize");
    }
  };
  const decorationLabel = (value: (typeof TEXT_DECORATIONS)[number]) => {
    switch (value) {
      case "none":
        return t("design.typography.decorationNone");
      case "underline":
        return t("design.typography.underline");
      case "line-through":
        return t("design.typography.lineThrough");
      case "overline":
        return t("design.typography.overline");
    }
  };
  // A value of the page outside the lists stays selectable as it is.
  const extra = (value: string, list: readonly string[]) =>
    value !== "" && !list.includes(value) ? <option value={value}>{value}</option> : null;

  const weightPicker = (
    <TokenPicker
      scope="font-weight"
      label={t("design.typography.bindWeight")}
      current={weightRef}
      disabled={disabled}
      onPick={setWeight}
    />
  );

  return (
    <Section
      className="vd-sec"
      data-testid="design-typography"
      aria-label={t("design.typography.title")}
      title={
        <span className="vd-sec__title">
          <Icon name="type" size="sm" />
          {t("design.typography.title")}
        </span>
      }
    >
      <StyleSelect
        element={element}
        prefix="ts-"
        styles={tokens.textStyles}
        label={t("design.typography.textStyle")}
        none={t("design.typography.textStyleNone")}
        option={(style) =>
          typeof style.fontSize === "number" && typeof style.lineHeight === "number"
            ? t("design.typography.textStyleOption", {
                name: style.name,
                size: style.fontSize,
                lineHeight: style.lineHeight,
              })
            : style.name
        }
      />
      <TokenField
        className="vd-row"
        scope="font-family"
        length={false}
        bindLabel={t("design.typography.bindFamily")}
        pre={t("design.typography.familyShort")}
        label={t("design.typography.family")}
        value={familyField.value}
        onCommit={familyField.onCommit}
        disabled={disabled}
      />
      <FamilyPicker project={project} disabled={disabled} onPick={familyField.onCommit} />
      <Grid columns={2} className="vd-typo">
        <TokenField
          scope="size"
          bindLabel={t("design.token.bind", { name: t("design.typography.size") })}
          scrub
          min={1}
          pre={t("design.typography.sizeShort")}
          label={t("design.typography.size")}
          value={sizeField.value}
          onCommit={sizeField.onCommit}
          disabled={disabled}
        />
        {weightField.bound ? (
          <TokenField
            scope="font-weight"
            length={false}
            bindLabel={t("design.typography.bindWeight")}
            pre={t("design.typography.weightShort")}
            label={t("design.typography.weight")}
            value={weightField.value}
            onCommit={weightField.onCommit}
            disabled={disabled}
          />
        ) : (
          <Field pre={t("design.typography.weightShort")} post={weightPicker}>
            <select
              aria-label={t("design.typography.weight")}
              value={weight}
              disabled={disabled}
              onChange={(event) => {
                setWeight(event.currentTarget.value);
              }}
            >
              {extra(weight, FONT_WEIGHTS)}
              {FONT_WEIGHTS.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </Field>
        )}
        <TokenField
          scope="size"
          bindLabel={t("design.token.bind", { name: t("design.typography.lineHeight") })}
          length={false}
          pre={t("design.typography.lineHeightShort")}
          label={t("design.typography.lineHeight")}
          value={lineHeightField.value}
          onCommit={lineHeightField.onCommit}
          disabled={disabled}
        />
        <TokenField
          scope="size"
          bindLabel={t("design.token.bind", { name: t("design.typography.letterSpacing") })}
          scrub
          pre={t("design.typography.letterSpacingShort")}
          label={t("design.typography.letterSpacing")}
          value={spacingField.value}
          onCommit={spacingField.onCommit}
          disabled={disabled}
        />
      </Grid>
      <ColorRow
        label={t("design.typography.color")}
        pickerLabel={t("design.typography.colorPicker")}
        value={color}
        rendered={computed.color ?? ""}
        tokens={tokens}
        disabled={disabled}
        onCommit={setColor}
        after={
          <TokenPicker
            scope="text"
            label={t("design.typography.bindColor")}
            current={colorRef}
            disabled={disabled}
            onPick={setColor}
            onDetach={() => {
              setColor(detachedValue(tokens, colorRef));
            }}
          />
        }
      />
      <Segmented
        block
        disabled={disabled}
        className="vd-align-text"
        aria-label={t("design.typography.align")}
        value={align ?? "left"}
        options={aligns}
        onValueChange={setAlign}
      />
      <Grid columns={2} className="vd-grid">
        <Select
          size="sm"
          aria-label={t("design.typography.transform")}
          value={transform}
          disabled={disabled}
          onChange={(event) => {
            setTransform(event.currentTarget.value);
          }}
        >
          {extra(transform, TEXT_TRANSFORMS)}
          {TEXT_TRANSFORMS.map((value) => (
            <option key={value} value={value}>
              {transformLabel(value)}
            </option>
          ))}
        </Select>
        <Select
          size="sm"
          aria-label={t("design.typography.decoration")}
          value={decoration}
          disabled={disabled}
          onChange={(event) => {
            setDecoration(event.currentTarget.value);
          }}
        >
          {extra(decoration, TEXT_DECORATIONS)}
          {TEXT_DECORATIONS.map((value) => (
            <option key={value} value={value}>
              {decorationLabel(value)}
            </option>
          ))}
        </Select>
      </Grid>
    </Section>
  );
}

defineDesignSection({ id: "typography", order: 70, component: TypographyPanel });
