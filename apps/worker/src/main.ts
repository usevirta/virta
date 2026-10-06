import { createServer } from "./server";

createServer().listen(Number(process.env["WORKER_PORT"] ?? 3104), "0.0.0.0");
