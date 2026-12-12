import { can } from "@virta/schema";
import { useContext, useState } from "react";
import { useT } from "../i18n/hooks";
import { Button, Icon } from "../ui";
import { LockIndicator } from "./LockIndicator";
import { RequestControl } from "./RequestControl";
import { PageLocksContext } from "./usePageLock";
import type { LockHolderInfo } from "./holder";
import type { ReactNode } from "react";

type Props = {
  /** Someone else holding the lock; nothing is shown without one. */
  holder: LockHolderInfo | null;
  kind?: "page" | "component";
  objectId: string | null;
  pageName: string;
  /** Enters edit mode on the page once the lock may be taken (after the holder accepts). */
  onStart?: () => void;
  /** Actions after "Request control" (close the frame mode). */
  children?: ReactNode;
};

/**
 * "<name> is editing · view only" over the canvas while another actor holds the page lock, with
 * "Request control" for those who may edit (10 · Multiplayer, mock `updateBanner`). Changes
 * keep streaming in underneath.
 */
export function LockBanner({
  kind = "page",
  holder,
  objectId,
  pageName,
  onStart,
  children,
}: Props) {
  const t = useT("common");
  const context = useContext(PageLocksContext);
  // The holder as the dialog was opened: it stays open after the lock moves (accepted, released).
  const [asked, setAsked] = useState<LockHolderInfo | null>(null);
  const canRequest =
    objectId !== null &&
    context?.requests !== undefined &&
    context.role !== undefined &&
    can(context.role, "editProject");
  return (
    <>
      {kind === "component" ? <div ref={context?.setPromptHost} className="lk-host" /> : null}
      <LockIndicator holder={holder} variant="banner">
        {canRequest ? (
          <Button
            size="sm"
            variant="primary"
            onClick={() => {
              setAsked(holder);
            }}
          >
            <Icon name="lock" />
            {t("locks.request.title")}
          </Button>
        ) : null}
        {children}
      </LockIndicator>
      {asked !== null && objectId !== null ? (
        <RequestControl
          kind={kind}
          open
          onOpenChange={(open) => {
            if (!open) setAsked(null);
          }}
          objectId={objectId}
          pageName={pageName}
          holder={asked}
          {...(onStart ? { onStart } : {})}
        />
      ) : null}
    </>
  );
}
