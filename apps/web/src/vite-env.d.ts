/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Base URL of the API: absolute in development, a path prefix such as `/api` behind the proxy. */
  readonly VITE_API_URL?: string;
  /** WebSocket URL of the collab server: absolute in development, a path such as `/collab` behind the proxy. */
  readonly VITE_COLLAB_URL?: string;
  /** Origin of the render origin service that serves the frame runtime and assets (a separate origin). */
  readonly VITE_RENDER_ORIGIN_URL?: string;
  /** Public base URL of the MCP server (the API's `MCP_URL`); clients connect to its `/mcp`. */
  readonly VITE_MCP_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

/** The `@virta/components` engine as one classic script (built by `componentEngine` in vite.config.ts). */
declare module "virtual:virta-component-engine" {
  const engine: string;
  export default engine;
}
