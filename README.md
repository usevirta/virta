# Virta

Virta is a collaborative design tool that works directly in HTML. Boards, frames, components, variables, prototypes, whiteboards and comments all live in one real-time document, and agents can work on it through MCP the same way people do in the editor.

Hosted version: [app.usevirta.com](https://app.usevirta.com) · Website and docs: [usevirta.com](https://usevirta.com)

## Features

- Infinite canvas with boards, pages and frames rendered as live HTML
- Components with variants and slots, shared libraries with versions
- Variables and modes, design tokens, code panel and export
- Prototypes with flows, transitions and a shareable viewer
- Whiteboards with stickies, shapes, connectors and workshop tools
- Real-time multiplayer, comments, reviews and version history
- MCP server so agents can read and edit projects with the same rules as the editor
- Magic link and OIDC sign-in, workspaces, roles and share links

## Repository layout

| Path                 | What it is                                                   |
| -------------------- | ------------------------------------------------------------ |
| `apps/web`           | React editor                                                 |
| `apps/api`           | NestJS API                                                   |
| `apps/collab`        | Hocuspocus / Yjs collaboration server                        |
| `apps/mcp`           | MCP server for agents                                        |
| `apps/worker`        | BullMQ jobs: renders, thumbnails, exports, Git               |
| `apps/render-origin` | Isolated origin for rendering frames                         |
| `apps/site`          | Static website at usevirta.com                               |
| `packages/*`         | Shared schema, runtime, components, export and snapshot code |

## Run locally

Requirements: Node 24 to 26, pnpm and Docker.

```sh
pnpm install
cp .env.example .env
docker compose up -d postgres redis garage mailpit
pnpm dev:bootstrap
pnpm db:migrate
pnpm dev
```

The editor runs at `http://localhost:5180` and sign-in emails arrive in Mailpit at `http://localhost:8035`. To run the whole stack in containers, use `docker compose --profile app up -d --build`. See [docker/README.md](docker/README.md) for single sign-on and the setup guide on [usevirta.com](https://usevirta.com/docs) for self-hosting.

## Tests

```sh
pnpm typecheck
pnpm lint
pnpm test                 # unit tests
pnpm test:browser         # browser tests
pnpm test:integration     # needs the Compose services
pnpm e2e                  # Playwright
```

## License

Virta is released under the [GNU Affero General Public License v3.0](LICENSE).
