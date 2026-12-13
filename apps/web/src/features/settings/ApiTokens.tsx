import { MCP_SCOPES, effectiveScopes, can, type McpScope } from "@virta/schema";
import { useId, useRef, useState, type FormEvent } from "react";
import { z } from "zod";
import { useApi } from "../../app/api-context";
import { useApiResource } from "../../app/use-api-resource";
import { useErrorMessage } from "../../app/use-error-message";
import { useFormat, useLocale, useT } from "../../i18n/hooks";
import { definePanel, type PanelProps } from "../../shell/panels/registry";
import {
  Badge,
  Button,
  Checkbox,
  Icon,
  Input,
  Popover,
  Select,
  Tab,
  TabList,
  TabPanel,
  Table,
  Tabs,
  useToast,
} from "../../ui";
import { formatWhen } from "../notifications/NotificationsPanel";
import { useWorkspaces } from "../workspaces/workspaces-context";
import { McpAccess } from "./McpAccess";
import type { Workspace } from "../workspaces/workspace-schemas";
import "./api-tokens.css";

export const ApiTokenSchema = z.object({
  id: z.string(),
  name: z.string(),
  scopes: z.array(z.string()),
  prefix: z.string().nullable(),
  createdAt: z.string(),
  lastUsedAt: z.string().nullable(),
  expiresAt: z.string().nullable(),
});
export type ApiToken = z.infer<typeof ApiTokenSchema>;
const ApiTokenListSchema = z.array(ApiTokenSchema);
const CreatedApiTokenSchema = z.object({ token: ApiTokenSchema, secret: z.string() });

/** Lifetimes offered at creation, in days; "0" means never. Mirrors the API's allowed values. */
const EXPIRY_OPTIONS = ["7", "30", "90", "365", "0"] as const;
type ExpiryOption = (typeof EXPIRY_OPTIONS)[number];
const DEFAULT_EXPIRY: ExpiryOption = "30";
const NAME_MAX = 80;
/** Characters of the token shown in the list: enough to tell tokens apart. */
const PREFIX_SHOWN = 8;

function isExpiryOption(value: string): value is ExpiryOption {
  return (EXPIRY_OPTIONS as readonly string[]).includes(value);
}

type Draft = { name: string; scopes: McpScope[]; expiry: ExpiryOption };
const emptyDraft = (): Draft => ({
  name: "",
  // A token made by hand starts read-only: the user adds what the client needs.
  scopes: ["read"],
  expiry: DEFAULT_EXPIRY,
});

export function useCopy(): (text: string) => void {
  const t = useT("common");
  const toast = useToast();
  return (text) => {
    navigator.clipboard.writeText(text).then(
      () => {
        toast({ message: t("apiTokens.copied"), icon: "check" });
      },
      () => {
        toast({ message: t("apiTokens.copyFailed"), icon: "warning" });
      },
    );
  };
}

/**
 * Personal API tokens of the signed-in user in one workspace: create (name, scopes, expiry),
 * copy the secret while it is shown (once), list and revoke. Viewers can only list and revoke.
 */
export function ApiTokens({ workspace }: { workspace: Workspace }) {
  const t = useT("common");
  const api = useApi();
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const path = `/workspaces/${workspace.id}/api-tokens`;
  const { resource, reload, setData } = useApiResource(path, ApiTokenListSchema);
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<{ name: string; secret: string } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const canCreate = can(workspace.role, "connectGitAndTokens");

  async function revoke(token: ApiToken) {
    setFailure(null);
    try {
      await api.send("DELETE", `${path}/${token.id}`);
      setData((tokens) => tokens.filter((item) => item.id !== token.id));
      toast({ message: t("apiTokens.revoked", { name: token.name }), icon: "trash" });
    } catch (error) {
      setFailure(errorMessage(error));
      reload();
    }
  }

  return (
    <div className="at">
      {created ? (
        <SecretBox
          name={created.name}
          secret={created.secret}
          onDismiss={() => {
            setCreated(null);
          }}
        />
      ) : null}
      {creating ? (
        <CreateForm
          allowed={effectiveScopes(MCP_SCOPES, workspace.role)}
          path={path}
          onCancel={() => {
            setCreating(false);
          }}
          onCreated={(token, secret) => {
            setCreating(false);
            setCreated({ name: token.name, secret });
            setData((tokens) => [token, ...tokens]);
          }}
        />
      ) : null}
      <div className="at-row">
        <p className="at-sub at-grow">{t("apiTokens.intro")}</p>
        {canCreate && !creating ? (
          <Button
            variant="primary"
            size="sm"
            onClick={() => {
              setCreated(null);
              setCreating(true);
            }}
          >
            <Icon name="plus" />
            {t("apiTokens.create")}
          </Button>
        ) : null}
      </div>
      {canCreate ? null : (
        <p className="at-notice" role="note">
          <Icon name="lock" />
          <span>{t("apiTokens.readOnly", { role: t(`workspaces.role.${workspace.role}`) })}</span>
        </p>
      )}
      <div role="alert">
        {failure ? (
          <p className="at-error">
            <Icon name="warning" />
            <span>{failure}</span>
          </p>
        ) : null}
      </div>
      {resource.status === "loading" ? (
        <p role="status" className="at-sub">
          {t("auth.loading")}
        </p>
      ) : null}
      {resource.status === "error" ? (
        <p role="alert" className="at-error">
          <Icon name="warning" />
          <span>{errorMessage(resource.error)}</span>
        </p>
      ) : null}
      {resource.status === "ready" ? (
        resource.data.length === 0 ? (
          <div className="at-empty">{t("apiTokens.empty")}</div>
        ) : (
          <TokensTable
            tokens={resource.data}
            onRevoke={(token) => {
              void revoke(token);
            }}
          />
        )
      ) : null}
    </div>
  );
}

function TokensTable({
  tokens,
  onRevoke,
}: {
  tokens: readonly ApiToken[];
  onRevoke: (token: ApiToken) => void;
}) {
  const t = useT("common");
  const format = useFormat();
  const { locale } = useLocale();
  // Expiry and "last used" are judged against the time the list was opened.
  const [now] = useState(Date.now);
  return (
    <Table aria-label={t("apiTokens.tableLabel")} className="at-table">
      <thead>
        <tr>
          <th scope="col">{t("apiTokens.column.name")}</th>
          <th scope="col">{t("apiTokens.column.scopes")}</th>
          <th scope="col">{t("apiTokens.column.expires")}</th>
          <th scope="col">{t("apiTokens.column.lastUsed")}</th>
          <th scope="col">
            <span className="v-visually-hidden">{t("apiTokens.column.actions")}</span>
          </th>
        </tr>
      </thead>
      <tbody>
        {tokens.map((token) => {
          const expires = token.expiresAt === null ? null : Date.parse(token.expiresAt);
          return (
            <tr key={token.id}>
              <td>
                <b>{token.name}</b>
                {token.prefix === null ? null : (
                  <div className="at-prefix">{`${token.prefix.slice(0, PREFIX_SHOWN)}…`}</div>
                )}
              </td>
              <td>
                <span className="at-badges">
                  {token.scopes.map((scope) => (
                    <Badge key={scope}>{scope}</Badge>
                  ))}
                </span>
              </td>
              <td>
                {expires === null ? (
                  t("apiTokens.never")
                ) : expires <= now ? (
                  <Badge tone="danger">{t("apiTokens.expired")}</Badge>
                ) : (
                  format.date(expires)
                )}
              </td>
              <td>
                {token.lastUsedAt === null
                  ? t("apiTokens.neverUsed")
                  : formatWhen(token.lastUsedAt, locale, now)}
              </td>
              <td className="at-end">
                <RevokeButton
                  name={token.name}
                  onConfirm={() => {
                    onRevoke(token);
                  }}
                />
              </td>
            </tr>
          );
        })}
      </tbody>
    </Table>
  );
}

function RevokeButton({ name, onConfirm }: { name: string; onConfirm: () => void }) {
  const t = useT("common");
  const [open, setOpen] = useState(false);
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      pad
      placement="bottom-end"
      title={t("apiTokens.revokeTitle", { name })}
      trigger={
        <Button
          variant="ghost"
          size="sm"
          className="at-danger"
          aria-label={t("apiTokens.revokeNamed", { name })}
        >
          {t("apiTokens.revoke")}
        </Button>
      }
    >
      <p className="at-sub at-confirm__text">{t("apiTokens.revokeBody")}</p>
      <div className="at-confirm__actions">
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
          {t("apiTokens.revoke")}
        </Button>
      </div>
    </Popover>
  );
}

function SecretBox({
  name,
  secret,
  onDismiss,
}: {
  name: string;
  secret: string;
  onDismiss: () => void;
}) {
  const t = useT("common");
  const copy = useCopy();
  return (
    <section className="at-box at-box--ok at-secret" aria-label={t("apiTokens.secret.label")}>
      <div className="at-note">
        <Icon name="checkCircle" />
        <span>
          <b>{t("apiTokens.secret.title")}</b> {t("apiTokens.secret.body")}
        </span>
      </div>
      <div className="at-copyline">
        <code>{secret}</code>
        <Button
          variant="soft"
          size="sm"
          onClick={() => {
            copy(secret);
          }}
        >
          <Icon name="copy" />
          {t("apiTokens.copy")}
        </Button>
      </div>
      <div className="at-row">
        <span className="at-sub">{t("apiTokens.secret.name", { name })}</span>
        <span className="v-spacer" aria-hidden="true" />
        <Button size="sm" onClick={onDismiss}>
          {t("apiTokens.secret.dismiss")}
        </Button>
      </div>
    </section>
  );
}

function CreateForm({
  allowed,
  path,
  onCancel,
  onCreated,
}: {
  path: string;
  allowed: McpScope[];
  onCancel: () => void;
  onCreated: (token: ApiToken, secret: string) => void;
}) {
  const t = useT("common");
  const api = useApi();
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const nameId = useId();
  const expiryId = useId();
  const scopesId = useId();
  const nameRef = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (sending) return;
    const name = draft.name.trim();
    if (!name) {
      nameRef.current?.focus();
      toast({ message: t("apiTokens.form.nameRequired"), icon: "warning" });
      return;
    }
    if (draft.scopes.length === 0) {
      toast({ message: t("apiTokens.form.scopesRequired"), icon: "warning" });
      return;
    }
    setSending(true);
    setError(null);
    try {
      const created = await api.json("POST", path, CreatedApiTokenSchema, {
        name,
        scopes: draft.scopes.filter((scope) => allowed.includes(scope)),
        expiresInDays: draft.expiry === "0" ? null : Number(draft.expiry),
      });
      onCreated(created.token, created.secret);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setSending(false);
    }
  }

  return (
    <form
      className="at-card"
      aria-labelledby={`${nameId}-title`}
      onSubmit={(event) => void submit(event)}
      noValidate
    >
      <h3 className="at-card__title" id={`${nameId}-title`}>
        {t("apiTokens.form.title")}
      </h3>
      <div className="at-grid2">
        <div className="at-field">
          <label htmlFor={nameId}>{t("apiTokens.form.name")}</label>
          <Input
            ref={nameRef}
            id={nameId}
            autoComplete="off"
            maxLength={NAME_MAX}
            placeholder={t("apiTokens.form.namePlaceholder")}
            value={draft.name}
            // The form opens to create a token: the name is the first thing to type.
            autoFocus
            onChange={(event) => {
              setDraft({ ...draft, name: event.target.value });
            }}
          />
        </div>
        <div className="at-field">
          <label htmlFor={expiryId}>{t("apiTokens.form.expires")}</label>
          <Select
            id={expiryId}
            value={draft.expiry}
            onChange={(event) => {
              const next = event.target.value;
              if (isExpiryOption(next)) setDraft({ ...draft, expiry: next });
            }}
          >
            {EXPIRY_OPTIONS.map((option) => (
              <option key={option} value={option}>
                {t(`apiTokens.expiry.${option}`)}
              </option>
            ))}
          </Select>
        </div>
      </div>
      <fieldset className="at-field at-fieldset" aria-labelledby={scopesId}>
        <span className="at-label" id={scopesId}>
          {t("apiTokens.form.scopes")}
        </span>
        <p className="at-notice" role="note">
          <Icon name="warning" />
          <span>{t("apiTokens.scopeWarning")}</span>
        </p>
        <div className="at-scopes">
          {allowed.map((scope) => (
            <Checkbox
              key={scope}
              value={scope}
              // `read` is implied by every token: an agent always opens the project first.
              checked={scope === "read" || draft.scopes.includes(scope)}
              disabled={scope === "read"}
              onChange={(event) => {
                const checked = event.target.checked;
                setDraft({
                  ...draft,
                  scopes: MCP_SCOPES.filter((item) =>
                    item === scope ? checked : draft.scopes.includes(item),
                  ),
                });
              }}
            >
              {t(`apiTokens.scope.${scope}`)}
            </Checkbox>
          ))}
        </div>
      </fieldset>
      <div role="alert">
        {error ? (
          <p className="at-error">
            <Icon name="warning" />
            <span>{error}</span>
          </p>
        ) : null}
      </div>
      <div className="at-row">
        <span className="v-spacer" aria-hidden="true" />
        <Button variant="ghost" onClick={onCancel}>
          {t("actions.cancel")}
        </Button>
        <Button type="submit" variant="primary" aria-disabled={sending || undefined}>
          {t("apiTokens.create")}
        </Button>
      </div>
    </form>
  );
}

const TOKENS_TAB = "tokens";
const MCP_TAB = "mcp";

/** The "Agents & API access" dialog; the workspace comes from `openPanel` params. */
function AgentsAccessPanel({ params }: PanelProps<{ workspaceId: string }>) {
  const { workspaces } = useWorkspaces();
  const workspace = workspaces.find((candidate) => candidate.id === params?.workspaceId);
  const t = useT("common");
  if (!workspace) return null;
  return (
    <Tabs defaultValue={TOKENS_TAB}>
      <TabList className="at-tabs" aria-label={t("apiTokens.title")}>
        <Tab value={TOKENS_TAB}>{t("mcpAccess.tabTokens")}</Tab>
        <Tab value={MCP_TAB}>{t("mcpAccess.tabMcp")}</Tab>
      </TabList>
      <TabPanel value={TOKENS_TAB} className="tok-tabpanel">
        <ApiTokens workspace={workspace} />
      </TabPanel>
      <TabPanel value={MCP_TAB} className="tok-tabpanel">
        <McpAccess workspace={workspace} />
      </TabPanel>
    </Tabs>
  );
}

export const AGENTS_ACCESS_PANEL = definePanel({
  id: "agents.access",
  titleKey: "apiTokens.title",
  icon: "key",
  placement: "modal",
  size: "lg",
  component: AgentsAccessPanel,
});
