import { Dialog } from "radix-ui";
import { cx } from "../cx";
import { CloseButton } from "./CloseButton";
import type { ReactElement, ReactNode } from "react";
import "./Drawer.css";

export type DrawerSize = "sm" | "md" | "lg" | "xl";

export type DrawerProps = {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  trigger?: ReactElement;
  /** Serif title, also the accessible name. */
  title: string;
  /** 340, 400, 560 or up to 860px wide. */
  size?: DrawerSize;
  /** Closes on outside click and focus loss as well; by default only Esc and the close button do. */
  dismissOnOutside?: boolean;
  /** Portal target, `document.body` by default. */
  container?: HTMLElement | null;
  className?: string;
  /** The content draws its own heading; the title stays as the accessible name only. */
  chromeless?: boolean;
  children: ReactNode;
};

/**
 * Panel on the right. It does not block the rest of the interface, so the canvas stays usable
 * while it is open; Esc closes it when it is the top-most layer.
 */
export function Drawer({
  open,
  defaultOpen,
  onOpenChange,
  trigger,
  title,
  size = "md",
  dismissOnOutside = false,
  container,
  className,
  chromeless,
  children,
}: DrawerProps) {
  return (
    <Dialog.Root open={open} defaultOpen={defaultOpen} onOpenChange={onOpenChange} modal={false}>
      {trigger ? <Dialog.Trigger asChild>{trigger}</Dialog.Trigger> : null}
      <Dialog.Portal container={container}>
        <Dialog.Content
          className={cx("v-drawer", size !== "md" && `v-drawer--${size}`, className)}
          aria-describedby={undefined}
          onInteractOutside={(event) => {
            if (!dismissOnOutside) event.preventDefault();
          }}
        >
          {chromeless ? (
            <Dialog.Title className="v-visually-hidden">{title}</Dialog.Title>
          ) : (
            <div className="v-drawer__head">
              <Dialog.Title className="v-drawer__title">{title}</Dialog.Title>
              <CloseButton />
            </div>
          )}
          <div className="v-drawer__body">{children}</div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
