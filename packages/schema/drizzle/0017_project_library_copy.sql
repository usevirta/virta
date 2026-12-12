CREATE TABLE "project_asset_references" (
	"project_id" uuid NOT NULL,
	"asset_id" uuid NOT NULL,
	CONSTRAINT "project_asset_references_project_id_asset_id_pk" PRIMARY KEY("project_id","asset_id")
);
--> statement-breakpoint
ALTER TABLE "libraries" DROP CONSTRAINT "libraries_doc_id_unique";--> statement-breakpoint
DROP INDEX "libraries_workspace_prefix_key";--> statement-breakpoint
ALTER TABLE "project_asset_references" ADD CONSTRAINT "project_asset_references_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_asset_references" ADD CONSTRAINT "project_asset_references_asset_id_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."assets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "project_asset_references_asset_idx" ON "project_asset_references" USING btree ("asset_id");--> statement-breakpoint
CREATE UNIQUE INDEX "libraries_workspace_doc_key" ON "libraries" USING btree ("doc_id") WHERE "libraries"."scope" = 'workspace';--> statement-breakpoint
CREATE UNIQUE INDEX "libraries_workspace_prefix_key" ON "libraries" USING btree ("workspace_id","prefix");