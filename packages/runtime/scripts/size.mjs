// Fails when the built runtime bundle exceeds its gzip budget (03 · Rendering: ~15 KB). The
// snapshot engine (dist/snapshot.js) is loaded only by frames with a snapshot: it is reported, and
// kept under its own budget so it stays a lazy add-on rather than a second runtime.
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";

const bundles = [
  {
    name: "runtime bundle",
    path: new URL("../dist/index.js", import.meta.url),
    budget: Number(process.env.RUNTIME_SIZE_BUDGET ?? 15 * 1024),
  },
  {
    name: "snapshot engine",
    path: new URL("../dist/snapshot.js", import.meta.url),
    budget: Number(process.env.SNAPSHOT_ENGINE_SIZE_BUDGET ?? 16 * 1024),
  },
];

let failed = false;
for (const { name, path, budget } of bundles) {
  const size = gzipSync(readFileSync(path), { level: 9 }).length;
  const summary = `${name}: ${size} B gzipped, budget ${budget} B`;
  if (size > budget) {
    process.stderr.write(`${summary}: over budget\n`);
    failed = true;
  } else {
    process.stdout.write(`${summary}\n`);
  }
}
if (failed) process.exit(1);
