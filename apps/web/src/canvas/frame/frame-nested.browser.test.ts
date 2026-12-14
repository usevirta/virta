/**
 * The editor's header protects the page's own frame. Its children see the shell response
 * policy and the composed page policy. Playwright answers both origins locally.
 */
import {
  isShellReady,
  SHELL_CHANNEL,
  SHELL_DOCUMENT,
  type ShellDocument,
} from "@virta/render/frame-shell";
import { ReadyMessage } from "@virta/runtime/protocol";
import { afterEach, beforeAll, beforeEach, expect, inject, it } from "vitest";
import { commands } from "vitest/browser";
import { loadFrameEnv, resolveRenderOrigin } from "./frame-env";
import { inlineRuntimeDocument } from "./frame-test-utils";
import { createFrameHost, FRAME_SANDBOX } from "./FrameHost";

declare module "vitest/browser" {
  interface BrowserCommands {
    serveFrameShell: () => Promise<string>;
  }
}

const WATCHED = "nested.example";
const URL_TO_WATCH = `https://${WATCHED}/child`;
const runtime = inject("runtimeBundle");
let shellUrl: string;

beforeAll(async () => {
  const origin = resolveRenderOrigin(import.meta.env)!;
  const version = "0123456789abcdef";
  const url = `/runtime/${version}.js`;
  await commands.serveScripts(new URL(origin).host, {
    "/runtime/manifest.json": JSON.stringify({ version, url }),
    [url]: runtime,
  });
  shellUrl = await commands.serveFrameShell();
});

beforeEach(async () => {
  await commands.watchHost(WATCHED);
});

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function observe(iframe: HTMLIFrameElement) {
  const messages: string[] = [];
  const receive = (event: MessageEvent<unknown>) => {
    if (event.source !== iframe.contentWindow) return;
    if (isShellReady(event.data)) messages.push("shellReady");
    else if (typeof event.data === "string") messages.push(event.data);
    else if (ReadyMessage.safeParse(event.data).success) messages.push("ready");
  };
  window.addEventListener("message", receive);
  cleanups.push(() => {
    window.removeEventListener("message", receive);
    iframe.remove();
  });
  return messages;
}

/** Wait for the page load before asking it to navigate, so the next load is a new document. */
async function mount(allowFrames: boolean, js: string, editorPolicyOnly = false) {
  const env = await loadFrameEnv();
  const iframe = document.createElement("iframe");
  const messages = observe(iframe);
  document.body.append(iframe);
  const host = createFrameHost({
    iframe,
    shellUrl: allowFrames ? env.shellUrl : null,
    compose: editorPolicyOnly ? (input) => inlineRuntimeDocument(runtime, input) : env.compose,
    navigationCheckMs: 500,
  });
  cleanups.push(host.dispose);
  host.update({
    allowFrames,
    source: {
      html: "<main>Page</main>",
      css: "",
      managedCss: "",
      js: `addEventListener("load", () => parent.postMessage("loaded", "*"));\n${js}`,
    },
  });
  await expect.poll(() => messages).toContain("loaded");
  expect(messages).toContain("ready");
  expect(iframe.getAttribute("sandbox")).toBe(FRAME_SANDBOX);
  expect(iframe.hasAttribute("srcdoc")).toBe(!allowFrames);
  expect(messages.includes("shellReady")).toBe(allowFrames);
  return { host, messages, run: () => iframe.contentWindow?.postMessage("run", "*") };
}

const CHILDREN = `
addEventListener("securitypolicyviolation", (event) => {
  if (event.effectiveDirective === "frame-src")
    parent.postMessage("blocked:" + event.blockedURI, "*");
});
addEventListener("message", (event) => {
  if (event.source !== parent) parent.postMessage(event.data, "*");
});
function embed(src) {
  const child = document.createElement("iframe");
  child.src = src;
  document.body.append(child);
}
const html = '<script>parent.postMessage(location.href, "*")</script>';
embed(URL.createObjectURL(new Blob([html], { type: "text/html" })));
embed("data:text/html," + encodeURIComponent(html));
embed("${URL_TO_WATCH}");
`;

it("blocks nested blob and HTTPS frames by default without sending a request", async () => {
  const { messages } = await mount(false, CHILDREN);
  await expect
    .poll(() => messages)
    .toContainEqual(expect.stringContaining("blocked:https://" + WATCHED));
  // Chromium reports blob: and data: frames of an opaque origin with an empty blocked URI.
  await expect
    .poll(() => messages.filter((value) => value === "blocked:").length)
    .toBeGreaterThanOrEqual(2);
  expect(messages.some((value) => value.startsWith("blob:") || value.startsWith("data:"))).toBe(
    false,
  );
  expect(await commands.requestsTo(WATCHED)).toEqual([]);
});

it("runs opaque blob and data children and requests the HTTPS child when enabled", async () => {
  const { messages } = await mount(true, CHILDREN);
  await expect.poll(() => messages).toContainEqual(expect.stringMatching(/^blob:null\//));
  await expect.poll(() => messages).toContainEqual(expect.stringMatching(/^data:text\/html,/));
  expect(await commands.requestsTo(WATCHED)).toEqual([URL_TO_WATCH]);
});

it.each([
  ["location.href", `location.href = "${URL_TO_WATCH}";`],
  [
    "meta refresh",
    `
    const meta = document.createElement("meta");
    meta.httpEquiv = "refresh";
    meta.content = "0;url=${URL_TO_WATCH}";
    document.head.append(meta);`,
  ],
  [
    "form",
    `
    const form = document.createElement("form");
    form.target = "_self";
    form.action = "${URL_TO_WATCH}";
    document.body.append(form);
    form.submit();`,
  ],
])(
  "blocks %s self-navigation and restores the shell page without a request",
  async (name, action) => {
    // For the form, exercise the editor boundary even without the page's own form-action 'none'.
    const { host, messages, run } = await mount(
      true,
      `addEventListener("message", e => { if (e.data === "run") { ${action} } });`,
      name === "form",
    );
    run();
    await expect.poll(() => host.getState().navigated).toBe(true);
    const sequence = ["shellReady", "ready", "loaded"];
    await expect.poll(() => messages).toEqual([...sequence, ...sequence]);
    expect(await commands.requestsTo(WATCHED)).toEqual([]);
  },
);

it("still blocks fetch and workers on a page with embedded frames", async () => {
  const { messages } = await mount(
    true,
    `
    addEventListener("securitypolicyviolation", e => parent.postMessage(e.effectiveDirective, "*"));
    fetch("${URL_TO_WATCH}", { mode: "no-cors" }).catch(() => parent.postMessage("rejected", "*"));
    const url = URL.createObjectURL(new Blob(['postMessage("ran")'], { type: "text/javascript" }));
    try {
      const worker = new Worker(url);
      worker.onmessage = () => parent.postMessage("ran", "*");
      worker.onerror = e => {
        e.preventDefault();
        parent.postMessage("worker blocked", "*");
      };
    } catch (error) {
      parent.postMessage(error.name, "*");
    }
  `,
  );
  await expect.poll(() => messages).toContain("connect-src");
  await expect.poll(() => messages).toContain("rejected");
  await expect
    .poll(() => messages)
    .toContainEqual(expect.stringMatching(/^(worker blocked|SecurityError)$/));
  expect(messages).not.toContain("ran");
  expect(await commands.requestsTo(WATCHED)).toEqual([]);
});

it("leaves an unsolicited shell inert and restores the original srcdoc", async () => {
  const { host, messages, run } = await mount(
    false,
    `addEventListener("message", e => { if (e.data === "run") location.href = "${shellUrl}"; });`,
  );
  run();
  await expect.poll(() => messages).toContain("shellReady");
  await expect.poll(() => host.getState().navigated).toBe(true);
  await expect.poll(() => messages).toEqual(["ready", "loaded", "shellReady", "ready", "loaded"]);
});

it("ignores a sibling's document and accepts the parent's document afterwards", async () => {
  const shell = document.createElement("iframe");
  const messages = observe(shell);
  const index = window.length;
  shell.setAttribute("sandbox", FRAME_SANDBOX);
  shell.src = shellUrl;
  document.body.append(shell);
  await expect.poll(() => messages).toContain("shellReady");

  const payload = (text: string): ShellDocument => ({
    channel: SHELL_CHANNEL,
    type: SHELL_DOCUMENT,
    html: `<script>parent.postMessage("${text}", "*")</script>`,
  });
  const sibling = document.createElement("iframe");
  const replies = observe(sibling);
  sibling.setAttribute("sandbox", FRAME_SANDBOX);
  sibling.srcdoc = `<script>
    addEventListener("message", event => {
      parent.frames[${index}].postMessage(event.data, "*");
      parent.postMessage("sent", "*");
    });
    parent.postMessage("listening", "*");
  </script>`;
  document.body.append(sibling);
  await expect.poll(() => replies).toContain("listening");
  sibling.contentWindow?.postMessage(payload("sibling"), "*");
  await expect.poll(() => replies).toContain("sent");
  shell.contentWindow?.postMessage(payload("parent"), "*");
  await expect.poll(() => messages).toEqual(["shellReady", "parent"]);
});
