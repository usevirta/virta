-- Rows from before this migration keep a null prefix: verification selects by prefix, so they
-- can never authenticate, while the rows and their agent sessions stay for history.
ALTER TABLE "api_tokens" ADD COLUMN "prefix" text;--> statement-breakpoint
ALTER TABLE "api_tokens" ADD COLUMN "created_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "api_tokens" ADD COLUMN "revoked_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "api_tokens_prefix_idx" ON "api_tokens" USING btree ("prefix");--> statement-breakpoint
-- Tokens live only as long as the membership that issued them: whatever removes a member also
-- revokes their tokens in that workspace, in the same transaction, so a later re-invitation
-- does not bring old secrets back.
CREATE FUNCTION "api_tokens_revoke_on_member_removal"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE "api_tokens" SET "revoked_at" = now()
  WHERE "workspace_id" = OLD."workspace_id" AND "user_id" = OLD."user_id" AND "revoked_at" IS NULL;
  RETURN OLD;
END
$$;--> statement-breakpoint
CREATE TRIGGER "api_tokens_revoke_on_member_removal" AFTER DELETE ON "workspace_members"
FOR EACH ROW EXECUTE FUNCTION "api_tokens_revoke_on_member_removal"();
