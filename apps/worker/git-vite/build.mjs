import { writeFileSync } from "node:fs";
import { build } from "vite";

// Use the image's pinned toolchain and a single ES module. Never run repository install hooks.
const [bundle] = await build({
  configFile: false,
  envFile: false,
  publicDir: false,
  logLevel: "info",
  build: {
    write: false,
    lib: { entry: process.argv[2], formats: ["es"], fileName: "entry" },
    rolldownOptions: { output: { codeSplitting: false } },
  },
});
const chunks = bundle.output.filter((item) => item.type === "chunk");
const styles = bundle.output.filter((item) => item.fileName.endsWith(".css"));
if (chunks.length !== 1 || styles.length > 1)
  throw new Error("Expected one module and optional CSS");
writeFileSync(
  "/tmp/result.json",
  JSON.stringify({
    esm: Buffer.from(chunks[0].code).toString("base64"),
    css: styles.length ? Buffer.from(styles[0].source).toString("base64") : undefined,
  }),
);
