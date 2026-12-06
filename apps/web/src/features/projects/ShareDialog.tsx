import { GUEST_PERMISSIONS, can, type GuestPermission } from "@virta/schema";
import { useId, useState, type FormEvent } from "react";
import { useNavigate } from "react-router";
import { z } from "zod";
import { isApiError } from "../../app/api-client";
import { useApi } from "../../app/api-context";
import { initialsOf } from "../../app/layout/initials";
import { useApiResource } from "../../app/use-api-resource";
import { useErrorMessage } from "../../app/use-error-message";
import { useT } from "../../i18n/hooks";
import { Avatar, Button, Field, Icon, Modal, Select, useToast } from "../../ui";
import { workspacePath } from "../workspaces/workspace-paths";
import { MemberListSchema, type Workspace } from "../workspaces/workspace-schemas";
import { GuestListSchema, GuestSchema, type Guest, type Project } from "./project-schemas";
import "../workspaces/workspaces.css";
import "./projects.css";

const EmailSchema = z.email().max(254);

function isGuestPermission(value: string): value is GuestPermission {
  return (GUEST_PERMISSIONS as readonly string[]).includes(value);
}

/**
 * The project's Share dialog: invite guests by email to this project only, and see who has
 * access. Admins and editors manage guests; everyone else sees the list read-only.
 */
export function ShareDialog({
  project,
  workspace,
  onClose,
}: {
  project: Project;
  workspace: Workspace;
  onClose: () => void;
}) {
  const t = useT("common");
  const api = useApi();
  const toast = useToast();
  const navigate = useNavigate();
  const errorMessage = useErrorMessage();
  const guests = useApiResource(`/projects/${project.id}/guests`, GuestListSchema);
  const members = useApiResource(`/workspaces/${workspace.id}/members`, MemberListSchema);
  const [failure, setFailure] = useState<string | null>(null);
  const allowed = can(project.role, "createProject");

  async function changePermission(guest: Guest, permission: GuestPermission) {
    setFailure(null);
    try {
      await api.json("PATCH", `/projects/${project.id}/guests/${guest.userId}`, GuestSchema, {
        permission,
      });
      guests.reload();
      toast({
        message: t("projects.share.permissionChanged", {
          permission: t(`projects.share.permission.${permission}`),
        }),
        icon: "check",
      });
    } catch (error) {
      setFailure(errorMessage(error));
      guests.reload();
    }
  }

  async function remove(guest: Guest) {
    setFailure(null);
    try {
      await api.send("DELETE", `/projects/${project.id}/guests/${guest.userId}`);
      guests.reload();
      toast({
        message: t("projects.share.removed", { name: guest.name || guest.email }),
        icon: "trash",
      });
    } catch (error) {
      setFailure(errorMessage(error));
    }
  }

  return (
    <Modal
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      size="md"
      title={t("projects.share.title", { name: project.name })}
      description={t("projects.share.lead")}
    >
      <div className="share">
        {allowed ? null : (
          <p className="ws-notice" role="note">
            <Icon name="lock" />
            <span>{t("projects.share.readOnly")}</span>
          </p>
        )}
        <section className="share__sec">
          <h3 className="share__title">{t("projects.share.inviteTitle")}</h3>
          <GuestInviteForm
            projectId={project.id}
            disabled={!allowed}
            onInvited={(guest) => {
              guests.reload();
              toast({
                message: t("projects.share.invited", { email: guest.email }),
                icon: "mail",
              });
            }}
          />
        </section>
        <section className="share__sec">
          <h3 className="share__title">{t("projects.share.peopleTitle")}</h3>
          <div role="alert">
            {failure ? (
              <p className="ws-form-error">
                <Icon name="warning" />
                <span>{failure}</span>
              </p>
            ) : null}
          </div>
          <ul className="share__people" aria-label={t("projects.share.peopleTitle")}>
            <li className="share__row">
              <span className="share__ico" aria-hidden="true">
                <Icon name="users" />
              </span>
              <div className="share__who">
                <div className="share__name">{workspace.name}</div>
                <div className="v-micro v-muted">
                  {members.resource.status === "ready"
                    ? t("projects.share.workspaceAccess", {
                        count: members.resource.data.length,
                      })
                    : t("projects.share.workspaceAccessShort")}
                </div>
              </div>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  void navigate(workspacePath(workspace.slug, "members"));
                }}
              >
                {t("projects.share.manageMembers")}
              </Button>
            </li>
            {guests.resource.status === "ready"
              ? guests.resource.data.map((guest) => (
                  <GuestRow
                    key={guest.userId}
                    guest={guest}
                    disabled={!allowed}
                    onPermission={(permission) => {
                      void changePermission(guest, permission);
                    }}
                    onRemove={() => {
                      void remove(guest);
                    }}
                  />
                ))
              : null}
          </ul>
          {guests.resource.status === "loading" ? (
            <p role="status" className="v-micro v-muted share__hint">
              {t("auth.loading")}
            </p>
          ) : null}
          {guests.resource.status === "error" ? (
            <p role="alert" className="ws-form-error">
              <Icon name="warning" />
              <span>{errorMessage(guests.resource.error)}</span>
            </p>
          ) : null}
        </section>
      </div>
    </Modal>
  );
}

function GuestRow({
  guest,
  disabled,
  onPermission,
  onRemove,
}: {
  guest: Guest;
  disabled: boolean;
  onPermission: (permission: GuestPermission) => void;
  onRemove: () => void;
}) {
  const t = useT("common");
  const name = guest.name || guest.email;
  return (
    <li className="share__row">
      <Avatar name={name} initials={initialsOf(guest.name, guest.email)} color="c2" />
      <div className="share__who">
        <div className="share__name v-ellipsis">{name}</div>
        <div className="v-micro v-muted v-ellipsis">{guest.email}</div>
      </div>
      <Select
        className="share__select"
        aria-label={t("projects.share.permissionOf", { name })}
        value={guest.permission}
        disabled={disabled}
        onChange={(event) => {
          const next = event.target.value;
          if (isGuestPermission(next) && next !== guest.permission) onPermission(next);
        }}
      >
        {GUEST_PERMISSIONS.map((permission) => (
          <option key={permission} value={permission}>
            {t(`projects.share.permission.${permission}`)}
          </option>
        ))}
      </Select>
      <Button
        icon
        variant="ghost"
        size="sm"
        disabled={disabled}
        aria-label={t("projects.share.remove", { name })}
        tip={t("projects.share.removeTip")}
        onClick={onRemove}
      >
        <Icon name="close" />
      </Button>
    </li>
  );
}

function GuestInviteForm({
  projectId,
  disabled,
  onInvited,
}: {
  projectId: string;
  disabled: boolean;
  onInvited: (guest: Guest) => void;
}) {
  const t = useT("common");
  const api = useApi();
  const errorMessage = useErrorMessage();
  const emailId = useId();
  const messageId = useId();
  const [email, setEmail] = useState("");
  const [permission, setPermission] = useState<GuestPermission>("comment");
  const [error, setError] = useState<string | null>(null);
  const [retryAfter, setRetryAfter] = useState<number | undefined>(undefined);
  const [sending, setSending] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (sending || disabled) return;
    const value = email.trim();
    setRetryAfter(undefined);
    if (!value) {
      setError(t("projects.share.required"));
      return;
    }
    if (!EmailSchema.safeParse(value).success) {
      setError(t("projects.share.invalid", { email: value }));
      return;
    }
    setSending(true);
    setError(null);
    try {
      const guest = await api.json("POST", `/projects/${projectId}/guests`, GuestSchema, {
        email: value,
        permission,
      });
      setEmail("");
      onInvited(guest);
    } catch (failure) {
      if (isApiError(failure) && failure.code === "conflict") {
        setError(t("projects.share.alreadyHasAccess", { email: value }));
      } else {
        setError(errorMessage(failure));
        if (isApiError(failure)) setRetryAfter(failure.retryAfterSeconds);
      }
    } finally {
      setSending(false);
    }
  }

  return (
    <form className="ws-invite" onSubmit={(event) => void submit(event)} noValidate>
      <div className="ws-invite__row">
        <Field
          className="ws-invite__email"
          pre={<Icon name="mail" />}
          id={emailId}
          type="email"
          autoComplete="off"
          inputMode="email"
          disabled={disabled}
          aria-label={t("projects.share.emailLabel")}
          placeholder={t("projects.share.emailPlaceholder")}
          value={email}
          aria-invalid={error ? true : undefined}
          aria-describedby={messageId}
          onChange={(event) => {
            setEmail(event.target.value);
            if (error) setError(null);
          }}
        />
        <Select
          className="ws-role"
          aria-label={t("projects.share.permissionLabel")}
          value={permission}
          disabled={disabled}
          onChange={(event) => {
            const next = event.target.value;
            if (isGuestPermission(next)) setPermission(next);
          }}
        >
          {GUEST_PERMISSIONS.map((option) => (
            <option key={option} value={option}>
              {t(`projects.share.permission.${option}`)}
            </option>
          ))}
        </Select>
        <Button
          type="submit"
          variant="primary"
          disabled={disabled}
          aria-disabled={sending || undefined}
        >
          {t("projects.share.invite")}
        </Button>
      </div>
      <div id={messageId} role="alert">
        {error ? (
          <p className="ws-form-error">
            <Icon name="warning" />
            <span>
              {error}
              {retryAfter ? ` ${t("auth.login.retryIn", { seconds: retryAfter })}` : ""}
            </span>
          </p>
        ) : null}
      </div>
      {error ? null : (
        <p className="v-micro v-muted share__hint">
          {t(`projects.share.permissionHint.${permission}`)}
        </p>
      )}
    </form>
  );
}
