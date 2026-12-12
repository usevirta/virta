import { execFile, spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { stripVTControlCharacters, promisify } from "node:util";
import { chromium } from "@playwright/test";
import { expect, it } from "vitest";
import { runExport } from "../pipeline";
import { compileUtilities, emailFixture } from "../test/email-fixture";

it("installs, builds and serves every exported Vite entry", async () => {
  const { tree, pages } = await runExport(emailFixture(), { profile: "vite" }, compileUtilities);
  const cwd = await mkdtemp(join(tmpdir(), "virta-vite-"));
  try {
    for (const [path, data] of tree) {
      const file = join(cwd, path);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, data);
    }
    const npm = (args: string[]) => promisify(execFile)("npm", args, { cwd, timeout: 90000 });
    await npm(["install", "--no-audit", "--no-fund"]);
    await npm(["run", "build"]);
    for (const { path } of pages)
      expect(await readFile(join(cwd, "dist", path), "utf8")).toContain("<body");
    const dev = spawn("npm", ["run", "dev", "--", "--host", "127.0.0.1"], {
      cwd,
      detached: true,
    });
    try {
      let output = "";
      dev.stdout.on("data", (chunk: Buffer) => {
        output += chunk.toString();
      });
      const address = () =>
        stripVTControlCharacters(output).match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0];
      await expect.poll(address, { timeout: 15000 }).toBeDefined();
      const browser = await chromium.launch();
      try {
        const page = await browser.newPage();
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));
        page.on("response", (response) => {
          if (response.status() >= 400) errors.push(response.url());
        });
        for (const { path } of pages) {
          expect((await page.goto(address() + path))?.ok()).toBe(true);
          if (path.startsWith("emails/"))
            expect(await page.locator("p").textContent()).toBe("Hello");
          else {
            await page.locator('shop-card[data-ready="yes"] img').waitFor({ state: "attached" });
            await expect
              .poll(() =>
                page
                  .locator("shop-card img")
                  .evaluate((img) => (img as HTMLImageElement).naturalWidth),
              )
              .toBeGreaterThan(0);
            expect(await page.locator("html").getAttribute("data-imported")).toBe("yes");
          }
        }
        expect(errors).toEqual([]);
      } finally {
        await browser.close();
      }
    } finally {
      if (dev.pid && dev.exitCode === null) process.kill(-dev.pid);
    }
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}, 240000);
