<p align="center">
  <img src=".github/banner.png" alt="Virta" width="1280" />
</p>

<p align="center"><strong>Design, prototype, and review live HTML pages together on one canvas.</strong></p>

<p align="center">
  <a href="https://usevirta.com">Website</a> ·
  <a href="https://usevirta.com/docs">Docs</a> ·
  <a href="https://app.usevirta.com">Hosted app</a> ·
  <a href="LICENSE">License (AGPL-3.0)</a>
</p>

## What is Virta?

Virta is an open-source design tool for teams that build web interfaces together in real time.
Each page contains HTML, CSS, and JavaScript. Edit it visually or work directly in the **Code** panel.

A frame displays a page at a particular size and state. Put the same page in two frames to
compare phone and desktop layouts side by side. Edit the page once and both frames update.

## Features

### Design canvas

Arrange frames on an infinite board. Resize a frame to check responsive layouts, then interact
with the page to try links, forms, and menus.

### Components & libraries

Build reusable custom elements with properties, variants, and slots. Publish versions of a shared
library for multiple projects or copy it into a project to make independent changes.

### Variables & tokens

Group design tokens into collections and define modes such as light and dark. Virta turns
variables into CSS custom properties you can use in page and component styles.

### Prototyping

Connect elements to destination frames, choose a starting frame, and share the prototype with
teammates. Record a snapshot to replay interactions, such as opening a menu or filling in a form.

### Whiteboards & workshops

Sketch a flow with shapes, sticky notes, and connectors. Set a timer for brainstorming and run
a round of dot voting to decide which ideas to explore.

### Collaboration & review

See who else is on the board, pin comments to elements, and reply in threads. Save a named
version before a change so teammates can preview or restore it later.

### Agents via MCP

Let agents inspect a board, update page source, or reply to comments. Workspace roles, project
permissions, and page locks apply to agent edits.

### Export & code

Download a static site or a multipage Vite project with components, styles, and assets. With
the GitHub App configured, you can also [sync changes](https://usevirta.com/docs/export-and-git/)
as a commit or pull request.

### Self-hosting & auth

Run Virta with Docker Compose. Use email sign-in links or connect an OpenID Connect (OIDC)
provider for single sign-on. Share projects with view-only or comment-only links.

## Architecture

Virta is a TypeScript monorepo. pnpm manages the workspaces and Turborepo runs development,
build, and type-checking tasks across them.

| Application                                | Responsibility                                                                        |
| ------------------------------------------ | ------------------------------------------------------------------------------------- |
| [`apps/web`](apps/web)                     | React editor, design canvas, and prototype viewer                                     |
| [`apps/api`](apps/api)                     | NestJS API for authentication, workspaces, projects, assets, and comments             |
| [`apps/collab`](apps/collab)               | Hocuspocus server that synchronizes Yjs documents, persists edits, and enforces locks |
| [`apps/mcp`](apps/mcp)                     | MCP server that authenticates clients and connects agents to live projects            |
| [`apps/worker`](apps/worker)               | BullMQ workers for asset processing, thumbnails, exports, and Git sync                |
| [`apps/render-origin`](apps/render-origin) | Separate origin serving signed assets, the frame runtime, and the snapshot engine     |
| [`apps/site`](apps/site)                   | Prerendered website and documentation for usevirta.com                                |

| Shared package                               | Responsibility                                                                  |
| -------------------------------------------- | ------------------------------------------------------------------------------- |
| [`packages/schema`](packages/schema)         | Document models, database schema, migrations, and permission rules              |
| [`packages/components`](packages/components) | Component definitions, property validation, slot assignment, and HTML expansion |
| [`packages/tokens`](packages/tokens)         | Token import, merging, CSS generation, and export                               |
| [`packages/render`](packages/render)         | Frame document assembly, HTML operations, and asset reference rewriting         |
| [`packages/runtime`](packages/runtime)       | In-frame code for selection, inspection, and prototype playback                 |
| [`packages/snapshot`](packages/snapshot)     | Action recording, element matching, and deterministic replay of page states     |
| [`packages/export`](packages/export)         | File generation for static sites, Vite projects, and agent bundles              |

## Quick start

Use Node.js 24 through 26, pnpm 12.6.0, and Docker with Compose. [`.nvmrc`](.nvmrc) selects
Node.js 24. Run all commands from the repository root.

### Prepare the workspace

On a fresh checkout, copy the development defaults and install dependencies. If you already
have a `.env` file, compare it with [`.env.example`](.env.example) and skip the copy.

```sh
cp .env.example .env
pnpm install --frozen-lockfile
```

Start PostgreSQL, Redis, Garage, and Mailpit. The bootstrap script configures the Garage
bucket and browser uploads. The migration script uses `DATABASE_URL` from `.env`.

```sh
docker compose up -d --wait
pnpm dev:bootstrap
pnpm db:migrate
```

### Run the development servers

To run the applications in containers, continue with [Self-hosting](#self-hosting).
For local development, install Chromium for the thumbnail worker and browser tests, then
start the applications on your host.

```sh
pnpm exec playwright install --with-deps chromium
pnpm dev
```

Open [the editor](http://localhost:5180) at the default `WEB_URL` and request a sign-in link.
Find the email in [Mailpit](http://localhost:8035).

To try your first page, create a project, open its first board, press <kbd>F</kbd>, and drag
to draw a frame. Open **Code** to edit the page. Press <kbd>Enter</kbd> with the frame selected
to interact with it and <kbd>Esc</kbd> to return to the board.

## Self-hosting

[Prepare the workspace](#prepare-the-workspace) first. Stop `pnpm dev` if it is
running because the Compose `app` profile uses the same host ports.

The profile runs in production mode. Generate a signing key with OpenSSL and paste the output
into `RENDER_SIGNING_SECRET` in `.env`. The API, worker, and render origin share this key.

```sh
openssl rand -hex 32
```

If you plan to use [MCP project tools](#mcp-for-agents), configure the agent token before
starting the containers.

```sh
docker compose --profile app up --build -d
```

Open [Virta at localhost:8180](http://localhost:8180) and follow the sign-in link in
[Mailpit](http://localhost:8035). Caddy serves the editor, API (`/api`), and collaboration
WebSocket (`/collab`) on the same origin.

**Before a public deployment**, replace the development credentials, configure SMTP, use HTTPS
with `SESSION_COOKIE_SECURE=true`, and keep the render origin separate from the editor.
[`docker-compose.yml`](docker-compose.yml) sets local URLs and frontend build arguments
directly, so changing the host URLs in `.env` alone is insufficient.

See the [self-hosting guide](https://usevirta.com/docs/self-host/) for deployment settings
and [`docker/README.md`](docker/README.md) for OIDC configuration.

## MCP for agents

Virta supports the Model Context Protocol (MCP) over **Streamable HTTP**.

### Enable project tools on your own instance

Generate a secret and set `COLLAB_AGENT_TOKEN` in `.env` to the output before starting the
MCP and collaboration services. An empty value disables agent sessions.

```sh
openssl rand -base64 32
```

Keep this secret on the server and separate from `COLLAB_SERVICE_TOKEN`. Clients authenticate
with OAuth or a personal API token.

### Connect a client

In Virta, open **Agents & API access** (also labeled **Agents & access**), select
**MCP access**, and copy the server URL.
The endpoint is `{MCP_URL}/mcp`. Both local setups use `http://localhost:3103/mcp` by
default, separate from the Compose proxy.

Add the URL to your MCP client and choose one authentication method.

- **OAuth 2.1 with PKCE**. Connect without an `Authorization` header. On Virta’s consent
  page, verify the client and return address, choose a workspace, review the requested
  scopes, and select **Allow**.
- **API token**. Open **API tokens** → **Create token**. Choose an expiry and scopes.
  Copy the token while it is visible and set `Authorization: Bearer <api-token>` in the
  client’s private configuration. Virta shows the token only once.

Start with `read` access. Ask the agent to call `session.whoami` to confirm its workspace,
role, and effective scopes, then `project.list` to find accessible projects. Editing page
source requires both `write` and `lock`. See the [MCP guide](https://usevirta.com/docs/mcp/)
for client examples and tool permissions.

## Testing

Follow [Quick start](#quick-start) through the Chromium installation. Keep PostgreSQL, Redis,
Garage, and Mailpit running for integration and end-to-end tests.

- Before running `pnpm test:integration` on its own, run `pnpm build` to generate the frame
  runtime and snapshot bundles.
- Before running `pnpm e2e`, stop the development servers or Compose app containers so
  Playwright can start its own servers.

| Command                 | What it checks                                    |
| ----------------------- | ------------------------------------------------- |
| `pnpm typecheck`        | TypeScript across the workspaces and root scripts |
| `pnpm lint`             | ESLint and Stylelint                              |
| `pnpm test`             | Vitest suites excluding integration tests         |
| `pnpm test:browser`     | Browser tests for the editor and shared packages  |
| `pnpm test:integration` | Integration tests against local services          |
| `pnpm e2e`              | End-to-end workflows in Chromium with Playwright  |

`pnpm verify:full` runs all of the above plus translation, formatting, and runtime size checks.

## Contributing

Issues and pull requests are welcome. Include reproduction steps for bugs and describe how
you tested changes. Run `pnpm typecheck`, `pnpm lint`, and `pnpm test` before opening a pull
request.

## License

Virta is licensed under the [GNU Affero General Public License v3.0 only](LICENSE) (`AGPL-3.0-only`).
It is created and maintained by [Gabriele Partiti](https://partiti.dev/en).

## Security

Report vulnerabilities privately to [hello@usevirta.com](mailto:hello@usevirta.com).
Please keep sensitive details out of public issues.
