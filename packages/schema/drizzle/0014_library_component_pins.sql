CREATE TABLE "project_library_component_pins" (
	"project_id" uuid NOT NULL,
	"library_id" uuid NOT NULL,
	"component_id" text NOT NULL,
	"version_id" uuid NOT NULL,
	CONSTRAINT "project_library_component_pins_project_id_library_id_component_id_pk" PRIMARY KEY("project_id","library_id","component_id")
);
--> statement-breakpoint
ALTER TABLE "project_library_component_pins" ADD CONSTRAINT "project_library_component_pins_version_id_library_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."library_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_library_component_pins" ADD CONSTRAINT "project_library_component_pins_link_fk" FOREIGN KEY ("project_id","library_id") REFERENCES "public"."project_library_links"("project_id","library_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "project_library_component_pins_version_id_idx" ON "project_library_component_pins" USING btree ("version_id");