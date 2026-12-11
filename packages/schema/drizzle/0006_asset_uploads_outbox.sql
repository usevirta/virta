CREATE TABLE "asset_job_outbox" (
	"asset_id" uuid NOT NULL,
	"queue" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"dispatched_at" timestamp with time zone,
	CONSTRAINT "asset_job_outbox_asset_id_queue_pk" PRIMARY KEY("asset_id","queue")
);
--> statement-breakpoint
CREATE TABLE "asset_uploads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid,
	"library_id" uuid,
	"kind" "asset_kind" NOT NULL,
	"name" text NOT NULL,
	"mime" text NOT NULL,
	"size" bigint NOT NULL,
	"sha256" text NOT NULL,
	"staging_key" text,
	"source_asset_id" uuid,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "asset_uploads_owner_check" CHECK (("asset_uploads"."project_id" is null) <> ("asset_uploads"."library_id" is null))
);
--> statement-breakpoint
ALTER TABLE "assets" ADD COLUMN "upload_id" uuid;--> statement-breakpoint
ALTER TABLE "asset_job_outbox" ADD CONSTRAINT "asset_job_outbox_asset_id_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."assets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_uploads" ADD CONSTRAINT "asset_uploads_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_uploads" ADD CONSTRAINT "asset_uploads_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_uploads" ADD CONSTRAINT "asset_uploads_library_id_libraries_id_fk" FOREIGN KEY ("library_id") REFERENCES "public"."libraries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_uploads" ADD CONSTRAINT "asset_uploads_source_asset_id_assets_id_fk" FOREIGN KEY ("source_asset_id") REFERENCES "public"."assets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_uploads" ADD CONSTRAINT "asset_uploads_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "asset_job_outbox_pending_idx" ON "asset_job_outbox" USING btree ("created_at") WHERE "asset_job_outbox"."dispatched_at" is null;--> statement-breakpoint
CREATE INDEX "asset_uploads_workspace_id_idx" ON "asset_uploads" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "asset_uploads_project_id_idx" ON "asset_uploads" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "asset_uploads_library_id_idx" ON "asset_uploads" USING btree ("library_id");--> statement-breakpoint
CREATE INDEX "asset_uploads_source_asset_id_idx" ON "asset_uploads" USING btree ("source_asset_id");--> statement-breakpoint
CREATE INDEX "asset_uploads_created_by_idx" ON "asset_uploads" USING btree ("created_by");--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_upload_id_asset_uploads_id_fk" FOREIGN KEY ("upload_id") REFERENCES "public"."asset_uploads"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_upload_id_unique" UNIQUE("upload_id");