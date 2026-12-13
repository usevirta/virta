import { Tooltip as Primitive } from "radix-ui";
import { positionProps, type Placement } from "../overlay/placement";
import { Kbd } from "./Kbd";
import type { ReactElement, ReactNode } from "react";
import "./Tooltip.css";

export const TOOLTIP_DELAY_MS = 400;
const KEYBOARD_FOCUS = ":focus-visible";
const TOOLTIP_SKIP_DELAY_MS = 250;

export type TooltipProps = {
  /** Short text, already translated. */
  content: ReactNode;
  /** Shortcut shown next to the text, formatted for the platform by the caller. */
  kbd?: string;
  placement?: Placement;
  /** The element that triggers the tooltip. It must accept a ref and DOM event handlers. */
  /** Controlled open state, for documentation and tests. */
  open?: boolean;
  /** Portal target, `document.body` by default. */
  container?: HTMLElement | null;
  children: ReactElement;
};

/** Tooltip shown after a short delay on hover, immediately on keyboard focus (focus-visible only). */
export function Tooltip({
  content,
  kbd,
  placement = "top",
  open,
  container,
  children,
}: TooltipProps) {
  return (
    <Primitive.Provider delayDuration={TOOLTIP_DELAY_MS} skipDelayDuration={TOOLTIP_SKIP_DELAY_MS}>
      <Primitive.Root open={open}>
        <Primitive.Trigger
          asChild
          // Focus moved by a script after a pointer action (a popover taking focus) is not a hint.
          onFocus={(event) => {
            if (!event.currentTarget.matches(KEYBOARD_FOCUS)) event.preventDefault();
          }}
        >
          {children}
        </Primitive.Trigger>
        <Primitive.Portal container={container}>
          <Primitive.Content className="v-tip" {...positionProps(placement, 6)}>
            {content}
            {kbd ? <Kbd>{kbd}</Kbd> : null}
          </Primitive.Content>
        </Primitive.Portal>
      </Primitive.Root>
    </Primitive.Provider>
  );
}
