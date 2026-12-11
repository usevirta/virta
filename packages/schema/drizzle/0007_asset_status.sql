CREATE TYPE "public"."asset_status" AS ENUM('pending', 'ready', 'rejected');--> statement-breakpoint
ALTER TABLE "assets" ADD COLUMN "status" "asset_status" DEFAULT 'ready' NOT NULL;--> statement-breakpoint
-- Fail closed: a row that becomes an SVG (insert, copy, mime change) always starts pending,
-- whoever writes it (an API instance older than this migration omits the column and would
-- otherwise get the `ready` default). A row that stops being an SVG is `ready`, like every other
-- type on confirmation: served with its new type and nosniff, its bytes are not rendered as SVG.
-- The worker moves an SVG on with an UPDATE that leaves the mime alone.
CREATE FUNCTION "assets_svg_status"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' OR OLD."mime" IS DISTINCT FROM NEW."mime" THEN
    IF NEW."mime" = 'image/svg+xml' THEN
      NEW."status" := 'pending';
    ELSIF TG_OP = 'UPDATE' AND OLD."mime" = 'image/svg+xml' THEN
      NEW."status" := 'ready';
    END IF;
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER "assets_svg_status" BEFORE INSERT OR UPDATE OF "mime" ON "assets"
  FOR EACH ROW EXECUTE FUNCTION "assets_svg_status"();--> statement-breakpoint
-- Every row that became a pending SVG gets its sanitization job in the same transaction, on any
-- write path; the API records the same entry idempotently.
CREATE FUNCTION "assets_svg_sanitize_job"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."mime" = 'image/svg+xml' AND NEW."status" = 'pending'
    AND (TG_OP = 'INSERT' OR OLD."mime" IS DISTINCT FROM NEW."mime") THEN
    INSERT INTO "asset_job_outbox" ("asset_id", "queue") VALUES (NEW."id", 'asset-sanitize-svg')
      ON CONFLICT ("asset_id", "queue") DO UPDATE SET "dispatched_at" = NULL, "created_at" = now();
  END IF;
  RETURN NULL;
END
$$;--> statement-breakpoint
CREATE TRIGGER "assets_svg_sanitize_job" AFTER INSERT OR UPDATE OF "mime" ON "assets"
  FOR EACH ROW EXECUTE FUNCTION "assets_svg_sanitize_job"();--> statement-breakpoint
-- SVGs confirmed before sanitization existed are held back until the worker has sanitized them,
-- and get a sanitization job again: an earlier one may be gone from the queue.
UPDATE "assets" SET "status" = 'pending' WHERE "mime" = 'image/svg+xml';--> statement-breakpoint
INSERT INTO "asset_job_outbox" ("asset_id", "queue")
  SELECT "id", 'asset-sanitize-svg' FROM "assets" WHERE "mime" = 'image/svg+xml'
  ON CONFLICT ("asset_id", "queue") DO UPDATE SET "dispatched_at" = NULL, "created_at" = now();
