ALTER TABLE "agent_sessions" ALTER COLUMN "token_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_sessions" ADD COLUMN "grant_id" uuid;--> statement-breakpoint
ALTER TABLE "agent_sessions" ADD COLUMN "token_row_id" uuid;--> statement-breakpoint
ALTER TABLE "agent_sessions" ADD COLUMN "secret_hash" text;--> statement-breakpoint
ALTER TABLE "agent_sessions" ADD CONSTRAINT "agent_sessions_grant_id_oauth_grants_id_fk" FOREIGN KEY ("grant_id") REFERENCES "public"."oauth_grants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_sessions" ADD CONSTRAINT "agent_sessions_token_row_id_oauth_tokens_id_fk" FOREIGN KEY ("token_row_id") REFERENCES "public"."oauth_tokens"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_sessions_grant_id_idx" ON "agent_sessions" USING btree ("grant_id");--> statement-breakpoint
CREATE INDEX "agent_sessions_token_row_id_idx" ON "agent_sessions" USING btree ("token_row_id");--> statement-breakpoint
ALTER TABLE "agent_sessions" ADD CONSTRAINT "agent_sessions_one_credential" CHECK (num_nonnulls("agent_sessions"."token_id", "agent_sessions"."grant_id") = 1);