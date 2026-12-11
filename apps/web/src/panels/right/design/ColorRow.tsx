import { tokenLabel, varReference } from "../../../editor/visual/token-binding";
import { useT } from "../../../i18n/hooks";
import { ColorInput } from "../../../ui";
import { colorToField, fieldToValue, safeSwatch } from "./appearance-mapping";
import { useDraft } from "./use-draft";
import type { TokenSet } from "@virta/schema";
import type { ReactNode } from "react";

export type ColorRowProps = {
  label: string;
  pickerLabel: string;
  /** What is declared, or else rendered, for the property. */
  value: string;
  /** The rendered color, for the swatch. */
  rendered: string;
  tokens: TokenSet;
  disabled: boolean;
  onCommit: (value: string | null) => void;
  after?: ReactNode;
};

/** A color property: swatch with the system picker, the value as text, a token picker. */
export function ColorRow({
  label,
  pickerLabel,
  value,
  rendered,
  tokens,
  disabled,
  onCommit,
  after,
}: ColorRowProps) {
  const t = useT("common");
  const bound = varReference(value) !== null;
  const shown = bound ? tokenLabel(tokens, value) : colorToField(value);
  const draft = useDraft(
    shown,
    (next) => {
      onCommit(fieldToValue(next));
    },
    disabled,
  );
  return (
    <ColorInput
      className="vd-color"
      label={label}
      aria-label={label}
      pickerLabel={pickerLabel}
      swatch={safeSwatch(rendered)}
      bound={bound}
      unboundTip={
        !bound && shown !== "" && shown !== "transparent"
          ? t("design.appearance.unbound")
          : undefined
      }
      onPick={(hex) => {
        if (!disabled) onCommit(hex);
      }}
      after={after}
      {...draft}
    />
  );
}
