CREATE TABLE "project_version_sources" (
	"version_id" uuid NOT NULL,
	"doc_id" uuid NOT NULL,
	"checkpoint_id" uuid NOT NULL,
	CONSTRAINT "project_version_sources_version_id_doc_id_pk" PRIMARY KEY("version_id","doc_id")
);
--> statement-breakpoint
ALTER TABLE "project_version_sources" ADD CONSTRAINT "project_version_sources_version_id_project_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."project_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_version_sources" ADD CONSTRAINT "project_version_sources_checkpoint_id_doc_checkpoints_id_fk" FOREIGN KEY ("checkpoint_id") REFERENCES "public"."doc_checkpoints"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "project_version_sources_checkpoint_id_idx" ON "project_version_sources" USING btree ("checkpoint_id");