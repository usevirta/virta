import { createServer } from "./server";

createServer().listen(Number(process.env["MCP_PORT"] ?? 3103), "0.0.0.0");
