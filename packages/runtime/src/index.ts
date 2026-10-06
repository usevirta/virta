/**
 * Entry of the runtime bundle, loaded as a classic script in the frame `<head>` before any page
 * content (M1-18). Everything here runs synchronously so storage and error hooks exist before the
 * first page script; work that needs the DOM must wait for `DOMContentLoaded`.
 */
import { createChannel } from "./channel";
import { installErrorReporting } from "./errors";
import { installStorageShim } from "./storage-shim";

const STARTED = Symbol.for("virta.runtime");

function start(win: Window & { [STARTED]?: true }): void {
  if (win[STARTED]) {
    return;
  }
  Object.defineProperty(win, STARTED, { value: true });

  installStorageShim(win);
  const channel = createChannel(win);
  installErrorReporting(win, (body) => channel.post(body));
  channel.on("ping", (message) => {
    if (typeof message.seq === "number") {
      channel.post({ type: "pong", seq: message.seq });
    }
  });
}

start(window);
