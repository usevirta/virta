import { appCsp } from "../packages/render/src/csp";
import { frameShellUrl } from "../packages/render/src/frame-shell";

/** Print the nginx header value for the public origin baked into the web bundle. */
const origin = process.env.VITE_RENDER_ORIGIN_URL?.trim() || null;
process.stdout.write(appCsp(frameShellUrl(origin)));
