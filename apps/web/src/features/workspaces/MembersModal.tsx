import {
  MemberDirectory,
  PERMISSION_ACTIONS,
  PROJECT_ROLES,
  WORKSPACE_ROLES,
  can,
  type WorkspaceRole,
} from "@virta/schema";
import { useId, useState, type FormEvent, type RefObject } from "react";
import { useNavigate, useOutletContext, useParams } from "react-router";
import { z } from "zod";
import { isApiError } from "../../app/api-client";
import { useApi } from "../../app/api-context";
import { initialsOf } from "../../app/layout/initials";
import { useApiResource } from "../../app/use-api-resource";
import { useErrorMessage } from "../../app/use-error-message";
import { useFormat, useT } from "../../i18n/hooks";
import { openPanel } from "../../shell/panels/registry";
import {
  Avatar,
  Badge,
  Button,
  Field,
  Icon,
  Modal,
  Popover,
  Select,
  Tab,
  TabList,
  TabPanel,
  Tabs,
  Table,
  EmptyState,
  useToast,
  type AvatarColor,
} from "../../ui";
import { useUser } from "../auth/auth-context";
import { AGENTS_ACCESS_PANEL } from "../settings/ApiTokens";
import { workspacePath } from "./workspace-paths";
import { MemberListSchema, MemberSchema, type Member, type Workspace } from "./workspace-schemas";
import { useWorkspaces } from "./workspaces-context";
import type { HomeOutletContext } from "./WorkspaceHomePage";
import "./workspaces.css";

const membersTab = "members",
  pendingTab = "pending",
  rolesTab = "roles";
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
  const { resource: directory, reload: refresh } = useApiResource(
    `/workspaces/${workspace.id}/members/directory`,
    MemberDirectory,
  );
  const details = directory.status === "ready" ? directory.data : null;
  const fmt = useFormat();
  const { resource, reload: reloadMembers } = useApiResource(
    `/workspaces/${workspace.id}/members`,
    MemberListSchema,
  );
  function reload() {
    reloadMembers();
    refresh();
  }
  const [busy, setBusy] = useState(false);
  async function invitation(userId: string, id: string, action: "resend" | "revoke") {
    if (busy) return;
    const resend = action === "resend";
    setBusy(true);
    setFailure(null);
    const path = `/workspaces/${workspace.id}/members/${userId}/invites/${id}`;
    try {
      if (resend) await api.send("POST", path + "/resend");
      else {
        await api.send("DELETE", path);
        reloadWorkspaces?.();
      }
      toast({
        message: t(resend ? "directory.resent" : "directory.revoked"),
        icon: resend ? "mail" : "check",
      });
    } catch (e) {
      setFailure(describe(e, t("workspaces.members.lastAdminRemove")));
    } finally {
      reload();
      setBusy(false);
    }
  }
  const [failure, setFailure] = useState<string | null>(null);
  const admin = can(workspace.role, "manageMembers");
  const members = resource.status === "ready" ? resource.data : [];
  const activity = new Map(details?.activity.map((row) => [row.userId, row.lastActiveAt]));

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
      size="xl"
      finalFocus={finalFocus}
      title={t("workspaces.members.title")}
      description={
        resource.status === "ready"
          ? t("workspaces.members.summary", { name: workspace.name, count: members.length })
          : workspace.name
      }
    >
      {directory.status === "error" && (
        <p role="alert" className="ws-form-error">
          {errorMessage(directory.error)}
          <Button onClick={refresh}>{t("git.retry")}</Button>
        </p>
      )}
      {failure && (
        <p role="alert" className="ws-form-error">
          {failure}
        </p>
      )}
      <Tabs defaultValue={membersTab}>
        <TabList aria-label={t("workspaces.members.title")}>
          <Tab value={membersTab} count={members.length + (details?.agents.length ?? 0)}>
            {t("workspaces.members.open")}
          </Tab>
          <Tab value={pendingTab} count={details?.pending.length ?? 0}>
            {t("directory.pending")}
          </Tab>
          <Tab value={rolesTab}>{t("directory.roles")}</Tab>
        </TabList>
        <TabPanel value={membersTab} className="ws-tabpanel">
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
            <Table aria-label={t("workspaces.members.tableLabel")} className="ws-members ws-roster">
              <thead>
                <tr>
                  <th scope="col">{t("workspaces.members.column.member")}</th>
                  <th scope="col">{t("workspaces.members.column.role")}</th>
                  <th scope="col">{t("directory.projects")}</th>
                  <th scope="col">{t("directory.active")}</th>
                  <th scope="col">
                    <span className="v-visually-hidden">
                      {t("workspaces.members.column.actions")}
                    </span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {members.map((member, index) => {
                  const name = member.name || member.email;
                  const last = activity.get(member.userId);
                  const isMe = member.userId === me.id;
                  return (
                    <tr key={member.userId}>
                      <td>
                        <div className="ws-person">
                          <Avatar
                            name={name}
                            initials={initialsOf(member.name, member.email)}
                            color={
                              isMe ? "me" : (AVATAR_COLORS[index % AVATAR_COLORS.length] ?? "c1")
                            }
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
                      <td>{details ? <ProjectAccess projects={details.projects} /> : "—"}</td>
                      <td className="v-muted">
                        {last
                          ? fmt.date(new Date(last), { dateStyle: "medium", timeStyle: "short" })
                          : "—"}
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
                {details && (
                  <AgentRows
                    agents={details.agents}
                    members={members}
                    workspaceId={workspace.id}
                    onClose={onClose}
                  />
                )}
              </tbody>
            </Table>
          ) : null}
        </TabPanel>
        <TabPanel value={pendingTab} className="ws-tabpanel">
          {details ? (
            details.pending.length ? (
              <>
                <p className="ws-notice">{t("directory.hint")}</p>
                <Table className="ws-members" aria-label={t("directory.pending")}>
                  <thead>
                    <tr>
                      <th>{t("directory.email")}</th>
                      <th>{t("workspaces.members.column.role")}</th>
                      <th>{t("directory.invited")}</th>
                      <th aria-label={t("workspaces.members.column.actions")} />
                    </tr>
                  </thead>
                  <tbody>
                    {details.pending.map((invite) => (
                      <tr key={invite.id}>
                        <td>
                          <div className="ws-person__name">{invite.email}</div>
                          {invite.inviter && (
                            <div className="v-micro v-muted">
                              {t("directory.by", { who: invite.inviter })}
                            </div>
                          )}
                        </td>
                        <td>
                          <Badge>{t(`workspaces.role.${invite.role}`)}</Badge>
                        </td>
                        <td className="v-muted">{fmt.date(new Date(invite.createdAt))}</td>
                        <td className="ws-end">
                          {admin && invite.userId !== me.id && (
                            <>
                              <Button
                                variant="ghost"
                                size="sm"
                                disabled={busy}
                                onClick={() => void invitation(invite.userId, invite.id, "resend")}
                              >
                                {t("directory.resend")}
                              </Button>
                              <RemoveButton
                                revoke
                                name={invite.email}
                                onConfirm={() =>
                                  void invitation(invite.userId, invite.id, "revoke")
                                }
                              />
                            </>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              </>
            ) : (
              <EmptyState icon="mail" title={t("directory.empty")}>
                {t("directory.emptyHint")}
              </EmptyState>
            )
          ) : directory.status === "loading" ? (
            t("auth.loading")
          ) : null}
        </TabPanel>
        <TabPanel value={rolesTab} className="ws-tabpanel">
          <PermissionMatrix current={workspace.role} />
        </TabPanel>
      </Tabs>
    </Modal>
  );
}

function ProjectAccess({ projects }: { projects: z.infer<typeof MemberDirectory>["projects"] }) {
  const t = useT("common");
  const [expanded, setExpanded] = useState(false);
  const label = t("directory.count", { count: projects.length });
  if (!projects.length) return label;
  return (
    <details className="ws-access" onToggle={(event) => setExpanded(event.currentTarget.open)}>
      <summary>{label}</summary>
      {expanded &&
        projects.map((project) => (
          <div key={project.id} className="v-micro ws-access__item" title={project.name}>
            {project.name}
          </div>
        ))}
    </details>
  );
}
function AgentRows({
  agents,
  members,
  workspaceId,
  onClose,
}: {
  agents: z.infer<typeof MemberDirectory>["agents"];
  members: Member[];
  workspaceId: string;
  onClose: () => void;
}) {
  const t = useT("common"),
    fmt = useFormat();
  return (
    <>
      {agents.length ? (
        <tr className="is-group">
          <td colSpan={5}>{t("directory.agents")}</td>
        </tr>
      ) : null}
      {agents.map((agent, index) => {
        const owner = members.find((member) => member.userId === agent.userId);
        return (
          <tr key={agent.kind + index}>
            <td>
              <div className="ws-person">
                <Avatar agent name={agent.name} />
                <div>
                  <div className="ws-person__name">
                    {agent.name}
                    <Badge tone="agent">{t("git.agent")}</Badge>
                  </div>
                  <div className="v-micro v-muted">
                    {t(`directory.${agent.kind}`, {
                      who: owner?.name || owner?.email || "—",
                    })}
                  </div>
                </div>
              </div>
            </td>
            <td>
              <Badge>{t("directory.owner")}</Badge>
            </td>
            <td className="v-micro v-muted">{agent.scopes.join(", ")}</td>
            <td className="v-muted">
              {agent.lastUsedAt
                ? fmt.date(new Date(agent.lastUsedAt), {
                    dateStyle: "medium",
                    timeStyle: "short",
                  })
                : "—"}
            </td>
            <td className="ws-end">
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  onClose();
                  openPanel(AGENTS_ACCESS_PANEL.id, { workspaceId });
                }}
              >
                {t("directory.access")}
              </Button>
            </td>
          </tr>
        );
      })}
    </>
  );
}
function PermissionMatrix({ current }: { current: WorkspaceRole }) {
  const t = useT("common");
  return (
    <Table className="ws-matrix" aria-label={t("directory.roles")}>
      <thead>
        <tr>
          <th>{t("directory.action")}</th>
          {PROJECT_ROLES.map((role) => (
            <th key={role} className={role === current ? "is-me" : undefined}>
              {isWorkspaceRole(role) ? t(`workspaces.role.${role}`) : t(`directory.${role}`)}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {PERMISSION_ACTIONS.map((action) => (
          <tr key={action}>
            <td>{t(`directory.actions.${action}`)}</td>
            {PROJECT_ROLES.map((role) => (
              <td key={role} className={role === current ? "is-me" : undefined}>
                <span className="v-visually-hidden">
                  {t(can(role, action) ? "directory.yes" : "directory.no")}
                </span>
                {can(role, action) ? <Icon className="ws-yes" name="check" /> : "·"}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </Table>
  );
}

function RemoveButton({
  name,
  onConfirm,
  revoke = false,
}: {
  revoke?: boolean;
  name: string;
  onConfirm: () => void;
}) {
  const t = useT("common");
  const [open, setOpen] = useState(false);
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      pad
      placement="bottom-end"
      title={t(revoke ? "directory.confirm" : "workspaces.members.removeTitle", { name })}
      trigger={
        revoke ? (
          <Button variant="ghost" size="sm" className="ws-danger">
            {t("directory.revoke")}
          </Button>
        ) : (
          <Button
            icon
            variant="ghost"
            size="sm"
            aria-label={t("workspaces.members.remove", { name })}
            tip={t("workspaces.members.removeTip")}
          >
            <Icon name="trash" />
          </Button>
        )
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
          {t(revoke ? "directory.revoke" : "workspaces.members.removeConfirm")}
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
