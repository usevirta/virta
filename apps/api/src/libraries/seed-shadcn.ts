import "reflect-metadata";
import { LibraryPrefix } from "@virta/schema";
import { createDb } from "@virta/schema/db";
import { z } from "zod";
import { AuditService } from "../audit/audit.service";
import { LibrariesService } from "./libraries.service";
import { seedShadcn } from "./shadcn";

const args = process.argv.slice(2);
const [workspaceId, userId, prefix] = z
  .tuple([z.uuid(), z.uuid(), LibraryPrefix.optional()])
  .parse(args.filter((arg) => arg !== "--skip-existing"));
const db = createDb(z.string().min(1).parse(process.env["DATABASE_URL"]));
try {
  const service = new LibrariesService(db, new AuditService(db));
  const result = await seedShadcn(
    service,
    workspaceId,
    userId,
    prefix,
    args.includes("--skip-existing"),
  );
  process.stdout.write(JSON.stringify(result) + "\n");
} finally {
  await db.$client.end();
}
