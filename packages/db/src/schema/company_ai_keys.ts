import { pgTable, uuid, text, timestamp } from "drizzle-orm/pg-core";
import { companies } from "./companies.js";
import { connectionGrants, toolConnections } from "./tool_access.js";

/**
 * A company's main and backup AI keys. "Apply main key everywhere" points
 * agents at the main key; runs on the main key move to the backup while
 * recent runs show the main key failing (see company-ai-keys service).
 */
export const companyAiKeys = pgTable("company_ai_keys", {
  companyId: uuid("company_id").primaryKey().references(() => companies.id, { onDelete: "cascade" }),
  mainConnectionId: uuid("main_connection_id").references(() => toolConnections.id, { onDelete: "set null" }),
  mainGrantId: uuid("main_grant_id").references(() => connectionGrants.id, { onDelete: "set null" }),
  backupConnectionId: uuid("backup_connection_id").references(() => toolConnections.id, { onDelete: "set null" }),
  backupGrantId: uuid("backup_grant_id").references(() => connectionGrants.id, { onDelete: "set null" }),
  /** Failures recorded on the main key before this time no longer move runs to the backup. */
  mainRetriedAt: timestamp("main_retried_at", { withTimezone: true }),
  updatedByUserId: text("updated_by_user_id"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
