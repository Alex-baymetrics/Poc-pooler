// Drizzle table definition mirroring supabase/migrations/20260727170233_create_bench_items.sql
import { bigserial, pgTable, text, timestamp } from "npm:drizzle-orm@^0.36/pg-core";

export const benchItems = pgTable("bench_items", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  payload: text("payload").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
