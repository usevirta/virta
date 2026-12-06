import { cx } from "../cx";
import "./SwatchPicker.css";

export type SwatchOption<V extends string> = {
  value: V;
  /** Any CSS color, a token reference included. */
  color: string;
  /** Accessible name of the swatch. */
  label: string;
};

export type SwatchPickerProps<V extends string> = {
  value: V | null;
  onValueChange: (value: V) => void;
  options: readonly SwatchOption<V>[];
  /** Accessible name of the group. */
  "aria-label": string;
  disabled?: boolean;
  className?: string;
};

/** A row of round color swatches to pick one from (sticky color, shape fill and stroke). */
export function SwatchPicker<V extends string>({
  value,
  onValueChange,
  options,
  disabled,
  className,
  "aria-label": ariaLabel,
}: SwatchPickerProps<V>) {
  return (
    <div role="radiogroup" aria-label={ariaLabel} className={cx("v-swatches", className)}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={option.value === value}
          aria-label={option.label}
          title={option.label}
          disabled={disabled}
          className={cx("v-swatch-opt", option.value === value && "is-active")}
          style={{ background: option.color }}
          onClick={() => {
            onValueChange(option.value);
          }}
        />
      ))}
    </div>
  );
}
