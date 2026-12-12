CREATE TABLE "git_imports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"created_by" uuid NOT NULL,
	"source" jsonb NOT NULL,
	"installation_ref" text,
	"disconnected" boolean DEFAULT false NOT NULL,
	"published_source" jsonb,
	"import_id" text NOT NULL,
	"esm_id" text NOT NULL,
	"css_id" text NOT NULL,
	"run_id" uuid NOT NULL,
	"status" "export_job_status" DEFAULT 'queued' NOT NULL,
	"log" text DEFAULT '' NOT NULL,
	"commit" text,
	"esm_asset_id" uuid,
	"css_asset_id" uuid
);
--> statement-breakpoint
ALTER TABLE "git_imports" ADD CONSTRAINT "git_imports_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_imports" ADD CONSTRAINT "git_imports_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "git_imports_project_idx" ON "git_imports" USING btree ("project_id");