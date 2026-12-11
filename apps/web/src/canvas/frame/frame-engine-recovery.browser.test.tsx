/**
 * Recovery from a snapshot engine that did not load (M6-08), with the real frame environment:
 * the render origin first names an engine that fails its integrity check, then a good one, and
 * the frame's bounded retries pick it up and replay the snapshot.
 */
import { SnapshotId } from "@virta/schema";
import { describe, expect, inject, it } from "vitest";
import { commands } from "vitest/browser";
import { resolveRenderOrigin } from "./frame-env";
import { renderFrame, SOURCE, PAGE } from "./frame-test-utils";

declare module "vitest/browser" {
  interface BrowserCommands {
    serveScripts: (host: string, files: Record<string, string | string[]>) => Promise<void>;
  }
}

const RUNTIME_VERSION = "0123456789abcdef";
const ENGINE_VERSION = "fedcba9876543210";
const SNAPSHOT = SnapshotId.parse("snap00000001");

async function sha384(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-384", new TextEncoder().encode(text));
  return `sha384-${btoa(String.fromCharCode(...new Uint8Array(digest)))}`;
}

const manifest = (integrity: string) =>
  JSON.stringify({
    version: RUNTIME_VERSION,
    url: `/runtime/${RUNTIME_VERSION}.js`,
    snapshotEngine: {
      version: ENGINE_VERSION,
      url: `/runtime/snapshot/${ENGINE_VERSION}.js`,
      integrity,
    },
  });

describe("snapshot engine recovery", () => {
  it("replays the snapshot once the render origin names an engine that loads", async () => {
    const origin = resolveRenderOrigin(import.meta.env);
    expect(origin).not.toBeNull();
    const engine = inject("snapshotEngineBundle");
    const broken = manifest(await sha384("a build that is gone"));
    // The first load and the immediate refresh still get the broken manifest.
    await commands.serveScripts(new URL(origin!).host, {
      "/runtime/manifest.json": [broken, broken, manifest(await sha384(engine))],
      [`/runtime/${RUNTIME_VERSION}.js`]: inject("runtimeBundle"),
      [`/runtime/snapshot/${ENGINE_VERSION}.js`]: engine,
    });
    const frame = await renderFrame(
      { x: 40, y: 120, w: 400, h: 200, snapshotId: SNAPSHOT },
      (project, nodes) => {
        project.snapshots.set(
          SNAPSHOT,
          {
            id: SNAPSHOT,
            pageId: PAGE,
            name: "Checked",
            actions: [{ t: "check", target: { vid: "b2c3d4e5" }, checked: true }],
          },
          "system",
        );
        return nodes;
      },
    );
    await expect.poll(() => frame.collab.subdoc(SOURCE)).toBeDefined();
    frame.write({ html: '<input type="checkbox" data-vid="b2c3d4e5">' });
    const failed = frame.screen.getByRole("img", {
      name: "The snapshot could not be applied: The snapshot engine did not load",
    });
    await expect.element(failed).toBeVisible();
    // The retry five seconds later finds the new engine: the frame reloads and replays.
    await expect.element(failed, { timeout: 15_000 }).not.toBeInTheDocument();
    await expect
      .poll(() => document.querySelector("[data-testid=frame-snapshot-error]"), { timeout: 5_000 })
      .toBeNull();
  }, 30_000);
});
