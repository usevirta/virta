ALTER TABLE "frame_thumbnails" ADD COLUMN "failed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "frame_thumbnails" ADD COLUMN "failure_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "frame_thumbnails" ADD COLUMN "component_doc_ids" uuid[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
CREATE INDEX "frame_thumbnails_object_idx" ON "frame_thumbnails" USING btree ("object_key");--> statement-breakpoint
CREATE INDEX "frame_thumbnails_components_idx" ON "frame_thumbnails" USING gin ("component_doc_ids");