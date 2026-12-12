import { defineConfig, devices } from "@playwright/test";
import { FAKE_GITHUB_ORIGIN, fakeGithubEnv } from "./e2e/helpers/fake-github";

const baseURL = process.env.E2E_BASE_URL ?? "http://localhost:5180";
// Agent sessions need the same credential in the collab server and in the MCP server.
const agentToken = "e2e-collab-agent-token-0123456789abcdef";
const git = fakeGithubEnv();

export default defineConfig({
  testDir: "./e2e",
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: process.env.CI ? "github" : "list",
  use: {
    baseURL,
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : [
        {
          // The API needs Postgres, Redis and Mailpit from `docker compose up -d`. Values come
          // from .env.example, overridden by a local .env and by the shell environment.
          command:
            "pnpm --dir apps/api exec node --env-file=../../.env.example --env-file-if-exists=../../.env --import tsx src/main.ts",
          gracefulShutdown: { signal: "SIGTERM", timeout: 5_000 },
          // Repeated local runs must not trip the per-IP and per-email rate limits.
          env: {
            MAGIC_LINK_EMAIL_LIMIT: "100000",
            MAGIC_LINK_IP_LIMIT: "100000",
            INVITE_USER_LIMIT: "100000",
            INVITE_WORKSPACE_LIMIT: "100000",
            OAUTH_START_IP_LIMIT: "100000",
            // Shortened so the lock expiry can be waited for (heartbeats come every 20 s).
            LOCK_TTL_SECONDS: process.env["E2E_LOCK_TTL_SECONDS"] ?? "30",
            ...git,
          },
          url: `http://localhost:${process.env["API_PORT"] ?? "3101"}/health`,
          reuseExistingServer: false,
          timeout: 120_000,
        },
        {
          // The collab server shares the API's Postgres and Redis (session cookie lookup).
          command:
            "pnpm --dir apps/collab exec node --env-file=../../.env.example --env-file-if-exists=../../.env --import tsx src/main.ts",
          env: { COLLAB_AGENT_TOKEN: agentToken },
          gracefulShutdown: { signal: "SIGTERM", timeout: 15_000 },
          url: `http://localhost:${process.env["COLLAB_PORT"] ?? "3102"}/health`,
          reuseExistingServer: false,
          timeout: 120_000,
        },
        {
          // Asset uploads stay pending until the worker has sanitized the SVG.
          // Renders load the component engine bundle that `build:engine` writes to dist/.
          command:
            "pnpm --dir apps/worker build:engine && pnpm --dir apps/worker exec node --env-file=../../.env.example --env-file-if-exists=../../.env --import tsx src/main.ts",
          env: git,
          gracefulShutdown: { signal: "SIGTERM", timeout: 15_000 },
          url: `http://localhost:${process.env["WORKER_PORT"] ?? "3104"}/health`,
          reuseExistingServer: false,
          timeout: 120_000,
        },
        {
          // Agents (the MCP clients in the specs) edit projects through this server.
          command:
            "pnpm --dir apps/mcp exec node --env-file=../../.env.example --env-file-if-exists=../../.env --import tsx src/main.ts",
          gracefulShutdown: { signal: "SIGTERM", timeout: 5_000 },
          env: { COLLAB_AGENT_TOKEN: agentToken },
          url: `http://localhost:${process.env["MCP_PORT"] ?? "3103"}/health`,
          reuseExistingServer: false,
          timeout: 120_000,
        },
        {
          // A stand-in for GitHub, driven by the export and Git spec.
          command: "pnpm exec tsx e2e/helpers/fake-github.ts",
          gracefulShutdown: { signal: "SIGTERM", timeout: 5_000 },
          url: `${FAKE_GITHUB_ORIGIN}/health`,
          reuseExistingServer: false,
          timeout: 60_000,
        },
        {
          // Frames load the runtime bundle from the render origin: build it, then serve it.
          command:
            "pnpm --filter @virta/runtime build && pnpm --dir apps/render-origin exec node --env-file=../../.env.example --env-file-if-exists=../../.env --import tsx src/main.ts",
          gracefulShutdown: { signal: "SIGTERM", timeout: 5_000 },
          url: `http://localhost:${process.env["RENDER_ORIGIN_PORT"] ?? "3105"}/health`,
          reuseExistingServer: false,
          timeout: 120_000,
        },
        {
          command: "pnpm --dir apps/web exec vite --port 5180 --strictPort",
          gracefulShutdown: { signal: "SIGTERM", timeout: 5_000 },
          url: baseURL,
          reuseExistingServer: false,
          timeout: 120_000,
        },
      ],
});
