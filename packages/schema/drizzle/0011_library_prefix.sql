ALTER TABLE "libraries" ADD COLUMN "prefix" text;--> statement-breakpoint
ALTER TABLE "libraries" ADD COLUMN "created_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "libraries_workspace_prefix_key" ON "libraries" USING btree ("workspace_id","prefix") WHERE "libraries"."scope" = 'workspace';