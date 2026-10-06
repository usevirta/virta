import { spawnSync } from "node:child_process";

const check = process.argv.slice(2).includes("--check");
const result = spawnSync("prettier", [check ? "--check" : "--write", "."], {
  stdio: "inherit",
  shell: true,
});
process.exit(result.status ?? 1);
