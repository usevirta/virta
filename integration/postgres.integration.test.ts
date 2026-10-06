import postgres from "postgres";
import { afterAll, describe, expect, it } from "vitest";
import { loadEnv } from "./env";

const env = loadEnv();
const sql = postgres(env["DATABASE_URL"] ?? "", { max: 1 });

describe("postgres", () => {
  afterAll(async () => {
    await sql.end();
  });

  it("answers a trivial query", async () => {
    const rows = await sql`SELECT 1 AS value`;
    expect(rows[0]?.["value"]).toBe(1);
  });

  it("runs major version 16", async () => {
    const rows = await sql`SHOW server_version`;
    expect(String(rows[0]?.["server_version"])).toMatch(/^16\./);
  });
});
