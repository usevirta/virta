import { createServer } from "./server";

const allowedHosts = (process.env["MCP_ALLOWED_HOSTS"] ?? "localhost,127.0.0.1,[::1]")
  .split(",")
  .map((host) => host.trim())
  .filter(Boolean);

createServer({ allowedHosts }).listen(Number(process.env["MCP_PORT"] ?? 3103), "0.0.0.0");
