import { fileURLToPath } from "node:url";
import { build } from "vite";
import { expect, it } from "vitest";

it("keeps the compiler out of every main-thread chunk and the worker out of HTML preloads", async () => {
  const root = fileURLToPath(new URL("../../..", import.meta.url));
  const result = await build({ root, logLevel: "silent", build: { write: false } });
  const output = (Array.isArray(result) ? result : [result]).flatMap((r) =>
    "output" in r ? r.output : [],
  );
  const workers = output.filter((file) => /\/tailwind\.worker-[\w-]+\.js$/.test(file.fileName));
  expect(workers).toHaveLength(1);
  const worker = workers[0]!;
  expect(worker.type).toBe("asset");
  expect(
    output.some(
      (file) =>
        file.type === "chunk" &&
        file.moduleIds.some((id) => /\/node_modules\/tailwindcss\//.test(id)),
    ),
  ).toBe(false);
  const html = output.find((file) => file.fileName === "index.html");
  expect(html?.type).toBe("asset");
  if (html?.type === "asset") expect(String(html.source)).not.toContain(worker.fileName);
}, 30000);
