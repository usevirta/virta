import { useT } from "../../../i18n/hooks";
import { Grid, Icon, Section, Select } from "../../../ui";
import { defineDesignSection, type DesignSectionProps } from "./design-sections";
import { fieldToLength, lengthToField, plainDeclarations } from "./layout-mapping";
import {
  fixedSizeDecls,
  readSizeMode,
  sizeModeDecls,
  type SizeDecls,
  type SizeDim,
  type SizeMode,
} from "./size-mapping";
import { TokenField } from "./TokenField";
import { useApply } from "./use-apply";

const MODES: readonly SizeMode[] = ["auto", "fixed", "hug", "fill"];

/** A computed or declared limit as the field shows it: `none` and `auto` read as no limit. */
function limitToField(value: string | undefined): string {
  const trimmed = (value ?? "").trim();
  return trimmed === "none" || trimmed === "auto" ? "" : lengthToField(trimmed);
}

/**
 * Size (04 · Visual editor, mock `elementPanel` section Size): width and height with their mode
 * (auto, fixed, hug, fill; `size-mapping`), the current rendered size, and min/max limits.
 */
export function DimensionsPanel({ element }: DesignSectionProps) {
  const t = useT("common");
  const apply = useApply(element);
  const declared = plainDeclarations(element.declarations ?? {});
  const computed = element.computed?.styles ?? {};
  const parent = element.computed?.parent ?? null;
  const rect = element.computed?.rect;
  const disabled = !element.editable;
  const write = (decls: SizeDecls) => {
    apply({ type: "style", decls });
  };
  const modeLabel = (mode: SizeMode) => {
    switch (mode) {
      case "auto":
        return t("design.size.auto");
      case "fixed":
        return t("design.size.fixed");
      case "hug":
        return t("design.size.hug");
      case "fill":
        return t("design.size.fill");
    }
  };

  const row = (dim: SizeDim) => {
    const mode = readSizeMode(dim, declared, parent);
    const rendered = dim === "width" ? (rect?.width ?? 0) : (rect?.height ?? 0);
    const value =
      mode === "fixed"
        ? lengthToField(declared[dim])
        : lengthToField(computed[dim] ?? (rect ? `${Math.round(rendered)}px` : ""));
    const label = dim === "width" ? t("design.size.width") : t("design.size.height");
    return (
      <div className="vd-size" key={dim}>
        <TokenField
          scope="size"
          bindLabel={t("design.token.bind", { name: label })}
          pre={dim === "width" ? t("design.size.widthShort") : t("design.size.heightShort")}
          label={label}
          value={value}
          disabled={disabled}
          onCommit={(next) => {
            write(fixedSizeDecls(dim, fieldToLength(next), declared, parent));
          }}
        />
        <Select
          size="sm"
          aria-label={dim === "width" ? t("design.size.widthMode") : t("design.size.heightMode")}
          value={mode}
          disabled={disabled}
          onChange={(event) => {
            const next = event.currentTarget.value as SizeMode;
            write(sizeModeDecls(dim, next, declared, parent, rendered));
          }}
        >
          {MODES.map((option) => (
            <option key={option} value={option}>
              {modeLabel(option)}
            </option>
          ))}
        </Select>
      </div>
    );
  };

  const limits = [
    {
      property: "min-width",
      pre: t("design.size.minWidthShort"),
      label: t("design.size.minWidth"),
    },
    {
      property: "max-width",
      pre: t("design.size.maxWidthShort"),
      label: t("design.size.maxWidth"),
    },
    {
      property: "min-height",
      pre: t("design.size.minHeightShort"),
      label: t("design.size.minHeight"),
    },
    {
      property: "max-height",
      pre: t("design.size.maxHeightShort"),
      label: t("design.size.maxHeight"),
    },
  ];

  return (
    <Section
      className="vd-sec"
      data-testid="design-size"
      aria-label={t("design.size.title")}
      title={
        <span className="vd-sec__title">
          <Icon name="expand" size="sm" />
          {t("design.size.title")}
        </span>
      }
    >
      {row("width")}
      {row("height")}
      <Grid columns={2} className="vd-limits">
        {limits.map(({ property, pre, label }) => (
          <TokenField
            key={property}
            scope="size"
            bindLabel={t("design.token.bind", { name: label })}
            pre={pre}
            label={label}
            value={limitToField(declared[property] ?? computed[property])}
            disabled={disabled}
            onCommit={(next) => {
              write({ [property]: fieldToLength(next) });
            }}
          />
        ))}
      </Grid>
    </Section>
  );
}

defineDesignSection({ id: "size", order: 40, component: DimensionsPanel });
