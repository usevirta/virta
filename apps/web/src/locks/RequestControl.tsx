import { can } from "@virta/schema";
import {
  LOCK_FORCE_RELEASED,
  LOCK_REQUEST,
  LOCK_REQUEST_ACCEPTED,
  LOCK_REQUEST_DECLINED,
  LockAnswerPayload,
  LockForceReleasedPayload,
  LockRequestPayload,
} from "@virta/schema/notifications";
import { useContext, useEffect, useId, useState } from "react";
import { createPortal } from "react-dom";
import { initialsOf } from "../app/layout/initials";
import { NotificationsContext } from "../features/notifications/useNotifications";
import { useT } from "../i18n/hooks";
import { Avatar, Button, Icon, Modal, Textarea, useToast, type IconName } from "../ui";
import { holderColor, nameColor, type LockHolderInfo } from "./holder";
import { isStaleRequest } from "./lock-requests-api";
import { PageLocksContext } from "./usePageLock";
import type { ReactNode } from "react";
import "./locks.css";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  kind?: "page" | "component";
  objectId: string;
  pageName: string;
  /** Who holds the lock now; null when it is free. */
  holder: LockHolderInfo | null;
  /** Enters edit mode on the page, once this user may take the lock. */
  onStart?: () => void;
};

type Step = "form" | "wait" | "denied" | "done" | "free";

function Note({
  icon,
  tone,
  children,
}: {
  icon: IconName;
  tone?: "ok" | "danger";
  children: ReactNode;
}) {
  return (
    <div className={tone ? `lk-box lk-box--${tone} lk-note` : "lk-note lk-sub"}>
      <Icon name={icon} />
      <span>{children}</span>
    </div>
  );
}

/**
 * "Request control" dialog for a page someone else is editing (10 · Multiplayer, mock
 * `lock.request`), mounted while open so every opening starts fresh: ask with an optional message, wait for the holder's answer (delivered as a
 * notification), and for admins a force release with confirmation. Authorization is the
 * server's: the admin section is only hidden from those who would be refused anyway.
 */
export function RequestControl({
  kind = "page",
  open,
  onOpenChange,
  objectId,
  pageName,
  holder,
  onStart,
}: Props) {
  const t = useT("common");
  const context = useContext(PageLocksContext);
  const notifications = useContext(NotificationsContext);
  const messageId = useId();
  const [step, setStep] = useState<Step>(holder ? "form" : "free");
  const [message, setMessage] = useState("");
  const [confirmForce, setConfirmForce] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const requests = context?.requests;
  const admin = context?.role !== undefined && can(context.role, "manageMembers");
  const name = holder?.name ?? "";
  const copy = kind === "component" ? "locks.request.component" : "locks.request";

  // The holder's answer arrives as a notification.
  useEffect(() => {
    if (!open || !notifications) return;
    return notifications.onLive((notification) => {
      if (
        notification.kind !== LOCK_REQUEST_ACCEPTED &&
        notification.kind !== LOCK_REQUEST_DECLINED
      ) {
        return;
      }
      const payload = LockAnswerPayload.safeParse(notification.payload);
      if (!payload.success || payload.data.objectId !== objectId) return;
      setStep(notification.kind === LOCK_REQUEST_ACCEPTED ? "done" : "denied");
    });
  }, [open, notifications, objectId]);

  const run = (action: () => Promise<void>, next: Step) => {
    if (!requests) return;
    setBusy(true);
    setFailed(false);
    action().then(
      () => {
        setBusy(false);
        setStep(next);
      },
      () => {
        setBusy(false);
        setFailed(true);
      },
    );
  };
  const start = () => {
    context?.locks.recheck(objectId);
    onOpenChange(false);
    onStart?.();
  };
  const close = () => {
    onOpenChange(false);
  };

  const who = holder ? (
    <span className="lk-who">
      <Avatar
        name={holder.name}
        initials={initialsOf(holder.name, "")}
        color={holderColor(holder)}
        agent={holder.agent}
        size="sm"
        aria-hidden="true"
        role="presentation"
      />
      {holder.name}
    </span>
  ) : null;

  let body: ReactNode;
  let footer: ReactNode;
  if (step === "free") {
    body = (
      <Note icon="checkCircle" tone="ok">
        {t(`${copy}.free`)}
      </Note>
    );
    footer = (
      <>
        <Button variant="ghost" onClick={close}>
          {t("locks.request.cancel")}
        </Button>
        <Button variant="primary" onClick={start}>
          {t("locks.request.take")}
        </Button>
      </>
    );
  } else if (step === "form") {
    body = (
      <>
        <p className="lk-sub">
          {holder?.agent ? t(`${copy}.editingAgent`, { name }) : t(`${copy}.editingUser`, { name })}
        </p>
        <div className="lk-field">
          <label htmlFor={messageId}>{t("locks.request.message")}</label>
          <Textarea
            id={messageId}
            rows={2}
            maxLength={500}
            value={message}
            placeholder={t("locks.request.messagePlaceholder")}
            onChange={(event) => {
              setMessage(event.target.value);
            }}
          />
        </div>
        <Note icon="clock">{t("locks.request.autoRelease")}</Note>
        {admin ? (
          <>
            <hr className="lk-sep" />
            <div className="lk-box lk-box--line lk-stack lk-stack--tight">
              <div className="lk-note">
                <Icon name="key" />
                <span>
                  <b>{t("locks.request.forceTitle")}</b> {t("locks.request.forceBody", { name })}
                </span>
              </div>
              {confirmForce ? (
                <div className="lk-row">
                  <Button
                    size="sm"
                    variant="danger"
                    disabled={busy}
                    onClick={() => {
                      run(() => requests?.forceRelease(objectId) ?? Promise.resolve(), "free");
                    }}
                  >
                    {t("locks.request.forceConfirm")}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setConfirmForce(false);
                    }}
                  >
                    {t("locks.request.cancel")}
                  </Button>
                </div>
              ) : (
                <div className="lk-row">
                  <Button
                    size="sm"
                    onClick={() => {
                      setConfirmForce(true);
                    }}
                  >
                    {t("locks.request.force")}
                  </Button>
                </div>
              )}
            </div>
          </>
        ) : null}
      </>
    );
    footer = (
      <>
        <Button variant="ghost" onClick={close}>
          {t("locks.request.cancel")}
        </Button>
        <Button
          variant="primary"
          disabled={busy || !requests}
          onClick={() => {
            const text = message.trim();
            run(
              () =>
                requests?.request(objectId, {
                  pageName,
                  ...(text ? { message: text } : {}),
                }) ?? Promise.resolve(),
              "wait",
            );
          }}
        >
          <Icon name="send" />
          {t("locks.request.send")}
        </Button>
      </>
    );
  } else if (step === "wait") {
    body = (
      <ol className="lk-steps">
        <li className="lk-step is-done">
          <span className="lk-step__n">1</span>
          {t("locks.request.stepSent", { name })}
        </li>
        <li className="lk-step is-now">
          <span className="lk-step__n">2</span>
          <span>
            {t("locks.request.stepWaiting")}
            <br />
            {t("locks.request.stepWaitingHint")}
          </span>
        </li>
        <li className="lk-step">
          <span className="lk-step__n">3</span>
          {t(`${copy}.stepDone`)}
        </li>
      </ol>
    );
    footer = (
      <Button
        variant="ghost"
        disabled={busy}
        onClick={() => {
          run(() => requests?.cancel(objectId) ?? Promise.resolve(), "form");
        }}
      >
        {t("locks.request.withdraw")}
      </Button>
    );
  } else if (step === "denied") {
    body = (
      <Note icon="error" tone="danger">
        {t(`${copy}.declined`, { name })}
      </Note>
    );
    footer = (
      <>
        <Button variant="ghost" onClick={close}>
          {t("locks.request.close")}
        </Button>
        <Button
          onClick={() => {
            setStep("form");
          }}
        >
          {t("locks.request.again")}
        </Button>
      </>
    );
  } else {
    body = (
      <Note icon="checkCircle" tone="ok">
        {t("locks.request.done", { page: pageName })}
      </Note>
    );
    footer = (
      <Button variant="primary" onClick={start}>
        {t("locks.request.start")}
      </Button>
    );
  }

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={t("locks.request.title")}
      size="sm"
      footer={footer}
    >
      <div className="lk-stack">
        <div className="lk-row">
          <span className="lk-item__ic">
            <Icon name={kind} />
          </span>
          <div className="lk-grow">
            <b>{pageName}</b>
            <div className="lk-sub">
              {who ? (
                <>
                  {t("locks.request.heldBy")} {who}
                </>
              ) : (
                t("locks.request.notLocked")
              )}
            </div>
          </div>
        </div>
        {body}
        {failed ? (
          <p className="lk-error" role="alert">
            {t("locks.request.failed")}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}

type Prompt = { id: string; request: LockRequestPayload };

/**
 * Holder side, mounted once in the editor: an Accept/Decline prompt for each control request on
 * this project arriving live, and the follow-up of answers and force releases on this user's
 * locks (the page lock is read again at once instead of at its next heartbeat).
 */
export function LockRequestPrompts({
  projectId,
  host,
}: {
  projectId: string;
  host?: HTMLElement | null;
}) {
  const t = useT("common");
  const toast = useToast();
  const context = useContext(PageLocksContext);
  const notifications = useContext(NotificationsContext);
  const [prompts, setPrompts] = useState<readonly Prompt[]>([]);
  const locks = context?.locks;
  const requests = context?.requests;

  useEffect(() => {
    if (!notifications) return;
    return notifications.onLive((notification) => {
      const { kind, payload } = notification;
      if (kind === LOCK_REQUEST) {
        const parsed = LockRequestPayload.safeParse(payload);
        if (!parsed.success || parsed.data.projectId !== projectId) return;
        const request = parsed.data;
        setPrompts((current) => {
          const others = current.filter((p) => p.id !== notification.id);
          return request.resolution === undefined
            ? [...others, { id: notification.id, request }]
            : others;
        });
      } else if (kind === LOCK_REQUEST_ACCEPTED || kind === LOCK_REQUEST_DECLINED) {
        const parsed = LockAnswerPayload.safeParse(payload);
        if (!parsed.success || parsed.data.projectId !== projectId) return;
        const accepted = kind === LOCK_REQUEST_ACCEPTED;
        const vars = {
          name: parsed.data.holderName,
          page: parsed.data.pageName ?? t("locks.thisPage"),
        };
        if (accepted) locks?.recheck(parsed.data.objectId);
        toast({
          message: accepted
            ? t("locks.request.acceptedToast", vars)
            : t("locks.request.declinedToast", vars),
          icon: accepted ? "unlock" : "lock",
        });
      } else if (kind === LOCK_FORCE_RELEASED) {
        const parsed = LockForceReleasedPayload.safeParse(payload);
        if (!parsed.success || parsed.data.projectId !== projectId) return;
        locks?.recheck(parsed.data.objectId);
        toast({
          message: t("locks.forceReleasedToast", { name: parsed.data.byName }),
          icon: "key",
        });
      }
    });
  }, [notifications, projectId, locks, toast, t]);

  if (prompts.length === 0 || !requests) return null;

  const answer = (prompt: Prompt, choice: "accept" | "decline") => {
    const { request } = prompt;
    setPrompts((current) => current.filter((p) => p.id !== prompt.id));
    requests.answer(request.objectId, request.requesterId, choice).then(
      () => {
        // This user no longer holds the lock: read it now, not at the next heartbeat.
        if (choice === "accept") {
          locks?.recheck(request.objectId);
          toast({
            message: t("locks.handedOver", {
              page: request.pageName ?? t("locks.thisPage"),
              name: request.requesterName,
            }),
            icon: "lock",
          });
        }
        void notifications?.markRead(prompt.id);
      },
      (error: unknown) => {
        if (isStaleRequest(error)) {
          toast({ message: t("notifications.requestExpired"), icon: "clock" });
          void notifications?.markRead(prompt.id);
        } else {
          toast({ message: t("notifications.answerFailed"), icon: "warning" });
        }
      },
    );
  };

  const content = (
    <div className="lk-prompts">
      {prompts.map((prompt) => (
        <div
          key={prompt.id}
          className="lk-prompt"
          role="alertdialog"
          aria-label={t("locks.prompt.title")}
        >
          <div className="lk-row">
            <Avatar
              name={prompt.request.requesterName}
              initials={initialsOf(prompt.request.requesterName, "")}
              color={nameColor(prompt.request.requesterName)}
              size="sm"
              aria-hidden="true"
              role="presentation"
            />
            <b>
              {t("locks.prompt.text", {
                name: prompt.request.requesterName,
                page: prompt.request.pageName ?? t("locks.thisPage"),
              })}
            </b>
          </div>
          {prompt.request.message ? (
            <div className="lk-sub">
              {t("locks.prompt.quote", { message: prompt.request.message })}
            </div>
          ) : null}
          <div className="lk-row">
            <Button
              size="sm"
              variant="primary"
              onClick={() => {
                answer(prompt, "accept");
              }}
            >
              {t("locks.prompt.grant")}
            </Button>
            <Button
              size="sm"
              onClick={() => {
                answer(prompt, "decline");
              }}
            >
              {t("locks.prompt.decline")}
            </Button>
          </div>
        </div>
      ))}
    </div>
  );
  return host ? createPortal(content, host) : content;
}
