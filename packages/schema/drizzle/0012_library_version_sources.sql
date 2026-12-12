CREATE TABLE "library_version_sources" (
	"version_id" uuid NOT NULL,
	"component_id" text NOT NULL,
	"doc_checkpoint_id" uuid NOT NULL,
	CONSTRAINT "library_version_sources_version_id_component_id_pk" PRIMARY KEY("version_id","component_id")
);
--> statement-breakpoint
ALTER TABLE "library_version_sources" ADD CONSTRAINT "library_version_sources_version_id_library_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."library_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "library_version_sources" ADD CONSTRAINT "library_version_sources_doc_checkpoint_id_doc_checkpoints_id_fk" FOREIGN KEY ("doc_checkpoint_id") REFERENCES "public"."doc_checkpoints"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "library_version_sources_doc_checkpoint_id_idx" ON "library_version_sources" USING btree ("doc_checkpoint_id");