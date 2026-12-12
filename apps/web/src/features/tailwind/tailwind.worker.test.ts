import { afterEach, expect, it, vi } from "vitest";
import type { CompileRequest, CompileResult } from "./protocol";

// Node-mode Vitest stubs stylesheet modules. Supply the same package bytes Vite embeds.
vi.mock("tailwindcss/index.css?raw", async () => {
  const { readFile } = await import("node:fs/promises");
  return { default: await readFile(new URL(import.meta.resolve("tailwindcss/index.css")), "utf8") };
});

afterEach(() => vi.unstubAllGlobals());

it("compiles with the bundled v4 theme, skips unknown plugins, and drops unused classes on rebuild", async () => {
  const postMessage = vi.fn<(result: CompileResult) => void>();
  const scope = {
    postMessage,
    onmessage: null as null | ((event: { data: CompileRequest }) => Promise<void>),
  };
  vi.stubGlobal("self", scope);
  await import("./tailwind.worker");
  const config =
    '@import "tailwindcss";\n@plugin "unavailable" { strategy: "class"; }\n@theme { --color-apple: green; }';
  await scope.onmessage!({
    data: { revision: 1, config, sources: ['<p class="p-4 bg-blue-500 bg-apple">'] },
  });
  const result = postMessage.mock.calls[0]![0];
  expect(result.error).toBeUndefined();
  expect(result.warnings).toEqual(["unavailable"]);
  expect(result.css).toContain(".p-4");
  expect(result.css).toContain(".bg-blue-500");
  expect(result.css).toContain(".bg-apple");
  expect(result.utilities).toContain("bg-apple");
  await scope.onmessage!({ data: { revision: 2, config, sources: [] } });
  expect(postMessage.mock.calls[1]![0].css).not.toContain(".p-4");
});
