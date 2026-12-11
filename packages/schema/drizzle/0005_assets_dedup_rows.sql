DROP INDEX "assets_workspace_id_sha256_key";--> statement-breakpoint
CREATE INDEX "assets_workspace_id_sha256_idx" ON "assets" USING btree ("workspace_id","sha256");