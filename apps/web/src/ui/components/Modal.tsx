import { Dialog } from "radix-ui";
import { cx } from "../cx";
import { CloseButton } from "./CloseButton";
import type { ReactElement, ReactNode, RefObject } from "react";
import "./Modal.css";

export type ModalSize = "sm" | "md" | "lg" | "xl";

export type ModalProps = {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Optional element that opens the modal. */
  trigger?: ReactElement;
  /** Serif title, also the accessible name. */
  title: string;
  /** One line under the title. Also the accessible description. */
  description?: string;
  /** 420, 560, 820 or 1120px wide. */
  size?: ModalSize;
  /** Action row; usually buttons. */
  footer?: ReactNode;
  className?: string;
  /** The content draws its own heading; the title stays as the accessible name only. */
  chromeless?: boolean;
  /** Element that takes focus when the modal opens, instead of the first focusable one (the close button). */
  initialFocus?: RefObject<HTMLElement | null>;
  /** Element that takes focus when the modal closes, for modals without a trigger (route-driven ones). */
  finalFocus?: RefObject<HTMLElement | null>;
  children: ReactNode;
};

/**
 * Centered dialog with a scrim. Focus is trapped inside while it is open and returns to the
 * element that opened it. Esc closes it unless a layer above it (menu, popover) is open.
 */
export function Modal({
  open,
  defaultOpen,
  onOpenChange,
  trigger,
  title,
  description,
  size = "md",
  footer,
  className,
  initialFocus,
  finalFocus,
  chromeless,
  children,
}: ModalProps) {
  return (
    <Dialog.Root open={open} defaultOpen={defaultOpen} onOpenChange={onOpenChange}>
      {trigger ? <Dialog.Trigger asChild>{trigger}</Dialog.Trigger> : null}
      <Dialog.Portal>
        <Dialog.Overlay className="v-scrim">
          <Dialog.Content
            className={cx("v-modal", size !== "md" && `v-modal--${size}`, className)}
            {...(description ? {} : { "aria-describedby": undefined })}
            onOpenAutoFocus={(event) => {
              if (initialFocus?.current) {
                event.preventDefault();
                initialFocus.current.focus();
              }
            }}
            onCloseAutoFocus={(event) => {
              if (finalFocus?.current) {
                event.preventDefault();
                finalFocus.current.focus();
              }
            }}
          >
            {chromeless ? (
              <Dialog.Title className="v-visually-hidden">{title}</Dialog.Title>
            ) : (
              <div className="v-modal__head">
                <div>
                  <Dialog.Title className="v-modal__title">{title}</Dialog.Title>
                  {description ? (
                    <Dialog.Description className="v-modal__sub">{description}</Dialog.Description>
                  ) : null}
                </div>
                <CloseButton />
              </div>
            )}
            <div className="v-modal__body">{children}</div>
            {footer ? <div className="v-modal__foot">{footer}</div> : null}
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
