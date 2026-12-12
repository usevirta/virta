import { Popover as Primitive } from "radix-ui";
import { useMemo, type ReactElement, type ReactNode } from "react";
import { cx } from "../cx";
import { measurable, positionProps, type Anchor, type Placement } from "../overlay/placement";
import "./Popover.css";

export type PopoverProps = {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Element that toggles the popover. Use `anchor` instead to attach to something else. */
  trigger?: ReactElement;
  /**
   * Attach to an element, a rectangle or a point. Keep the object stable between renders
   * (state or a ref), a new object on every render makes the popover re-measure each time.
   */
  anchor?: Anchor;
  placement?: Placement;
  offset?: number;
  /** Heading row. Also the accessible name unless `aria-label` is given. */
  title?: string;
  "aria-label"?: string;
  /** Padded body (`v-popover--pad`) for free content. */
  pad?: boolean;
  /** Keep attached to an anchor moving on the canvas. */
  follow?: boolean;
  /** Portal target, `document.body` by default. */
  container?: HTMLElement | null;
  className?: string;
  children: ReactNode;
};

/** Floating card anchored to an element, a rectangle or a point. Closes on outside click and Esc. */
export function Popover({
  open,
  defaultOpen,
  onOpenChange,
  trigger,
  anchor,
  placement = "bottom-start",
  offset,
  title,
  "aria-label": ariaLabel,
  pad,
  follow,
  container,
  className,
  children,
}: PopoverProps) {
  const virtualRef = useMemo(
    () => (anchor ? { current: measurable(anchor) } : undefined),
    [anchor],
  );
  return (
    <Primitive.Root open={open} defaultOpen={defaultOpen} onOpenChange={onOpenChange}>
      {trigger ? <Primitive.Trigger asChild>{trigger}</Primitive.Trigger> : null}
      {virtualRef ? <Primitive.Anchor virtualRef={virtualRef} /> : null}
      <Primitive.Portal container={container}>
        <Primitive.Content
          updatePositionStrategy={follow ? "always" : "optimized"}
          className={cx("v-popover", pad && "v-popover--pad", className)}
          aria-label={ariaLabel ?? title}
          {...positionProps(placement, offset)}
        >
          {title ? <div className="v-popover__head">{title}</div> : null}
          {title && !pad ? <div className="v-popover__body">{children}</div> : children}
        </Primitive.Content>
      </Primitive.Portal>
    </Primitive.Root>
  );
}
