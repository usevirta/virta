import { createServer } from "./server";

createServer().listen(Number(process.env["COLLAB_PORT"] ?? 3102), "0.0.0.0");
