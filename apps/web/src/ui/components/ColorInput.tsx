import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { cx } from "../cx";
import { Tooltip } from "./Tooltip";
import "./ColorInput.css";

export type ColorInputProps = Omit<ComponentProps<"input">, "size" | "type" | "children"> & {
  /** Short visible label (Fill, Border). */
  label: string;
  /** The color drawn in the swatch: any CSS color of the user's content. */
  swatch: string;
  /** Accessible name of the native color picker behind the swatch. */
  pickerLabel: string;
  /** Called once with `#rrggbb` when a color is picked (not on every move of the picker). */
  onPick: (hex: string) => void;
  /** The value is tied to a token. */
  bound?: boolean;
  /** Tooltip of a dot telling the value is a literal that could be a token; no dot when unset. */
  unboundTip?: string;
  /** Buttons after the value (a token picker). */
  after?: ReactNode;
};

/** `#rgb`, `#rrggbb` or an opaque `rgb()` as `#RRGGBB`; null for anything else. */
export function colorToHex(color: string): string | null {
  const value = color.trim().toLowerCase();
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(value);
  if (short)
    return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`.toUpperCase();
  if (/^#[0-9a-f]{6}$/.test(value)) return value.toUpperCase();
  const rgb = /^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)\s*(?:[,/]\s*([\d.]+%?))?\s*\)$/.exec(value);
  if (!rgb) return null;
  const alpha = rgb[4];
  if (alpha !== undefined && (alpha.endsWith("%") ? parseFloat(alpha) / 100 : Number(alpha)) < 1)
    return null;
  const hex = [rgb[1], rgb[2], rgb[3]]
    .map((channel) => Math.min(255, Number(channel)).toString(16).padStart(2, "0"))
    .join("");
  return `#${hex}`.toUpperCase();
}

/**
 * A color property (mock editor.css `.ed-color`): a swatch opening the system color picker, a
 * label and the value as text (a literal or a token reference), with room for a token picker.
 */
export function ColorInput({
  label,
  swatch,
  pickerLabel,
  onPick,
  bound,
  unboundTip,
  after,
  disabled,
  className,
  ...input
}: ColorInputProps) {
  const picker = useRef<HTMLInputElement>(null);
  // What the picker shows while it is open; the swatch follows it until a color is picked.
  const [picking, setPicking] = useState<string | null>(null);
  const pick = useRef(onPick);
  useEffect(() => {
    pick.current = onPick;
  });
  useEffect(() => {
    const element = picker.current;
    if (!element) return;
    // `change` fires once, when the picker closes on a color; React's onChange is every move.
    const onChange = () => {
      setPicking(null);
      pick.current(element.value.toUpperCase());
    };
    element.addEventListener("change", onChange);
    return () => {
      element.removeEventListener("change", onChange);
    };
  }, []);
  return (
    <div className={cx("v-color", bound && "is-bound", className)}>
      <label className="v-color__sw" style={{ background: picking ?? swatch }}>
        <input
          ref={picker}
          type="color"
          aria-label={pickerLabel}
          disabled={disabled}
          value={picking ?? colorToHex(swatch) ?? "#000000"}
          onChange={(event) => {
            setPicking(event.currentTarget.value);
          }}
        />
      </label>
      <span className="v-color__label">{label}</span>
      <input className="v-color__val" disabled={disabled} spellCheck={false} {...input} />
      {unboundTip ? (
        <Tooltip content={unboundTip}>
          <span className="v-color__unbound" role="img" aria-label={unboundTip} />
        </Tooltip>
      ) : null}
      {after}
    </div>
  );
}
