CREATE TABLE "frame_thumbnails" (
	"root_doc_id" uuid NOT NULL,
	"frame_id" text NOT NULL,
	"source_doc_id" uuid NOT NULL,
	"object_key" text,
	"render_error" text,
	CONSTRAINT "frame_thumbnails_root_doc_id_frame_id_pk" PRIMARY KEY("root_doc_id","frame_id")
);
--> statement-breakpoint
ALTER TABLE "frame_thumbnails" ADD CONSTRAINT "frame_thumbnails_root_doc_id_docs_id_fk" FOREIGN KEY ("root_doc_id") REFERENCES "public"."docs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "frame_thumbnails" ADD CONSTRAINT "frame_thumbnails_source_doc_id_docs_id_fk" FOREIGN KEY ("source_doc_id") REFERENCES "public"."docs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "frame_thumbnails_source_idx" ON "frame_thumbnails" USING btree ("source_doc_id");