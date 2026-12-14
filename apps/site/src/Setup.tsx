import { MCP_SCOPES, requiresOptIn } from "../../../packages/schema/src/mcp-scopes";
import { registerAll } from "../../mcp/src/tools/register-all";
import { ToolRegistry } from "../../mcp/src/tools/registry";
import { apiTokens } from "../../web/src/i18n/locales/en/common.json";
import { LOCAL_APP, LOCAL_MCP, MAILPIT, MCP_ENDPOINT, REPO_URL } from "./config";

export function Snippet({ children }: { children: string }) {
  return (
    <div className="snippet">
      <pre tabIndex={0}>
        <code>{children}</code>
      </pre>
      <button className="copy" type="button" aria-live="polite">
        Copy
      </button>
    </div>
  );
}

const storageCommands = `docker compose up -d
pnpm dev:bootstrap
pnpm db:migrate`;
const appCommand = "docker compose --profile app up --build -d";
export const composeStart = `${storageCommands}\n${appCommand}`;

export function SelfHost() {
  return (
    <>
      <p>
        This setup runs Virta locally using the repository’s Docker Compose configuration. You’ll
        need Docker with Compose, Node.js 24, pnpm 12.6.0 and OpenSSL. Run the commands from the{" "}
        <a href={REPO_URL}>repository</a> root.
      </p>
      <h2 id="environment">Prepare the environment</h2>
      <p>
        On a fresh checkout, copy the example file. Keep any existing <code>.env</code> and compare
        it with <code>.env.example</code> before making changes.
      </p>
      <Snippet>{`cp .env.example .env
pnpm install --frozen-lockfile`}</Snippet>
      <p>
        Run the command below and paste its output into <code>RENDER_SIGNING_SECRET</code> in{" "}
        <code>.env</code>. The API, worker and render origin share this key. The app profile runs in
        production mode and requires a real secret.
      </p>
      <Snippet>openssl rand -hex 32</Snippet>
      <p>
        For project tools over MCP, run the next command and set <code>COLLAB_AGENT_TOKEN</code> to
        the result. Compose passes it to both the collaboration and MCP services. An empty value
        disables agent sessions. If you also enable service connections, run the command again for a
        separate <code>COLLAB_SERVICE_TOKEN</code>. Each must be at least 32 characters.
      </p>
      <Snippet>openssl rand -base64 32</Snippet>
      <h2 id="storage">Start storage and mail</h2>
      <Snippet>{storageCommands}</Snippet>
      <p>
        The default services are PostgreSQL, Redis, Garage and Mailpit. The bootstrap script
        configures the Garage layout, imports the S3 key, creates the bucket and sets permissions
        and browser upload rules. The migration command uses <code>DATABASE_URL</code> from your
        local environment.
      </p>
      <h2 id="app">Start the app profile</h2>
      <Snippet>{appCommand}</Snippet>
      <p>
        Open <a href={LOCAL_APP}>{LOCAL_APP}</a> and request a sign-in link. Open{" "}
        <a href={MAILPIT}>Mailpit at {MAILPIT}</a> to read the email. Caddy keeps the editor, API at{" "}
        <code>/api</code> and collaboration socket at <code>/collab</code> on the same origin for
        session cookies.
      </p>
      <p>
        If the app fails to start, check service status and the startup messages for the signing key
        or a missing migration.
      </p>
      <Snippet>{`docker compose --profile app ps
docker compose --profile app logs api render-origin`}</Snippet>
      <h2 id="oidc">Add OpenID Connect sign-in</h2>
      <p>
        In Authentik, create a confidential OAuth2/OpenID provider and link it to an application
        with the slug <code>virta</code>. Choose a signing key, enable authorization code with PKCE
        (S256) and include the email scope. Register this exact redirect URI for local Compose.
      </p>
      <Snippet>{`${LOCAL_APP}/api/auth/oauth/oidc/callback`}</Snippet>
      <p>
        The redirect URI is <code>{"{API_URL}/auth/oauth/oidc/callback"}</code>. Keep the public API
        path prefix. For example, a public installation might use{" "}
        <code>https://virta.example.com/api/auth/oauth/oidc/callback</code>. Set the public{" "}
        <code>API_URL</code> and <code>WEB_URL</code> in the deployment. Copy the exact issuer from
        discovery, including any trailing slash, and the client credentials into <code>.env</code>.
      </p>
      <Snippet>{`OIDC_ISSUER=https://auth.example.com/application/o/virta/
OIDC_CLIENT_ID=your-client-id
OIDC_CLIENT_SECRET=your-client-secret
OIDC_DISPLAY_NAME=Authentik
OIDC_SCOPES="openid email profile"
OIDC_ALLOWED_DOMAINS=example.com
AUTH_MAGIC_LINK=true`}</Snippet>
      <p>
        Only trust providers that verify email ownership. Virta requires a valid email and rejects a
        present <code>email_verified</code> claim unless it is true. Leave{" "}
        <code>OIDC_ALLOWED_DOMAINS</code> empty to accept all domains or list exact domains
        separated by commas. This setting applies only to OIDC.
      </p>
      <p>
        Run the migrations and restart the API. Test <strong>Sign in with Authentik</strong> before
        setting <code>AUTH_MAGIC_LINK=false</code> to disable both new and outstanding email links.
        Existing users keep their memberships and guest access.
      </p>
      <Snippet>{`pnpm db:migrate
docker compose --profile app up -d --build api`}</Snippet>
      <h2 id="ports">Default host ports</h2>
      <p>
        Compose binds these ports to loopback. The standalone host URLs in <code>.env.example</code>{" "}
        apply to <code>pnpm dev</code>. The app profile sets its own URLs using the host ports.
      </p>
      <table className="ports">
        <thead>
          <tr>
            <th>Service</th>
            <th>Variable</th>
            <th>Port</th>
          </tr>
        </thead>
        <tbody>
          {[
            ["Caddy", "PROXY", 8180],
            ["Mailpit inbox", "MAIL_UI", 8035],
            ["Mailpit SMTP", "SMTP", 1035],
            ["PostgreSQL", "POSTGRES", 5442],
            ["Redis", "REDIS", 6389],
            ["Garage S3", "GARAGE_S3", 3910],
            ["Garage admin", "GARAGE_ADMIN", 3913],
            ["Web", "WEB", 5180],
            ["API", "API", 3101],
            ["Collaboration", "COLLAB", 3102],
            ["MCP", "MCP", 3103],
            ["Worker", "WORKER", 3104],
            ["Render origin", "RENDER_ORIGIN", 3105],
          ].map(([label, key, port]) => (
            <tr key={key}>
              <th scope="row">{label}</th>
              <td>
                <code>{key}_HOST_PORT</code>
              </td>
              <td>{port}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <h2 id="deployment">Before a public deployment</h2>
      <p>
        The bundled configuration assumes localhost, development credentials and a mail catcher.
        Replace the sample database and Garage credentials, configure a real SMTP server, use HTTPS
        with <code>SESSION_COOKIE_SECURE=true</code> and keep the render origin separate from the
        editor.
      </p>
      <p>
        Embedded frames need a public render origin. Build the web app with{" "}
        <code>VITE_RENDER_ORIGIN_URL=https://render.example.com</code> and set{" "}
        <code>VIRTA_FRAME_SHELL_URL=https://render.example.com/frame-shell</code> on the proxy. To
        limit which sites can embed the shell, set <code>RENDER_FRAME_ANCESTORS</code> on the render
        origin to a comma-separated list of web origins.
      </p>
      <p>
        Review <code>docker-compose.yml</code> and <code>docker/caddy/Caddyfile</code> directly. The
        profile hardcodes local origins, Mailpit and frontend build arguments. Editing only the
        host-run URLs in <code>.env</code> won’t change them.
      </p>
    </>
  );
}

// Registration only describes tools. No database or network calls are made at build time.
const registry = new ToolRegistry();
registerAll(registry, { db: {} as Parameters<typeof registerAll>[1]["db"], apiUrl: "" });
const toolGroups = new Map<string, string[]>();
for (const { name, permission } of registry.list()) {
  const scope = typeof permission === "string" ? permission : permission.join(" + ");
  const group = toolGroups.get(scope) ?? [];
  group.push(name);
  toolGroups.set(scope, group);
}

function clientConfig(token: boolean) {
  return JSON.stringify(
    {
      mcpServers: {
        virta: {
          type: "http",
          url: MCP_ENDPOINT,
          ...(token ? { headers: { Authorization: "Bearer <api-token>" } } : {}),
        },
      },
    },
    null,
    2,
  );
}
export function AgentGuide() {
  return (
    <>
      <p>
        Virta uses the Model Context Protocol (MCP) over <strong>Streamable HTTP</strong>. In the
        main menu, open <strong>Agents &amp; API access</strong> (also labeled{" "}
        <strong>Agents &amp; access</strong>) and select <strong>MCP access</strong>. Copy the
        server URL.
      </p>
      <p>
        The endpoint is <code>{"{MCP_URL}/mcp"}</code>. Local Compose uses <code>{LOCAL_MCP}</code>,
        separate from the app proxy. To work inside projects, enable agent sessions in the{" "}
        <a href="/docs/self-host/#environment">Docker configuration</a>.
      </p>
      <p>
        Choose one of the following authentication methods. The JSON examples use a common client
        format. Match the field names to your client and replace the example URL with the one from
        Virta.
      </p>
      <h2 id="token">Use an API token</h2>
      <ol>
        <li>
          In <strong>Agents &amp; API access</strong>, select <strong>API tokens</strong> and choose{" "}
          <strong>Create token</strong>.
        </li>
        <li>
          Name the token, set its expiry and select scopes. Start with <code>read</code> to explore
          the project.
        </li>
        <li>
          Copy the token while it’s visible. Virta shows it once. Supply it as a bearer token in
          your client’s private configuration. Keep it out of source control.
        </li>
      </ol>
      <Snippet>{clientConfig(true)}</Snippet>
      <p>
        Use <strong>Revoke</strong> on the API tokens tab to remove access.
      </p>
      <h2 id="oauth">Use OAuth 2.1</h2>
      <p>
        For a client with OAuth and PKCE support, add the endpoint without an Authorization header
        and start the connection from the client.
      </p>
      <Snippet>{clientConfig(false)}</Snippet>
      <p>
        The server publishes protected resource metadata at{" "}
        <code>/.well-known/oauth-protected-resource/mcp</code>. The client discovers the API issuer
        and opens Virta’s consent page. Verify the client and return address, choose a workspace,
        review the requested scopes and select <strong>Allow</strong>. With no scope requested, the
        default is read access.
      </p>
      <p>
        To revoke an OAuth grant, go to <strong>MCP access</strong>, find the connected client and
        choose <strong>Disconnect</strong>.
      </p>
      <h2 id="verify">Verify the connection</h2>
      <p>
        Ask your agent to call <code>session.whoami</code> to check its workspace, role and
        effective scopes, then <code>project.list</code> to find accessible projects. Use{" "}
        <code>tools/list</code> for the tools on your installed server.
      </p>
      <p>
        A 401 means the credential is missing or invalid. For a 403, compare the granted scopes with
        the tool requirements. Project restrictions can further limit your current role. If a page
        is locked, wait for the other editor and read the page again before editing.
      </p>
      <h2 id="scopes">Scopes</h2>
      <p>
        Every credential belongs to one workspace and includes <code>read</code>. Additional grants
        stay within your current permissions. Scopes marked “Opt in” require explicit approval.
      </p>
      <table>
        <thead>
          <tr>
            <th>Scope</th>
            <th>Access</th>
          </tr>
        </thead>
        <tbody>
          {MCP_SCOPES.map((scope) => (
            <tr key={scope}>
              <th scope="row">
                <code>{scope}</code>
              </th>
              <td>
                {apiTokens.scope[scope]}
                {requiresOptIn(scope) && <small> · Opt in</small>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <h2 id="tools">Tools by required scope</h2>
      <p>
        These are the base requirements from the server registry. Some arguments need additional
        access. Creating a page with initial source requires <code>lock</code> as well as{" "}
        <code>write</code>. Shared library drafts can require <code>library</code> and a lock.
      </p>
      <p>
        Before a large edit, save a named version with <code>version.create</code>. Use{" "}
        <code>page.lock</code> and <code>page.unlock</code> around a series of edits. Review
        destructive actions and confirm their impact before proceeding.
      </p>
      <dl className="tools">
        {[...toolGroups]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([scope, names]) => (
            <div key={scope}>
              <dt>{scope}</dt>
              <dd>
                {names.sort().map((name) => (
                  <code key={name}>{name}</code>
                ))}
              </dd>
            </div>
          ))}
      </dl>
    </>
  );
}
