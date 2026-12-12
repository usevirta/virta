import { useState } from "react";
import { z } from "zod";
import { useApi } from "../../app/api-context";
import { useApiResource } from "../../app/use-api-resource";
import { useErrorMessage } from "../../app/use-error-message";
import { useFormat, useT } from "../../i18n/hooks";
import { Badge, Button, Icon, Popover, useToast } from "../../ui";
import { useUser } from "../auth/auth-context";
import { useCopy } from "./ApiTokens";
import type { Workspace } from "../workspaces/workspace-schemas";

const OAuthGrantSchema = z.object({
  id: z.string(),
  clientId: z.string(),
  clientName: z.string(),
  scopes: z.array(z.string()),
  createdAt: z.string(),
  lastUsedAt: z.string().nullable(),
});
type OAuthGrant = z.infer<typeof OAuthGrantSchema>;
const OAuthGrantListSchema = z.array(OAuthGrantSchema);

const DEV_MCP_URL = "http://localhost:3103";

/** The MCP endpoint clients connect to: `{VITE_MCP_URL}/mcp`, the API's `MCP_URL` counterpart. */
export function resolveMcpEndpoint(env: { VITE_MCP_URL?: string }): string {
  const base = env.VITE_MCP_URL?.trim() || DEV_MCP_URL;
  return `${base.replace(/\/+$/, "")}/mcp`;
}

/**
 * "MCP access" tab of the Agents & API access dialog: the server URL to give MCP clients, and
 * the clients the signed-in user authorized in this workspace, each of which can be disconnected.
 */
export function McpAccess({ workspace }: { workspace: Workspace }) {
  const t = useT("common");
  const api = useApi();
  const toast = useToast();
  const copy = useCopy();
  const errorMessage = useErrorMessage();
  const path = `/workspaces/${workspace.id}/oauth-grants`;
  const { resource, reload, setData } = useApiResource(path, OAuthGrantListSchema);
  const [failure, setFailure] = useState<string | null>(null);
  const endpoint = resolveMcpEndpoint(import.meta.env);

  async function disconnect(grant: OAuthGrant) {
    setFailure(null);
    try {
      await api.send("DELETE", `${path}/${grant.id}`);
      setData((grants) => grants.filter((item) => item.id !== grant.id));
      toast({ message: t("mcpAccess.disconnected", { name: grant.clientName }), icon: "link" });
    } catch (error) {
      setFailure(errorMessage(error));
      reload();
    }
  }

  return (
    <div className="at">
      <div className="at-field">
        <span className="at-label">{t("mcpAccess.serverUrl")}</span>
        <div className="at-copyline">
          <code>{endpoint}</code>
          <Button
            variant="soft"
            size="sm"
            onClick={() => {
              copy(endpoint);
            }}
          >
            <Icon name="copy" />
            {t("apiTokens.copy")}
          </Button>
        </div>
        <p className="at-sub">{t("mcpAccess.serverHint")}</p>
      </div>
      <hr className="at-sep" />
      <section aria-labelledby="mcp-access-clients">
        <h3 className="at-h" id="mcp-access-clients">
          {t("mcpAccess.clients")}
        </h3>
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
            <div className="at-empty">{t("mcpAccess.noClients")}</div>
          ) : (
            <ul className="at-items">
              {resource.data.map((grant) => (
                <ClientItem
                  key={grant.id}
                  grant={grant}
                  onDisconnect={() => {
                    void disconnect(grant);
                  }}
                />
              ))}
            </ul>
          )
        ) : null}
      </section>
    </div>
  );
}

function ClientItem({ grant, onDisconnect }: { grant: OAuthGrant; onDisconnect: () => void }) {
  const t = useT("common");
  const format = useFormat();
  const user = useUser();
  const [open, setOpen] = useState(false);
  return (
    <li className="at-item">
      <span className="at-item__ic" aria-hidden="true">
        <Icon name="spark" />
      </span>
      <div className="at-item__main">
        <span className="at-item__title">
          {grant.clientName}
          <Badge>{t("mcpAccess.oauthBadge")}</Badge>
        </span>
        <span className="at-item__meta">
          {t("mcpAccess.authorized", {
            name: user.name,
            date: format.date(Date.parse(grant.createdAt)),
            scopes: grant.scopes.join(", "),
          })}
        </span>
      </div>
      <Popover
        open={open}
        onOpenChange={setOpen}
        pad
        placement="bottom-end"
        title={t("mcpAccess.disconnectTitle", { name: grant.clientName })}
        trigger={
          <Button
            variant="ghost"
            size="sm"
            className="at-danger"
            aria-label={t("mcpAccess.disconnectNamed", { name: grant.clientName })}
          >
            {t("mcpAccess.disconnect")}
          </Button>
        }
      >
        <p className="at-sub at-confirm__text">{t("mcpAccess.disconnectBody")}</p>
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
              onDisconnect();
            }}
          >
            {t("mcpAccess.disconnect")}
          </Button>
        </div>
      </Popover>
    </li>
  );
}
