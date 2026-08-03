// "Manual SQL, fair baseline" scenario.
//
// Exists because qc-manual (jsr:@db/postgres) turned out to pay a flat ~45ms
// penalty on ANY query with a bound parameter inside the Supabase edge
// runtime — see the "armadilha do driver" section in the README. That penalty
// is a driver/transport artifact, not a property of hand-written SQL, so
// comparing qc-manual against qc-drizzle was really comparing two drivers.
//
// This function writes the SAME raw SQL by hand, but on postgres.js — the
// exact driver qc-drizzle uses underneath. qc-manual-pgjs vs qc-drizzle
// therefore isolates ONLY the cost of the ORM query builder, and
// qc-manual-pgjs vs qc-supabase-client answers the real question:
// hand-written SQL over a Postgres connection vs the Supabase client.
import { Hono } from "jsr:@hono/hono@^4";
import postgres from "npm:postgres@^3";
import { jsonResponse, newPayload, parseOp, round, type QcResult } from "../_shared/qc.ts";

const POOLER_URL = Deno.env.get("DB_URL_POOLER")!;

// Same options as qc-drizzle so the two are directly comparable.
// `prepare: false` is required under transaction pool mode.
const sql = postgres(POOLER_URL, { prepare: false, max: 3 });

const app = new Hono();

app.get("/qc-manual-pgjs", async (c) => {
  const op = parseOp(new URL(c.req.url));
  const t0 = performance.now();

  const q0 = performance.now();
  if (op === "read") {
    await sql`select id, payload, created_at from bench_items order by id desc limit 10`;
  } else {
    await sql`insert into bench_items (payload) values (${newPayload()}) returning id`;
  }
  const queryMs = performance.now() - q0;

  const result: QcResult = {
    mode: "manual-pgjs",
    op,
    queryMs: round(queryMs),
    totalMs: round(performance.now() - t0),
    timestamp: new Date().toISOString(),
  };
  return jsonResponse(result);
});

// See qc-manual: surfaces the driver's real message so a remote 500 is
// diagnosable instead of an opaque "Internal Server Error".
app.onError((err, c) => {
  console.error(`[qc-manual-pgjs] ${err.name}: ${err.message}`);
  return jsonResponse({ mode: "manual-pgjs", error: `${err.name}: ${err.message}` }, 500);
});

Deno.serve(app.fetch);
