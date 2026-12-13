import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pages, renderPage, robots, sitemap } from "../src/render";

const template = await readFile("dist/index.html", "utf8");
for (const page of pages) {
  const dir = join("dist", page.path);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "index.html"), renderPage(page, template));
}
await writeFile("dist/sitemap.xml", sitemap());
await writeFile("dist/robots.txt", robots);
