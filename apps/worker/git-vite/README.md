# Git imports

Configure the GitHub App on the API. Give the worker the same
`GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY` and optional `GITHUB_API_URL`.
Subscribe the app to pushes, installation changes and repository removals at
`/git/github/webhook`. The worker issues a repository-scoped read token for
each private fetch. Only github.com HTTPS sources are supported.

## Worker setup

Build the image on each dedicated worker host with
`docker build -t virta-git-vite:2 apps/worker/git-vite`. Install Git, allow
HTTPS to GitHub and use a dedicated Docker daemon. Enforce a filesystem
quota for temporary Git storage during fetch. The worker rejects checkouts
over 200 MiB and Vite trees containing symlinks.

Provision a dedicated Docker network named `virta-git-egress` **before**
enabling builds. Enforce public internet egress only with host firewall or
gateway rules for both IPv4 and IPv6. Block private, link-local, metadata,
host and internal service destinations, including Postgres, Redis and the
API. Attach no other services. An ordinary Docker bridge alone is insufficient.
Verify the policy from the install network before deploying.

Vite requires a root `package.json` and `package-lock.json`. The install
container extracts only those files and runs `npm ci --ignore-scripts` on
the restricted network. The worker transfers the resulting node_modules
archive into a fresh offline container with the tracked source. Both use
temporary memory-backed storage and have no host mounts or Docker socket.
Vite uses the image toolchain with repository config disabled. For `none`,
supply a single self-contained module. No dependency installation runs.

## API

POST `/projects/{projectId}/git-imports` with JSON like

```json
{
  "kind": "git",
  "repo": "https://github.com/example/ui",
  "ref": "main",
  "entry": "src/index.ts",
  "build": "vite"
}
```

Public imports default to anonymous fetches. For private imports add
`"private": true` and use the project's connected repository or select a
repository authorized by the current project GitHub App setup grant.
Each project can have up to 20 imports. Use a short branch name or the
fully qualified ref for push rebuilds. Use `refs/tags/NAME` for tags.

Under this collection, POST `/{id}/rebuild` for a manual build, PATCH
`/{id}` with `ref` or `entry` to update and rebuild, and GET `/{id}` for
status, sanitized logs, commit and pinned asset IDs. Failed builds leave
the last successful pins live. DELETE `/{id}` stops builds and removes
the import record and its published entries. Pins replaced in the imports
panel and stored asset files are preserved.
