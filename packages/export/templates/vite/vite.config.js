import { readFileSync } from "node:fs";
import { defineConfig } from "vite";

const { pageFiles } = JSON.parse(readFileSync(new URL("./virta.json", import.meta.url), "utf8"));

const pages = Object.values(pageFiles);

export default defineConfig({
  appType: "mpa",
  build: {
    rolldownOptions: { input: pages.length ? pages : ["index.html"] },
  },
});
