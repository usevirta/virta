import { Dialog } from "radix-ui";
import { Icon } from "../icons";
import { Button } from "./Button";
import type { ReactElement, ReactNode } from "react";
import "./PageView.css";

export type PageViewProps = {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  trigger?: ReactElement;
  /** Serif title in the bar, also the accessible name. */
  title: string;
  /** Text of the button that leaves the page, for example "Back to board". */
  backLabel: string;
  children: ReactNode;
};

/** Full-screen view with a bar and a way back to the board. */
export function PageView({
  open,
  defaultOpen,
  onOpenChange,
  trigger,
  title,
  backLabel,
  children,
}: PageViewProps) {
  return (
    <Dialog.Root open={open} defaultOpen={defaultOpen} onOpenChange={onOpenChange}>
      {trigger ? <Dialog.Trigger asChild>{trigger}</Dialog.Trigger> : null}
      <Dialog.Portal>
        <Dialog.Content className="v-pageview" aria-describedby={undefined}>
          <div className="v-pageview__bar">
            <Dialog.Close asChild>
              <Button variant="ghost" size="sm">
                <Icon name="arrowLeft" />
                {backLabel}
              </Button>
            </Dialog.Close>
            <Dialog.Title className="v-pageview__title">{title}</Dialog.Title>
          </div>
          <div className="v-pageview__body">{children}</div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
