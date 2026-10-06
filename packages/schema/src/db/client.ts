import { resolve } from "node:path";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";
import * as schema from "./schema";

export type Db = NodePgDatabase<typeof schema> & { $client: Pool };

export const migrationsFolder = resolve(import.meta.dirname, "../../drizzle");

export type DbOptions = {
  /**
   * Error of an idle pooled connection, e.g. one terminated by the server (restart, failover,
   * `DROP DATABASE ... WITH (FORCE)`). The pool has already discarded the connection and opens a
   * new one on demand; defaults to a warning on stderr.
   */
  onIdleError?: (error: Error) => void;
};

function logIdleError(error: Error): void {
  process.stderr.write(
    `${JSON.stringify({ level: "warn", time: new Date().toISOString(), message: "Idle database connection error", error: error.message })}\n`,
  );
}

export function createDb(url: string, options: DbOptions = {}): Db {
  const pool = new Pool({ connectionString: url });
  // Without a listener, the pool re-emits an idle connection error as an uncaught exception.
  pool.on("error", options.onIdleError ?? logIdleError);
  return drizzle(pool, { schema });
}

export async function migrateDb(db: Db): Promise<void> {
  await migrate(db, { migrationsFolder });
}
