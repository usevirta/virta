import { detachedValue, tokenLabel, varReference } from "../../../editor/visual/token-binding";
import { TokenPicker, useProjectTokens } from "../../../editor/visual/TokenPicker";
import { useT } from "../../../i18n/hooks";
import { ValueField, type ValueFieldProps } from "./ValueField";
import type { VariableScope, VariableType } from "@virta/schema";

export type TokenFieldProps = Omit<ValueFieldProps, "bound"> & {
  /** What the value is used for: filters the variables offered by type and scope. */
  scope: VariableScope;
  /** The variable type offered, when the scope takes several (an effect's length). */
  type?: VariableType;
  /** Accessible name of the variable picker. */
  bindLabel: string;
  /**
   * The field takes a length (default): a unitless number variable is converted to pixels. Off
   * for unitless values (line height, weight).
   */
  length?: boolean;
  /** Writes every variable through `calc()` (a length in a value list, see `bindValue`). */
  calc?: boolean;
};

/**
 * A value field that binds to project variables (mock `field(…, { token })`, `.ed-tokbtn`): the
 * picker writes `var(--name)` through `onCommit`; a bound value shows the variable's name with
 * the bound look and a detach action, which writes the variable's value as a literal.
 */
export function TokenField({
  scope,
  type,
  bindLabel,
  length = true,
  calc = false,
  value,
  after,
  ...props
}: TokenFieldProps) {
  const t = useT("common");
  const tokens = useProjectTokens();
  const bound = varReference(value) !== null;
  const detached = bound ? detachedValue(tokens, value, length) : null;
  const name = bound ? tokenLabel(tokens, value) : value;
  return (
    <ValueField
      {...props}
      // A narrow field cuts the variable's name: the tooltip has it whole.
      tip={bound ? t("design.token.boundTip", { label: props.label, name }) : undefined}
      value={name}
      bound={bound}
      scrub={bound ? false : props.scrub}
      after={
        <>
          {after}
          <TokenPicker
            scope={scope}
            type={type}
            label={bindLabel}
            length={length}
            calc={calc}
            current={value}
            disabled={props.disabled}
            onPick={props.onCommit}
            onDetach={
              detached === null
                ? undefined
                : () => {
                    props.onCommit(detached);
                  }
            }
          />
        </>
      }
    />
  );
}
