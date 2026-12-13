import { IMPORT_ORIGIN_ALLOWLIST_MAX, can, type ImportOriginRule } from "@virta/schema";
import { useId, useState, type FormEvent } from "react";
import { useNavigate, useOutletContext, useParams } from "react-router";
import { useApi } from "../../app/api-context";
import { useApiResource } from "../../app/use-api-resource";
import { useErrorMessage } from "../../app/use-error-message";
import { useT } from "../../i18n/hooks";
import { Button, Field, Icon, Modal, Table, Toggle, useToast } from "../../ui";
import {
  ImportOriginsResponse,
  importOriginsPath,
  writeImportOrigins,
} from "../imports/import-allowlist";
import { parseOrigins } from "../imports/import-input";
import { workspacePath } from "./workspace-paths";
import { WORKSPACE_NAME_MAX, type Workspace } from "./workspace-schemas";
import { WorkspaceActivity } from "./WorkspaceActivity";
import { useWorkspaces } from "./workspaces-context";
import type { HomeOutletContext } from "./WorkspaceHomePage";
import "./workspaces.css";

/** Route element of `/w/:slug/settings`: the workspace settings over the workspace home. */
export function WorkspaceSettingsModal() {
  const t = useT("common");
  const { slug } = useParams();
  const { workspaces } = useWorkspaces();
  const navigate = useNavigate();
  const { settingsButton } = useOutletContext<HomeOutletContext>();
  const workspace = workspaces.find((candidate) => candidate.slug === slug);
  if (!workspace) return null;
  return (
    <Modal
      open
      onOpenChange={(open) => {
        if (!open) void navigate(workspacePath(workspace.slug));
      }}
      size="lg"
      finalFocus={settingsButton}
      title={t("workspaces.settings.title")}
      description={workspace.name}
    >
      <WorkspaceName key={workspace.id} workspace={workspace} />
      <ImportOrigins workspace={workspace} />
      {can(workspace.role, "manageMembers") && (
        <WorkspaceActivity key={workspace.id} workspaceId={workspace.id} />
      )}
    </Modal>
  );
}

function WorkspaceName({ workspace }: { workspace: Workspace }) {
  const t = useT("common");
  const { rename } = useWorkspaces();
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const titleId = useId();
  const errorId = useId();
  const [name, setName] = useState(workspace.name);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const trimmed = name.trim();
  const disabled = saving || !trimmed || trimmed === workspace.name;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (disabled) return;
    setSaving(true);
    setError(null);
    try {
      const updated = await rename(workspace, trimmed);
      setName(updated.name);
      toast({ message: t("workspaces.settings.name.saved"), icon: "check" });
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="ws-settings-section" aria-labelledby={titleId}>
      <div className="v-title" id={titleId}>
        {t("workspaces.settings.name.title")}
      </div>
      {can(workspace.role, "manageMembers") ? (
        <form className="ws-invite__row" onSubmit={(event) => void submit(event)}>
          <Field
            className="ws-invite__email"
            aria-labelledby={titleId}
            value={name}
            maxLength={WORKSPACE_NAME_MAX}
            disabled={saving}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errorId : undefined}
            onChange={(event) => {
              setName(event.target.value);
              setError(null);
            }}
          />
          <Button type="submit" variant="primary" disabled={disabled}>
            {t("actions.save")}
          </Button>
        </form>
      ) : (
        <span>{workspace.name}</span>
      )}
      {error ? (
        <p className="ws-form-error" role="alert" id={errorId}>
          <Icon name="warning" />
          <span>{error}</span>
        </p>
      ) : null}
    </section>
  );
}

const sameRules = (a: readonly ImportOriginRule[], b: readonly ImportOriginRule[]) =>
  JSON.stringify(a) === JSON.stringify(b);

/**
 * The import origin allowlist (14 · Security, M5-15): the only domains the external imports of
 * the workspace's projects may load styles, fonts, images and media from, and send requests to
 * when allowed. Admins edit it; everyone else reads it.
 */
function ImportOrigins({ workspace }: { workspace: Workspace }) {
  const t = useT("common");
  const api = useApi();
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const admin = can(workspace.role, "manageMembers");
  const { resource, setData } = useApiResource(
    importOriginsPath(workspace.id),
    ImportOriginsResponse,
  );
  const saved = resource.status === "ready" ? resource.data.origins : null;
  const [draft, setDraft] = useState<readonly ImportOriginRule[] | null>(null);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const inputId = useId();
  const errorId = useId();
  const rules = draft ?? saved ?? [];
  const dirty = saved !== null && draft !== null && !sameRules(draft, saved);

  function add(event: FormEvent) {
    event.preventDefault();
    const { origins, invalid } = parseOrigins(text);
    if (invalid.length > 0 || origins.length === 0) {
      setError(t("workspaces.settings.origins.invalid", { origins: invalid.join(", ") || text }));
      return;
    }
    const known = new Set(rules.map((rule) => rule.origin));
    const next = [
      ...rules,
      ...origins
        .filter((origin) => !known.has(origin))
        .map((origin) => ({ origin, allowConnect: false })),
    ];
    if (next.length > IMPORT_ORIGIN_ALLOWLIST_MAX) {
      setError(t("workspaces.settings.origins.tooMany", { count: IMPORT_ORIGIN_ALLOWLIST_MAX }));
      return;
    }
    setDraft(next);
    setText("");
    setError(null);
  }

  async function save() {
    if (!draft) return;
    setSaving(true);
    setError(null);
    try {
      const origins = await writeImportOrigins(api, workspace.id, draft);
      setData(() => ({ origins }));
      setDraft(null);
      toast({ message: t("workspaces.settings.origins.saved"), icon: "check" });
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="ws-settings-section" aria-labelledby={`${inputId}-title`}>
      <div className="ws-origins__head">
        <div>
          <div className="v-title" id={`${inputId}-title`}>
            {t("workspaces.settings.origins.title")}
          </div>
          <p className="v-micro v-muted">{t("workspaces.settings.origins.body")}</p>
        </div>
      </div>
      {admin ? (
        <form className="ws-invite__row" onSubmit={add} noValidate>
          <Field
            className="ws-invite__email"
            pre={<Icon name="globe" />}
            id={inputId}
            autoComplete="off"
            spellCheck={false}
            aria-label={t("workspaces.settings.origins.label")}
            placeholder={t("workspaces.settings.origins.placeholder")}
            value={text}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errorId : undefined}
            onChange={(event) => {
              setText(event.target.value);
              if (error) setError(null);
            }}
          />
          <Button type="submit" disabled={text.trim() === ""}>
            <Icon name="plus" />
            {t("workspaces.settings.origins.add")}
          </Button>
        </form>
      ) : (
        <p className="ws-notice" role="note">
          <Icon name="lock" />
          <span>{t("workspaces.settings.origins.readOnly")}</span>
        </p>
      )}
      <div role="alert" id={errorId}>
        {error ? (
          <p className="ws-form-error">
            <Icon name="warning" />
            <span>{error}</span>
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
      {resource.status === "ready" && rules.length === 0 ? (
        <p className="v-micro v-muted">{t("workspaces.settings.origins.empty")}</p>
      ) : null}
      {rules.length > 0 ? (
        <Table aria-label={t("workspaces.settings.origins.title")} className="ws-origins__table">
          <thead>
            <tr>
              <th scope="col">{t("workspaces.settings.origins.column.origin")}</th>
              <th scope="col">{t("workspaces.settings.origins.column.connect")}</th>
              <th scope="col">
                <span className="v-visually-hidden">
                  {t("workspaces.settings.origins.column.actions")}
                </span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rules.map((rule) => (
              <tr key={rule.origin}>
                <td>
                  <code className="v-mono">{rule.origin}</code>
                </td>
                <td>
                  <Toggle
                    label={t("workspaces.settings.origins.connectOf", { origin: rule.origin })}
                    checked={rule.allowConnect}
                    disabled={!admin}
                    onChange={(event) => {
                      const allowConnect = event.target.checked;
                      setDraft(
                        rules.map((each) =>
                          each.origin === rule.origin ? { ...each, allowConnect } : each,
                        ),
                      );
                    }}
                  />
                </td>
                <td className="ws-end">
                  {admin ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      icon
                      aria-label={t("workspaces.settings.origins.remove", { origin: rule.origin })}
                      tip={t("workspaces.settings.origins.remove", { origin: rule.origin })}
                      onClick={() => {
                        setDraft(rules.filter((each) => each.origin !== rule.origin));
                      }}
                    >
                      <Icon name="trash" />
                    </Button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      ) : null}
      {admin ? (
        <div className="ws-origins__foot">
          <Button
            disabled={!dirty || saving}
            onClick={() => {
              setDraft(null);
              setError(null);
            }}
          >
            {t("actions.cancel")}
          </Button>
          <Button variant="primary" disabled={!dirty || saving} onClick={() => void save()}>
            {t("workspaces.settings.origins.save")}
          </Button>
        </div>
      ) : null}
    </section>
  );
}
