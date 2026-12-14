import { PROTOCOL_CHANNEL, PROTOCOL_VERSION } from "@virta/runtime/protocol";
import { expect, it, vi } from "vitest";
import { createFrameHost } from "./FrameHost";

it("saves a frame download with a sanitized name and drops a second request within a second", async () => {
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  const iframe = document.createElement("iframe");
  document.body.append(iframe);
  const name = "  /ca\\rd\u0000\n.png  ";
  const host = createFrameHost({
    iframe,
    compose: () => `<!doctype html><script>
      const base = { channel: "${PROTOCOL_CHANNEL}", v: ${PROTOCOL_VERSION} };
      onmessage = ({ data }) => {
        if (data.type !== "init") return;
        const frameId = data.frameId;
        for (const name of [${JSON.stringify(name)}, "second.png"]) {
          const bytes = new Uint8Array([0, 1, 255]).buffer;
          parent.postMessage({ ...base, frameId, type: "download", name, mime: "image/png", data: bytes }, "*", [bytes]);
        }
        parent.postMessage({ ...base, frameId, type: "size", width: 100, height: 123 }, "*");
      };
      parent.postMessage({ ...base, type: "ready", frameId: null }, "*");
    </script>`,
  });
  try {
    host.update({ source: { html: "", css: "", managedCss: "", js: "" } });
    // The size arrives after both requests, including the one the host must drop.
    await expect.poll(() => host.getState().height).toBe(123);
    expect(click).toHaveBeenCalledTimes(1);
    const link = click.mock.contexts[0] as HTMLAnchorElement;
    expect(link.download).toBe("card.png");
    expect(link.isConnected).toBe(false);
    const blob = await (await fetch(link.href)).blob();
    expect(blob.type).toBe("image/png");
    expect([...new Uint8Array(await blob.arrayBuffer())]).toEqual([0, 1, 255]);
  } finally {
    host.dispose();
    iframe.remove();
    click.mockRestore();
  }
});
