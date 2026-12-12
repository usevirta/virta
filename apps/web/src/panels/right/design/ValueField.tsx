import { useRef, useState, type PointerEvent, type ReactNode } from "react";
import { Field, Tooltip } from "../../../ui";
import { useDraft } from "./use-draft";

export type ValueFieldProps = {
  /** Short label or icon before the value (W, T, a gap icon). */
  pre: ReactNode;
  /** Accessible name and tooltip. */
  label: string;
  /** Tooltip instead of the label (a bound value's full variable name). */
  tip?: string;
  /** What the field shows while it is not being edited. */
  value: string;
  disabled: boolean;
  /** Called once with what the user typed (see `useDraft`). */
  onCommit: (next: string) => void;
  /** Placeholder when there is no value. */
  placeholder?: string;
  /** Buttons after the value (the variable picker). */
  after?: ReactNode;
  /** The value is a variable reference: shown with the bound look. */
  bound?: boolean;
  /** Dragging the prefix sideways changes a numeric value (Shift: by 10), written on release. */
  scrub?: boolean;
  /** Lowest value scrubbing reaches. */
  min?: number;
  className?: string;
};

/** Pixels of pointer travel per step while scrubbing. */
const SCRUB_PX = 2;
const NUMBER = /^(-?\d*\.?\d+)([a-z%]*)$/i;

/**
 * A value of a Design tab panel (size, gap, spacing, radius, ...): a design-system `Field` with
 * a short prefix, showing the page's value and writing what the user types on commit.
 */
export function ValueField({
  pre,
  label,
  tip,
  value,
  disabled,
  onCommit,
  placeholder,
  after,
  bound,
  scrub,
  min = Number.NEGATIVE_INFINITY,
  className,
}: ValueFieldProps) {
  const draft = useDraft(value, onCommit, disabled);
  const [scrubbed, setScrubbed] = useState<string | null>(null);
  // The latest scrubbed value for the release, which may come before a render shows it.
  const latest = useRef<string | null>(null);
  const start = useRef<{ x: number; base: number; unit: string } | null>(null);
  const handle =
    scrub && !disabled ? (
      <span
        className="vd-scrub"
        onPointerDown={(event: PointerEvent<HTMLSpanElement>) => {
          const parsed = NUMBER.exec(draft.value.trim() || "0");
          if (disabled || event.button !== 0 || !parsed) return;
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
          start.current = { x: event.clientX, base: Number(parsed[1]), unit: parsed[2] ?? "" };
        }}
        onPointerMove={(event) => {
          const from = start.current;
          if (!from) return;
          const steps = Math.trunc((event.clientX - from.x) / SCRUB_PX) * (event.shiftKey ? 10 : 1);
          const next = Math.max(min, Math.round((from.base + steps) * 100) / 100);
          latest.current = `${next}${from.unit}`;
          setScrubbed(latest.current);
        }}
        onPointerUp={() => {
          if (!start.current) return;
          start.current = null;
          const last = latest.current;
          latest.current = null;
          if (last !== null && last !== value && !disabled) onCommit(last);
          setScrubbed(null);
        }}
        onPointerCancel={() => {
          start.current = null;
          latest.current = null;
          setScrubbed(null);
        }}
        // The prefix is part of the field's label: a drag must not also focus the input.
        onClick={(event) => {
          event.preventDefault();
        }}
      >
        {pre}
      </span>
    ) : (
      pre
    );
  return (
    <Tooltip content={tip ?? label}>
      <Field
        className={className}
        pre={handle}
        post={after}
        bound={bound}
        aria-label={label}
        placeholder={placeholder}
        {...draft}
        value={scrubbed ?? draft.value}
      />
    </Tooltip>
  );
}
