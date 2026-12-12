CREATE TABLE "comment_mail" (
	"user_id" uuid NOT NULL,
	"comment_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	CONSTRAINT "comment_mail_user_id_comment_id_pk" PRIMARY KEY("user_id","comment_id")
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "comment_settings" jsonb DEFAULT '{"mentionApp":true,"mentionEmail":true,"replyApp":true,"replyEmail":true,"digest":"daily","hour":8}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "comment_mail" ADD CONSTRAINT "comment_mail_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comment_mail" ADD CONSTRAINT "comment_mail_comment_id_comments_id_fk" FOREIGN KEY ("comment_id") REFERENCES "public"."comments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "comment_mail_due_idx" ON "comment_mail" USING btree ("due_at","user_id");