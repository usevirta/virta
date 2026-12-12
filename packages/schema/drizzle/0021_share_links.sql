ALTER TABLE "share_links" ADD COLUMN "allow_anonymous" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "share_links" ADD COLUMN "prototype_board" text;--> statement-breakpoint
ALTER TABLE "share_links" ADD COLUMN "prototype_frame" text;