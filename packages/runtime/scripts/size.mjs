// Fails when the built runtime bundle exceeds its gzip budget (03 · Rendering: ~15 KB).
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";

const BUDGET_BYTES = 15.5 * 1024;
const bundlePath = new URL("../dist/index.js", import.meta.url);
const budget = Number(process.env.RUNTIME_SIZE_BUDGET ?? BUDGET_BYTES);

const size = gzipSync(readFileSync(bundlePath), { level: 9 }).length;
const summary = `runtime bundle: ${size} B gzipped, budget ${budget} B`;
if (size > budget) {
  process.stderr.write(`${summary}: over budget\n`);
  process.exit(1);
}
process.stdout.write(`${summary}\n`);
