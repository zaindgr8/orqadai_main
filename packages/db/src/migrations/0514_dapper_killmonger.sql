CREATE TABLE "company_ai_keys" (
	"company_id" uuid PRIMARY KEY NOT NULL,
	"main_connection_id" uuid,
	"main_grant_id" uuid,
	"backup_connection_id" uuid,
	"backup_grant_id" uuid,
	"main_retried_at" timestamp with time zone,
	"updated_by_user_id" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "company_ai_keys" ADD CONSTRAINT "company_ai_keys_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "company_ai_keys" ADD CONSTRAINT "company_ai_keys_main_connection_id_tool_connections_id_fk" FOREIGN KEY ("main_connection_id") REFERENCES "public"."tool_connections"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "company_ai_keys" ADD CONSTRAINT "company_ai_keys_main_grant_id_connection_grants_id_fk" FOREIGN KEY ("main_grant_id") REFERENCES "public"."connection_grants"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "company_ai_keys" ADD CONSTRAINT "company_ai_keys_backup_connection_id_tool_connections_id_fk" FOREIGN KEY ("backup_connection_id") REFERENCES "public"."tool_connections"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "company_ai_keys" ADD CONSTRAINT "company_ai_keys_backup_grant_id_connection_grants_id_fk" FOREIGN KEY ("backup_grant_id") REFERENCES "public"."connection_grants"("id") ON DELETE set null ON UPDATE no action;