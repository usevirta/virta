import { useEffect, useRef, useState } from "react";
import { detachedValue, tokenLabel, varReference } from "../../../editor/visual/token-binding";
import { TokenPicker, useProjectTokens } from "../../../editor/visual/TokenPicker";
import { useT } from "../../../i18n/hooks";
import { Button, Checkbox, Grid, Icon, Section, Segmented, Select } from "../../../ui";
import { AssetPickerButton } from "../../left/assets/AssetPicker";
import {
  BORDER_STYLES,
  borderDecls,
  borderProperty,
  CORNERS,
  cornerDecls,
  declaredBorder,
  fieldToImage,
  fieldToShadowLength,
  fieldToValue,
  imageToField,
  NEW_SHADOW,
  opacityDecls,
  parseShadows,
  radiusDecls,
  readBorder,
  readOpacity,
  readRadius,
  shadowDecls,
  type BorderSide,
  type Shadow,
  type StyleDecls,
} from "./appearance-mapping";
import { ColorRow } from "./ColorRow";
import { defineDesignSection, type DesignSectionProps } from "./design-sections";
import { fieldToLength, lengthToField, plainDeclarations } from "./layout-mapping";
import { StyleSelect } from "./StyleSelect";
import { TokenField } from "./TokenField";
import { useApply } from "./use-apply";
import { ValueField } from "./ValueField";
import type { SegmentedOption } from "../../../ui";
import type { TokenSet } from "@virta/schema";

/** Opacity slider (mock `.ed-opacity`): the value follows the thumb, written when released. */
function OpacityRange({
  value,
  disabled,
  onCommit,
}: {
  value: number;
  disabled: boolean;
  onCommit: (percent: number) => void;
}) {
  const t = useT("common");
  const range = useRef<HTMLInputElement>(null);
  const [moving, setMoving] = useState<number | null>(null);
  const commit = useRef(onCommit);
  useEffect(() => {
    commit.current = onCommit;
  });
  // Keys pressed (held or repeated) are written once, when the last one is released.
  const keyboard = useRef(false);
  const finish = (element: HTMLInputElement) => {
    setMoving(null);
    const next = Number(element.value);
    if (next !== value) commit.current(next);
  };
  const latestValue = useRef(value);
  useEffect(() => {
    latestValue.current = value;
  });
  useEffect(() => {
    const element = range.current;
    if (!element) return;
    // `change` fires once the thumb is released, and for every key step: keys wait for keyup.
    const onChange = () => {
      if (keyboard.current) return;
      setMoving(null);
      const next = Number(element.value);
      if (next !== latestValue.current) commit.current(next);
    };
    element.addEventListener("change", onChange);
    return () => {
      element.removeEventListener("change", onChange);
    };
  }, []);
  const shown = moving ?? value;
  return (
    <div className="vd-opacity">
      <Icon name="opacity" size="sm" />
      <input
        ref={range}
        type="range"
        min={0}
        max={100}
        aria-label={t("design.appearance.opacity")}
        disabled={disabled}
        value={shown}
        onChange={(event) => {
          setMoving(Number(event.currentTarget.value));
        }}
        onKeyDown={() => {
          keyboard.current = true;
        }}
        onKeyUp={(event) => {
          keyboard.current = false;
          finish(event.currentTarget);
        }}
        onBlur={(event) => {
          if (!keyboard.current) return;
          keyboard.current = false;
          finish(event.currentTarget);
        }}
      />
      <span className="vd-opacity__value">{t("design.appearance.percent", { value: shown })}</span>
    </div>
  );
}

type ShadowRowProps = {
  shadow: Shadow;
  index: number;
  tokens: TokenSet;
  disabled: boolean;
  onChange: (next: Shadow) => void;
  onRemove: () => void;
};

function ShadowRow({ shadow, index, tokens, disabled, onChange, onRemove }: ShadowRowProps) {
  const t = useT("common");
  const n = index + 1;
  const lengths = [
    { key: "x", short: t("design.appearance.xShort"), label: t("design.appearance.x", { n }) },
    { key: "y", short: t("design.appearance.yShort"), label: t("design.appearance.y", { n }) },
    {
      key: "blur",
      short: t("design.appearance.blurShort"),
      label: t("design.appearance.blur", { n }),
    },
    {
      key: "spread",
      short: t("design.appearance.spreadShort"),
      label: t("design.appearance.spread", { n }),
    },
  ] as const;
  return (
    <div className="vd-shadow" role="group" aria-label={t("design.appearance.shadow", { n })}>
      <div className="vd-shadow__head">
        <span className="vd-box__label">{t("design.appearance.shadow", { n })}</span>
        <Checkbox
          className="vd-check"
          checked={shadow.inset}
          disabled={disabled}
          onChange={(event) => {
            onChange({ ...shadow, inset: event.currentTarget.checked });
          }}
        >
          {t("design.appearance.inset")}
        </Checkbox>
        <Button
          icon
          variant="ghost"
          size="sm"
          aria-label={t("design.appearance.removeShadow", { n })}
          disabled={disabled}
          onClick={onRemove}
        >
          <Icon name="minus" size="sm" />
        </Button>
      </div>
      <Grid columns={4}>
        {lengths.map(({ key, short, label }) => (
          <TokenField
            key={key}
            scope="effect"
            type="number"
            calc
            bindLabel={t("design.token.bind", { name: label })}
            scrub
            min={key === "blur" ? 0 : undefined}
            pre={short}
            label={label}
            value={lengthToField(shadow[key])}
            disabled={disabled}
            onCommit={(next) => {
              onChange({ ...shadow, [key]: fieldToShadowLength(next) });
            }}
          />
        ))}
      </Grid>
      <ColorRow
        label={t("design.appearance.color")}
        pickerLabel={t("design.appearance.shadowColor", { n })}
        value={shadow.color}
        rendered={shadow.color}
        tokens={tokens}
        disabled={disabled}
        onCommit={(color) => {
          onChange({ ...shadow, color: color ?? NEW_SHADOW.color });
        }}
        after={
          <TokenPicker
            scope="effect"
            type="color"
            label={t("design.appearance.bindShadow", { n })}
            current={shadow.color}
            disabled={disabled}
            onPick={(color) => {
              onChange({ ...shadow, color });
            }}
            onDetach={() => {
              onChange({
                ...shadow,
                color: detachedValue(tokens, shadow.color) ?? NEW_SHADOW.color,
              });
            }}
          />
        }
      />
    </div>
  );
}

/**
 * Appearance (04 · Visual editor, mock `elementPanel` section Appearance): background color and
 * image, corner radius (linked or per corner), border (all sides or one: width, style, color),
 * opacity and a list of shadows. Colors and the radius bind to project variables ("Bind to
 * variable" writes `var(--name)`); every field also takes a typed literal or `var(…)`.
 */
export function AppearancePanel({ element }: DesignSectionProps) {
  const t = useT("common");
  const apply = useApply(element);
  const tokens = useProjectTokens();
  const declared = plainDeclarations(element.declarations ?? {});
  const computed = element.computed?.styles ?? {};
  const disabled = !element.editable;
  const [side, setSide] = useState<BorderSide>("all");
  const radius = readRadius(declared, computed);
  const [corners, setCorners] = useState(!radius.linked);
  const write = (decls: StyleDecls) => {
    apply({ type: "style", decls });
  };

  const background = declared["background-color"] ?? computed["background-color"] ?? "";
  const border = readBorder(side, declared, computed);
  const declaredBorderColor = declaredBorder(side, "color", declared);
  const borderColor = declaredBorderColor ?? border.color;
  const renderedBorder = computed[borderProperty(side === "all" ? "top" : side, "color")] ?? "";
  const shadows = parseShadows(declared["box-shadow"] ?? computed["box-shadow"]);
  const radiusValue = declared["border-radius"];
  const radiusBound = varReference(radiusValue) !== null;

  const sides: SegmentedOption<BorderSide>[] = [
    { value: "all", label: t("design.appearance.allSides") },
    { value: "top", label: t("design.appearance.top") },
    { value: "right", label: t("design.appearance.right") },
    { value: "bottom", label: t("design.appearance.bottom") },
    { value: "left", label: t("design.appearance.left") },
  ];
  const cornerFields = [
    { pre: t("design.appearance.topLeftShort"), label: t("design.appearance.topLeft") },
    { pre: t("design.appearance.topRightShort"), label: t("design.appearance.topRight") },
    { pre: t("design.appearance.bottomRightShort"), label: t("design.appearance.bottomRight") },
    { pre: t("design.appearance.bottomLeftShort"), label: t("design.appearance.bottomLeft") },
  ];
  const styleLabel = (style: (typeof BORDER_STYLES)[number]) => {
    switch (style) {
      case "none":
        return t("design.appearance.styleNone");
      case "solid":
        return t("design.appearance.styleSolid");
      case "dashed":
        return t("design.appearance.styleDashed");
      case "dotted":
        return t("design.appearance.styleDotted");
      case "double":
        return t("design.appearance.styleDouble");
    }
  };
  const writeShadows = (next: readonly Shadow[]) => {
    write(shadowDecls(next, declared));
  };

  return (
    <Section
      className="vd-sec"
      data-testid="design-appearance"
      aria-label={t("design.appearance.title")}
      title={
        <span className="vd-sec__title">
          <Icon name="fill" size="sm" />
          {t("design.appearance.title")}
        </span>
      }
    >
      <ColorRow
        label={t("design.appearance.fill")}
        pickerLabel={t("design.appearance.fillPicker")}
        value={background}
        rendered={computed["background-color"] ?? ""}
        tokens={tokens}
        disabled={disabled}
        onCommit={(value) => {
          write({ "background-color": value });
        }}
        after={
          <TokenPicker
            scope="fill"
            label={t("design.appearance.bindFill")}
            current={declared["background-color"]}
            disabled={disabled}
            onPick={(value) => {
              write({ "background-color": value });
            }}
            onDetach={() => {
              write({
                "background-color": detachedValue(tokens, declared["background-color"]),
              });
            }}
          />
        }
      />
      <ValueField
        className="vd-row"
        pre={<Icon name="image" size="sm" />}
        label={t("design.appearance.image")}
        placeholder={t("design.appearance.imagePlaceholder")}
        value={imageToField(declared["background-image"] ?? computed["background-image"])}
        disabled={disabled}
        onCommit={(next) => {
          write({ "background-image": fieldToImage(next) });
        }}
        after={
          <AssetPickerButton
            disabled={disabled}
            onPick={(reference) => {
              write({ "background-image": fieldToImage(reference) });
            }}
          />
        }
      />

      <div className="vd-radius">
        {corners ? (
          <Grid columns={4}>
            {CORNERS.map((corner, index) => (
              <TokenField
                key={corner}
                scope="radius"
                bindLabel={t("design.token.bind", {
                  name: cornerFields[index]?.label ?? "",
                })}
                scrub
                min={0}
                pre={cornerFields[index]?.pre}
                label={cornerFields[index]?.label ?? ""}
                value={radius.corners[index] ?? ""}
                disabled={disabled}
                onCommit={(next) => {
                  write(cornerDecls(corner, next));
                }}
              />
            ))}
          </Grid>
        ) : (
          <TokenField
            scope="radius"
            bindLabel={t("design.appearance.bindRadius")}
            scrub
            min={0}
            pre={<Icon name="radius" size="sm" />}
            label={t("design.appearance.radius")}
            value={
              radiusBound && radiusValue !== undefined
                ? radiusValue
                : radius.linked
                  ? (radius.corners[0] ?? "")
                  : ""
            }
            disabled={disabled}
            onCommit={(next) => {
              write(radiusDecls(next));
            }}
          />
        )}
        <Button
          icon
          variant="ghost"
          size="sm"
          active={corners}
          aria-label={t("design.appearance.corners")}
          tip={t("design.appearance.corners")}
          onClick={() => {
            setCorners(!corners);
          }}
        >
          <Icon name="expand" size="sm" />
        </Button>
      </div>

      <div className="vd-box__head">
        <span className="vd-box__label">{t("design.appearance.border")}</span>
      </div>
      <Segmented
        block
        className="vd-sides"
        aria-label={t("design.appearance.borderSides")}
        value={side}
        options={sides}
        onValueChange={setSide}
      />
      <Grid columns={2} className="vd-grid">
        <TokenField
          scope="stroke"
          type="number"
          bindLabel={t("design.token.bind", { name: t("design.appearance.borderWidth") })}
          scrub
          min={0}
          pre={<Icon name="border" size="sm" />}
          label={t("design.appearance.borderWidth")}
          value={border.width}
          disabled={disabled}
          onCommit={(next) => {
            write(borderDecls(side, "width", fieldToLength(next)));
          }}
        />
        <Select
          size="sm"
          aria-label={t("design.appearance.borderStyle")}
          value={border.style}
          disabled={disabled}
          onChange={(event) => {
            write(borderDecls(side, "style", event.currentTarget.value));
          }}
        >
          {BORDER_STYLES.includes(border.style as (typeof BORDER_STYLES)[number]) ? null : (
            <option value={border.style}>{border.style}</option>
          )}
          {BORDER_STYLES.map((style) => (
            <option key={style} value={style}>
              {styleLabel(style)}
            </option>
          ))}
        </Select>
      </Grid>
      <ColorRow
        key={side}
        label={t("design.appearance.borderColorShort")}
        pickerLabel={t("design.appearance.borderColor")}
        value={borderColor}
        rendered={renderedBorder}
        tokens={tokens}
        disabled={disabled}
        onCommit={(value) => {
          write(borderDecls(side, "color", value));
        }}
        after={
          <TokenPicker
            scope="stroke"
            label={t("design.appearance.bindBorder")}
            current={declaredBorderColor}
            disabled={disabled}
            onPick={(value) => {
              write(borderDecls(side, "color", value));
            }}
            onDetach={() => {
              write(borderDecls(side, "color", detachedValue(tokens, declaredBorderColor)));
            }}
          />
        }
      />

      <OpacityRange
        value={readOpacity(declared.opacity ?? computed.opacity)}
        disabled={disabled}
        onCommit={(percent) => {
          write(opacityDecls(percent));
        }}
      />

      <StyleSelect
        element={element}
        prefix="fx-"
        styles={tokens.effectStyles}
        label={t("design.appearance.effectStyle")}
        none={t("design.appearance.effectStyleNone")}
        option={(style) => t("design.appearance.effectStyleOption", { name: style.name })}
      />
      <div className="vd-box__head">
        <span className="vd-box__label">{t("design.appearance.shadows")}</span>
        {shadows ? (
          <Button
            icon
            variant="ghost"
            size="sm"
            aria-label={t("design.appearance.addShadow")}
            tip={t("design.appearance.addShadow")}
            disabled={disabled}
            onClick={() => {
              writeShadows([...shadows, NEW_SHADOW]);
            }}
          >
            <Icon name="plus" size="sm" />
          </Button>
        ) : null}
      </div>
      {shadows ? (
        shadows.map((shadow, index) => (
          <ShadowRow
            key={index}
            shadow={shadow}
            index={index}
            tokens={tokens}
            disabled={disabled}
            onChange={(next) => {
              writeShadows(shadows.map((each, at) => (at === index ? next : each)));
            }}
            onRemove={() => {
              writeShadows(shadows.filter((_, at) => at !== index));
            }}
          />
        ))
      ) : (
        <ValueField
          pre={<Icon name="shadow" size="sm" />}
          label={t("design.appearance.shadowValue")}
          value={tokenLabel(tokens, declared["box-shadow"] ?? computed["box-shadow"] ?? "")}
          bound={varReference(declared["box-shadow"]) !== null}
          disabled={disabled}
          onCommit={(next) => {
            write({ "box-shadow": fieldToValue(next) });
          }}
        />
      )}
    </Section>
  );
}

defineDesignSection({ id: "appearance", order: 60, component: AppearancePanel });
