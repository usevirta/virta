import { createServer as createHttpServer } from "node:http";
import type { Server } from "node:http";

export function createServer(): Server {
  return createHttpServer((req, res) => {
    if (req.url === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ status: "ok" }));
      return;
    }
    res.writeHead(404).end();
  });
}
