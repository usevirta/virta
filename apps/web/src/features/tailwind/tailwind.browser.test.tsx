import { ImportId } from "@virta/schema";
import { readTailwindImportCss, readVisualEditorSettings } from "@virta/schema/ops";
import { expect, inject, it, vi } from "vitest";
import { commands } from "vitest/browser";
import { render } from "vitest-browser-react";
import { z } from "zod";
import { resolveRenderOrigin } from "../../canvas/frame/frame-env";
import { renderFrame, SOURCE } from "../../canvas/frame/frame-test-utils";
import { ToastProvider } from "../../ui";
import { ImportsManager } from "../imports/ImportsPanel";
import { tokenFixture } from "../tokens/test-fixture";

it("keeps a disabled import out of the active Tailwind configuration", async () => {
  const { project } = tokenFixture();
  const id = ImportId.parse("tailwindcss4");
  project.imports.set(
    id,
    { kind: "tailwind", version: "4", css: "@theme {}", enabled: false },
    "agent",
  );
  const screen = await render(
    <ToastProvider>
      <ImportsManager project={project} assets={null} canEdit initialTab="tailwind" />
    </ToastProvider>,
  );
  await expect.element(screen.getByRole("switch", { name: "Enable Tailwind" })).not.toBeChecked();
  expect(readTailwindImportCss(project)).toBe("");
  expect(project.imports.get(id)).toMatchObject({ enabled: false });
  await expect
    .element(screen.getByRole("textbox", { name: "Configuration" }))
    .toHaveValue("@theme {}");
  await screen.getByRole("switch", { name: "Enable Tailwind" }).click({ force: true });
  expect(project.imports.get(id)).toEqual({ kind: "tailwind", version: "4", css: "@theme {}" });
  expect(readTailwindImportCss(project)).toBe("@theme {}");
  expect(readVisualEditorSettings(project).writesTailwind).toBe(true);
});

it("opens the Tailwind tab without loading a worker, then enables writing and maps tokens", async () => {
  const { project } = tokenFixture();
  const worker = vi.spyOn(window, "Worker");
  try {
    const screen = await render(
      <ToastProvider>
        <ImportsManager project={project} assets={null} canEdit initialTab="tailwind" />
      </ToastProvider>,
    );
    const toggle = screen.getByRole("switch", { name: "Enable Tailwind" });
    await expect.element(toggle).not.toBeChecked();
    expect(worker).not.toHaveBeenCalled();
    // The switch's input sits under its track, which takes the pointer (as in the other toggle tests).
    await toggle.click({ force: true });
    expect(worker).toHaveBeenCalledTimes(1);
    expect(readVisualEditorSettings(project).writesTailwind).toBe(true);
    await screen.getByRole("textbox", { name: "Configuration" }).fill('@plugin "local-only";');
    await screen.getByRole("button", { name: "Map to tokens" }).click();
    expect(readTailwindImportCss(project)).toContain("--color-brand-primary");
    await expect.element(screen.getByText("Skipped unbundled plugin local-only.")).toBeVisible();
    await toggle.click({ force: true });
    expect(readVisualEditorSettings(project).writesTailwind).toBe(false);
  } finally {
    worker.mockRestore();
  }
});

it("applies p-4 and bg-blue-500 after a class edit in the same live document", async () => {
  const host = new URL(resolveRenderOrigin(import.meta.env)!).host;
  const version = "0123456789abcdef";
  await commands.serveScripts(host, {
    "/runtime/manifest.json": JSON.stringify({ version, url: `/runtime/${version}.js` }),
    [`/runtime/${version}.js`]: inject("runtimeBundle"),
  });
  const frame = await renderFrame();
  await expect.poll(() => frame.collab.subdoc(SOURCE)).toBeDefined();
  const html = '<div data-vid="abcdefgh">Hello</div>';
  frame.write({
    html,
    js: `const id = Math.random().toString(); addEventListener("message", e => {
    if(e.data !== "tw-probe") return;
    const style = getComputedStyle(document.querySelector("[data-vid=abcdefgh]"));
    parent.postMessage({id, padding:style.paddingTop, color:style.backgroundColor, sheet: document.querySelector('[data-virta-sheet="tailwind"]')?.textContent.length}, "*");
  });`,
  });
  const Probe = z.object({
    id: z.string(),
    padding: z.string(),
    color: z.string(),
    sheet: z.number(),
  });
  let answer: z.infer<typeof Probe> | undefined;
  const receive = (e: MessageEvent) => {
    if (e.source !== frame.iframe()?.contentWindow) return;
    const parsed = Probe.safeParse(e.data);
    if (parsed.success) answer = parsed.data;
  };
  window.addEventListener("message", receive);
  const probe = () => {
    frame.iframe()?.contentWindow?.postMessage("tw-probe", "*");
    return answer;
  };
  try {
    await expect.poll(probe).toMatchObject({ padding: "0px", sheet: 0 });
    const id = answer!.id;
    const key = ImportId.parse("tailwindcss4");
    frame.project.imports.set(key, { kind: "tailwind", version: "4", css: "" }, "user");
    await expect.poll(() => probe()?.sheet).toBeGreaterThan(0);
    const changed = html.replace(">", ' class="p-4 bg-blue-500">');
    frame.write({ html: changed });
    await expect.poll(probe).toMatchObject({ id, padding: "16px" });
    expect(answer!.color).toMatch(/^oklch\(/);
    frame.project.imports.delete(key, "user");
    await expect.poll(probe).toMatchObject({ id, padding: "0px", sheet: 0 });
    expect(frame.collab.subdoc(SOURCE)?.getText("html").toJSON()).toBe(changed);
  } finally {
    window.removeEventListener("message", receive);
  }
});
