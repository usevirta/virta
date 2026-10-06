CREATE TYPE "public"."actor_kind" AS ENUM('user', 'agent');--> statement-breakpoint
CREATE TYPE "public"."doc_kind" AS ENUM('project', 'library', 'page', 'component');--> statement-breakpoint
CREATE TYPE "public"."library_scope" AS ENUM('workspace', 'project');--> statement-breakpoint
CREATE TYPE "public"."project_version_kind" AS ENUM('auto', 'named');--> statement-breakpoint
CREATE TYPE "public"."asset_kind" AS ENUM('image', 'font', 'icon', 'video', 'file', 'script', 'style');--> statement-breakpoint
CREATE TABLE "doc_checkpoints" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"doc_id" uuid NOT NULL,
	"state" "bytea" NOT NULL,
	"upto_update_id" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "doc_updates" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"doc_id" uuid NOT NULL,
	"update" "bytea" NOT NULL,
	"actor_id" uuid,
	"actor_kind" "actor_kind" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "docs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" "doc_kind" NOT NULL,
	"owner_id" uuid NOT NULL,
	"parent_doc_id" uuid,
	"schema_version" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "libraries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scope" "library_scope" NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid,
	"name" text NOT NULL,
	"copied_from_library_id" uuid,
	"copied_from_version_id" uuid,
	"doc_id" uuid NOT NULL,
	CONSTRAINT "libraries_doc_id_unique" UNIQUE("doc_id"),
	CONSTRAINT "libraries_scope_project_check" CHECK (("libraries"."scope" = 'project') = ("libraries"."project_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "library_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"library_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"changelog" text DEFAULT '' NOT NULL,
	"published_by" uuid NOT NULL,
	"published_at" timestamp with time zone DEFAULT now() NOT NULL,
	"doc_checkpoint_id" uuid NOT NULL,
	CONSTRAINT "library_versions_library_id_number_key" UNIQUE("library_id","number")
);
--> statement-breakpoint
CREATE TABLE "project_library_links" (
	"project_id" uuid NOT NULL,
	"library_id" uuid NOT NULL,
	"pinned_version_id" uuid,
	CONSTRAINT "project_library_links_project_id_library_id_pk" PRIMARY KEY("project_id","library_id")
);
--> statement-breakpoint
CREATE TABLE "project_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"checkpoint_id" uuid NOT NULL,
	"kind" "project_version_kind" NOT NULL,
	"name" text,
	"description" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "asset_aliases" (
	"project_id" uuid NOT NULL,
	"alias" text NOT NULL,
	"asset_id" uuid NOT NULL,
	CONSTRAINT "asset_aliases_project_id_alias_pk" PRIMARY KEY("project_id","alias")
);
--> statement-breakpoint
CREATE TABLE "assets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid,
	"library_id" uuid,
	"kind" "asset_kind" NOT NULL,
	"name" text NOT NULL,
	"mime" text NOT NULL,
	"size" bigint NOT NULL,
	"sha256" text NOT NULL,
	"storage_key" text NOT NULL,
	"width" integer,
	"height" integer,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "doc_checkpoints" ADD CONSTRAINT "doc_checkpoints_doc_id_docs_id_fk" FOREIGN KEY ("doc_id") REFERENCES "public"."docs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "doc_updates" ADD CONSTRAINT "doc_updates_doc_id_docs_id_fk" FOREIGN KEY ("doc_id") REFERENCES "public"."docs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "docs" ADD CONSTRAINT "docs_parent_doc_id_docs_id_fk" FOREIGN KEY ("parent_doc_id") REFERENCES "public"."docs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "libraries" ADD CONSTRAINT "libraries_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "libraries" ADD CONSTRAINT "libraries_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "libraries" ADD CONSTRAINT "libraries_copied_from_library_id_libraries_id_fk" FOREIGN KEY ("copied_from_library_id") REFERENCES "public"."libraries"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "libraries" ADD CONSTRAINT "libraries_copied_from_version_id_library_versions_id_fk" FOREIGN KEY ("copied_from_version_id") REFERENCES "public"."library_versions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "libraries" ADD CONSTRAINT "libraries_doc_id_docs_id_fk" FOREIGN KEY ("doc_id") REFERENCES "public"."docs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "library_versions" ADD CONSTRAINT "library_versions_library_id_libraries_id_fk" FOREIGN KEY ("library_id") REFERENCES "public"."libraries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "library_versions" ADD CONSTRAINT "library_versions_published_by_users_id_fk" FOREIGN KEY ("published_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "library_versions" ADD CONSTRAINT "library_versions_doc_checkpoint_id_doc_checkpoints_id_fk" FOREIGN KEY ("doc_checkpoint_id") REFERENCES "public"."doc_checkpoints"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_library_links" ADD CONSTRAINT "project_library_links_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_library_links" ADD CONSTRAINT "project_library_links_library_id_libraries_id_fk" FOREIGN KEY ("library_id") REFERENCES "public"."libraries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_library_links" ADD CONSTRAINT "project_library_links_pinned_version_id_library_versions_id_fk" FOREIGN KEY ("pinned_version_id") REFERENCES "public"."library_versions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_versions" ADD CONSTRAINT "project_versions_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_versions" ADD CONSTRAINT "project_versions_checkpoint_id_doc_checkpoints_id_fk" FOREIGN KEY ("checkpoint_id") REFERENCES "public"."doc_checkpoints"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_versions" ADD CONSTRAINT "project_versions_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_aliases" ADD CONSTRAINT "asset_aliases_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_aliases" ADD CONSTRAINT "asset_aliases_asset_id_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."assets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_library_id_libraries_id_fk" FOREIGN KEY ("library_id") REFERENCES "public"."libraries"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "doc_checkpoints_doc_id_upto_update_id_idx" ON "doc_checkpoints" USING btree ("doc_id","upto_update_id");--> statement-breakpoint
CREATE INDEX "doc_updates_doc_id_id_idx" ON "doc_updates" USING btree ("doc_id","id");--> statement-breakpoint
CREATE INDEX "docs_owner_id_kind_idx" ON "docs" USING btree ("owner_id","kind");--> statement-breakpoint
CREATE INDEX "docs_parent_doc_id_idx" ON "docs" USING btree ("parent_doc_id");--> statement-breakpoint
CREATE UNIQUE INDEX "docs_root_owner_key" ON "docs" USING btree ("owner_id","kind") WHERE "docs"."kind" in ('project', 'library');--> statement-breakpoint
CREATE INDEX "libraries_workspace_id_idx" ON "libraries" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "libraries_project_id_idx" ON "libraries" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "libraries_copied_from_library_id_idx" ON "libraries" USING btree ("copied_from_library_id");--> statement-breakpoint
CREATE INDEX "libraries_copied_from_version_id_idx" ON "libraries" USING btree ("copied_from_version_id");--> statement-breakpoint
CREATE INDEX "library_versions_published_by_idx" ON "library_versions" USING btree ("published_by");--> statement-breakpoint
CREATE INDEX "library_versions_doc_checkpoint_id_idx" ON "library_versions" USING btree ("doc_checkpoint_id");--> statement-breakpoint
CREATE INDEX "project_library_links_library_id_idx" ON "project_library_links" USING btree ("library_id");--> statement-breakpoint
CREATE INDEX "project_library_links_pinned_version_id_idx" ON "project_library_links" USING btree ("pinned_version_id");--> statement-breakpoint
CREATE INDEX "project_versions_project_id_created_at_idx" ON "project_versions" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE INDEX "project_versions_checkpoint_id_idx" ON "project_versions" USING btree ("checkpoint_id");--> statement-breakpoint
CREATE INDEX "project_versions_created_by_idx" ON "project_versions" USING btree ("created_by");--> statement-breakpoint
CREATE INDEX "asset_aliases_asset_id_idx" ON "asset_aliases" USING btree ("asset_id");--> statement-breakpoint
CREATE UNIQUE INDEX "assets_workspace_id_sha256_key" ON "assets" USING btree ("workspace_id","sha256");--> statement-breakpoint
CREATE INDEX "assets_project_id_idx" ON "assets" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "assets_library_id_idx" ON "assets" USING btree ("library_id");--> statement-breakpoint
CREATE INDEX "assets_created_by_idx" ON "assets" USING btree ("created_by");--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_avatar_asset_id_assets_id_fk" FOREIGN KEY ("avatar_asset_id") REFERENCES "public"."assets"("id") ON DELETE set null ON UPDATE no action;