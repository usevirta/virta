import { DismissableLayer } from "@radix-ui/react-dismissable-layer";
import type { ComponentProps } from "react";

/**
 * Escape stack. Every overlay of the design system (dialog, drawer, popover, menu, tooltip,
 * radial menu) is a dismissable layer from the same stack: Escape closes the top-most layer
 * first, also while focus is inside an input. Overlays that are not built on Radix primitives
 * join the stack by rendering inside this component.
 */
export function Layer(props: ComponentProps<typeof DismissableLayer>) {
  return <DismissableLayer {...props} />;
}
