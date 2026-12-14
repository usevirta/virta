import { NESTED_FRAME_SOURCES, normalizeRenderOrigin } from "@virta/render/csp";

export const FRAME_SHELL_PATH = "/frame-shell";

/** The only URL the editor admits for a frame. A missing render origin leaves srcdoc only. */
export function frameShellUrl(renderOrigin: string | null): string | null {
  return renderOrigin === null ? null : normalizeRenderOrigin(renderOrigin) + FRAME_SHELL_PATH;
}

/**
 * The shell and the document written into it share this response policy. Leave script and
 * resource sources to the composed meta policy: a default-src here would also constrain the
 * bootstrap and the page. Repeat the iframe sandbox even when another site embeds the shell.
 */
export function frameShellCsp(frameAncestors: readonly string[] = []): string {
  return [
    "sandbox allow-scripts allow-forms",
    `frame-src ${NESTED_FRAME_SOURCES}`,
    `child-src ${NESTED_FRAME_SOURCES}`,
    "worker-src 'none'",
    ...(frameAncestors.length
      ? [`frame-ancestors ${frameAncestors.map(normalizeRenderOrigin).join(" ")}`]
      : []),
  ].join("; ");
}

export const SHELL_CHANNEL = "virta-shell";
export const SHELL_READY = "shellReady";
export const SHELL_DOCUMENT = "document";

export type ShellReady = { channel: typeof SHELL_CHANNEL; type: typeof SHELL_READY };
export type ShellDocument = {
  channel: typeof SHELL_CHANNEL;
  type: typeof SHELL_DOCUMENT;
  html: string;
};

function isShellMessage(value: unknown): value is { channel: typeof SHELL_CHANNEL; type: unknown } {
  return (
    typeof value === "object" &&
    value !== null &&
    "channel" in value &&
    value.channel === SHELL_CHANNEL &&
    "type" in value
  );
}

export function isShellReady(value: unknown): value is ShellReady {
  return isShellMessage(value) && value.type === SHELL_READY;
}

export function isShellDocument(value: unknown): value is ShellDocument {
  return (
    isShellMessage(value) &&
    value.type === SHELL_DOCUMENT &&
    "html" in value &&
    typeof value.html === "string"
  );
}

/**
 * Wait for the shell's own load before inviting the parent to replace the document. Only the
 * direct parent may supply HTML, once. Remove the listener before running any supplied code.
 * The frame stays the editor's direct child, so the runtime still talks to window.parent.
 */
export const FRAME_SHELL_HTML = `<!doctype html>
<meta charset="utf-8">
<script>
window.addEventListener("load", () => {
  if (parent === window) return;
  const channel = "${SHELL_CHANNEL}";
  function receive(event) {
    const data = event.data;
    if (event.source !== parent || data?.channel !== channel ||
        data.type !== "${SHELL_DOCUMENT}" || typeof data.html !== "string") return;
    window.removeEventListener("message", receive);
    document.open();
    document.write(data.html);
    document.close();
  }
  window.addEventListener("message", receive);
  parent.postMessage({ channel, type: "${SHELL_READY}" }, "*");
}, { once: true });
</script>`;
