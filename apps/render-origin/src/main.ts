import { createServer } from "./server";

createServer().listen(Number(process.env["RENDER_ORIGIN_PORT"] ?? 3105), "0.0.0.0");
