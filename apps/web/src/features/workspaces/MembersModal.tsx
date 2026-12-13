import { WORKSPACE_ROLES, can, type WorkspaceRole } from "@virta/schema";
import { useId, useState, type FormEvent, type RefObject } from "react";
import { useNavigate, useOutletContext, useParams } from "react-router";
import { z } from "zod";
import { isApiError } from "../../app/api-client";
import { useApi } from "../../app/api-context";
import { initialsOf } from "../../app/layout/initials";
import { useApiResource } from "../../app/use-api-resource";
import { useErrorMessage } from "../../app/use-error-message";
import { useT } from "../../i18n/hooks";
import {
  Avatar,
  Badge,
  Button,
  Field,
  Icon,
  Modal,
  Popover,
  Select,
  Table,
  useToast,
  type AvatarColor,
} from "../../ui";
import { useUser } from "../auth/auth-context";
import { workspacePath } from "./workspace-paths";
import { MemberListSchema, MemberSchema, type Member, type Workspace } from "./workspace-schemas";
import { useWorkspaces } from "./workspaces-context";
import type { HomeOutletContext } from "./WorkspaceHomePage";
import "./workspaces.css";

const EmailSchema = z.email().max(254);
const AVATAR_COLORS: readonly AvatarColor[] = ["c1", "c2", "c3"];

function isWorkspaceRole(value: string): value is WorkspaceRole {
  return (WORKSPACE_ROLES as readonly string[]).includes(value);
}

/** Route element of `/w/:slug/members`: the dialog over the workspace home. */
export function MembersModal() {
  const { slug } = useParams();
  const { workspaces } = useWorkspaces();
  const navigate = useNavigate();
  const { membersButton } = useOutletContext<HomeOutletContext>();
  const workspace = workspaces.find((candidate) => candidate.slug === slug);
  if (!workspace) return null;
  return (
    <MembersDialog
      workspace={workspace}
      finalFocus={membersButton}
      onClose={() => {
        void navigate(workspacePath(workspace.slug));
      }}
    />
  );
}

function MembersDialog({
  workspace,
  finalFocus,
  onClose,
}: {
  workspace: Workspace;
  finalFocus: RefObject<HTMLElement | null>;
  onClose: () => void;
}) {
  const t = useT("common");
  const api = useApi();
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const me = useUser();
  const { reload: reloadWorkspaces } = useWorkspaces();
  const { resource, reload } = useApiResource(
    `/workspaces/${workspace.id}/members`,
    MemberListSchema,
  );
  const [failure, setFailure] = useState<string | null>(null);
  const admin = can(workspace.role, "manageMembers");
  const members = resource.status === "ready" ? resource.data : [];

  /** Last-admin and already-a-member are both `conflict`; the context decides which message fits. */
  function describe(error: unknown, lastAdminMessage: string): string {
    return isApiError(error) && error.code === "conflict" ? lastAdminMessage : errorMessage(error);
  }

  async function changeRole(member: Member, role: WorkspaceRole) {
    setFailure(null);
    try {
      await api.json(
        "PATCH",
        `/workspaces/${workspace.id}/members/${member.userId}`,
        MemberSchema,
        {
          role,
        },
      );
      reload();
      toast({
        message: t("workspaces.members.roleChanged", {
          name: member.name || member.email,
          role: t(`workspaces.role.${role}`),
        }),
        icon: "check",
      });
    } catch (error) {
      setFailure(describe(error, t("workspaces.members.lastAdmin")));
      reload();
    }
  }

  async function remove(member: Member) {
    setFailure(null);
    try {
      await api.send("DELETE", `/workspaces/${workspace.id}/members/${member.userId}`);
      reload();
      reloadWorkspaces?.();
      toast({
        message: t("workspaces.members.removed", { name: member.name || member.email }),
        icon: "trash",
      });
    } catch (error) {
      setFailure(describe(error, t("workspaces.members.lastAdminRemove")));
    }
  }

  return (
    <Modal
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      size="lg"
      finalFocus={finalFocus}
      title={t("workspaces.members.title")}
      description={
        resource.status === "ready"
          ? t("workspaces.members.summary", { name: workspace.name, count: members.length })
          : workspace.name
      }
    >
      {admin ? (
        <InviteForm
          workspaceId={workspace.id}
          onInvited={(member) => {
            reloadWorkspaces?.();
            reload();
            toast({
              message: t("workspaces.members.invited", { email: member.email }),
              icon: "mail",
            });
          }}
        />
      ) : (
        <p className="ws-notice" role="note">
          <Icon name="lock" />
          <span>
            {t("workspaces.members.readOnly", { role: t(`workspaces.role.${workspace.role}`) })}
          </span>
        </p>
      )}
      <div role="alert">
        {failure ? (
          <p className="ws-form-error">
            <Icon name="warning" />
            <span>{failure}</span>
          </p>
        ) : null}
      </div>

      {resource.status === "loading" ? (
        <p role="status" className="v-muted">
          {t("auth.loading")}
        </p>
      ) : null}
      {resource.status === "error" ? (
        <p role="alert" className="ws-form-error">
          <Icon name="warning" />
          <span>{errorMessage(resource.error)}</span>
        </p>
      ) : null}
      {resource.status === "ready" ? (
        <Table aria-label={t("workspaces.members.tableLabel")} className="ws-members">
          <thead>
            <tr>
              <th scope="col">{t("workspaces.members.column.member")}</th>
              <th scope="col">{t("workspaces.members.column.role")}</th>
              <th scope="col">
                <span className="v-visually-hidden">{t("workspaces.members.column.actions")}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {members.map((member, index) => {
              const name = member.name || member.email;
              const isMe = member.userId === me.id;
              return (
                <tr key={member.userId}>
                  <td>
                    <div className="ws-person">
                      <Avatar
                        name={name}
                        initials={initialsOf(member.name, member.email)}
                        color={isMe ? "me" : (AVATAR_COLORS[index % AVATAR_COLORS.length] ?? "c1")}
                      />
                      <div>
                        <div className="ws-person__name">
                          {name}
                          {isMe ? <Badge>{t("workspaces.members.you")}</Badge> : null}
                        </div>
                        <div className="v-micro v-muted">{member.email}</div>
                      </div>
                    </div>
                  </td>
                  <td>
                    {admin ? (
                      <Select
                        className="ws-role"
                        aria-label={t("workspaces.members.roleOf", { name })}
                        value={member.role}
                        onChange={(event) => {
                          const next = event.target.value;
                          if (isWorkspaceRole(next) && next !== member.role) {
                            void changeRole(member, next);
                          }
                        }}
                      >
                        {WORKSPACE_ROLES.map((role) => (
                          <option key={role} value={role}>
                            {t(`workspaces.role.${role}`)}
                          </option>
                        ))}
                      </Select>
                    ) : (
                      <Badge>{t(`workspaces.role.${member.role}`)}</Badge>
                    )}
                  </td>
                  <td className="ws-end">
                    {admin && !isMe ? (
                      <RemoveButton
                        name={name}
                        onConfirm={() => {
                          void remove(member);
                        }}
                      />
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </Table>
      ) : null}
    </Modal>
  );
}

function RemoveButton({ name, onConfirm }: { name: string; onConfirm: () => void }) {
  const t = useT("common");
  const [open, setOpen] = useState(false);
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      pad
      placement="bottom-end"
      title={t("workspaces.members.removeTitle", { name })}
      trigger={
        <Button
          icon
          variant="ghost"
          size="sm"
          aria-label={t("workspaces.members.remove", { name })}
          tip={t("workspaces.members.removeTip")}
        >
          <Icon name="trash" />
        </Button>
      }
    >
      <p className="v-muted ws-confirm__text">{t("workspaces.members.removeBody")}</p>
      <div className="ws-confirm__actions">
        <Button
          size="sm"
          onClick={() => {
            setOpen(false);
          }}
        >
          {t("actions.cancel")}
        </Button>
        <Button
          size="sm"
          variant="danger"
          onClick={() => {
            setOpen(false);
            onConfirm();
          }}
        >
          {t("workspaces.members.removeConfirm")}
        </Button>
      </div>
    </Popover>
  );
}

function InviteForm({
  workspaceId,
  onInvited,
}: {
  workspaceId: string;
  onInvited: (member: Member) => void;
}) {
  const t = useT("common");
  const api = useApi();
  const errorMessage = useErrorMessage();
  const emailId = useId();
  const errorId = useId();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<WorkspaceRole>("editor");
  const [error, setError] = useState<string | null>(null);
  const [retryAfter, setRetryAfter] = useState<number | undefined>(undefined);
  const [sending, setSending] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (sending) return;
    const value = email.trim();
    setRetryAfter(undefined);
    if (!value) {
      setError(t("workspaces.members.invite.required"));
      return;
    }
    if (!EmailSchema.safeParse(value).success) {
      setError(t("workspaces.members.invite.invalid"));
      return;
    }
    setSending(true);
    setError(null);
    try {
      const member = await api.json("POST", `/workspaces/${workspaceId}/members`, MemberSchema, {
        email: value,
        role,
      });
      setEmail("");
      onInvited(member);
    } catch (failure) {
      if (isApiError(failure) && failure.code === "conflict") {
        setError(t("workspaces.members.invite.alreadyMember", { email: value }));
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
          aria-label={t("workspaces.members.invite.label")}
          placeholder={t("workspaces.members.invite.placeholder")}
          value={email}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          onChange={(event) => {
            setEmail(event.target.value);
            if (error) setError(null);
          }}
        />
        <Select
          className="ws-role"
          aria-label={t("workspaces.members.invite.role")}
          value={role}
          onChange={(event) => {
            const next = event.target.value;
            if (isWorkspaceRole(next)) setRole(next);
          }}
        >
          {WORKSPACE_ROLES.map((option) => (
            <option key={option} value={option}>
              {t(`workspaces.role.${option}`)}
            </option>
          ))}
        </Select>
        <Button type="submit" variant="primary" aria-disabled={sending || undefined}>
          <Icon name="send" />
          {t("workspaces.members.invite.submit")}
        </Button>
      </div>
      <div id={errorId} role="alert">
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
    </form>
  );
}
