ALTER TABLE "export_jobs" ADD COLUMN "git_sync" jsonb;--> statement-breakpoint
ALTER TABLE "git_connections" ADD COLUMN "last_synced_sha" text;