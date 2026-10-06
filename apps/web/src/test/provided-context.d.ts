import "vitest";

declare module "vitest" {
  export interface ProvidedContext {
    /** The minified runtime bundle (packages/runtime), built by the browser test global setup. */
    runtimeBundle: string;
  }
}
