import "vitest";

declare module "vitest" {
  export interface ProvidedContext {
    /** The minified runtime bundle (packages/runtime), built by the browser test global setup. */
    runtimeBundle: string;
    /** The minified snapshot engine bundle (packages/runtime), built by the same global setup. */
    snapshotEngineBundle: string;
  }
}
