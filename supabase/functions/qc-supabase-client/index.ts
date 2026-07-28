// "Supabase client" scenario: no manual SQL and no direct Postgres
// connection at all — goes through the Supabase JS client, which talks to
// PostgREST (the auto-generated REST API) over HTTP instead of the wire
// protocol. Uses the service role so it doesn't depend on RLS/grants being
// set up on bench_items (SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY are
// injected automatically into every Edge Function, local and remote).
import { Hono } from "jsr:@hono/hono@^4";
import { createClient } from "npm:@supabase/supabase-js@^2";
import { jsonResponse, newPayload, parseOp, round, type QcResult } from "../_shared/qc.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

const supabase = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
});

const app = new Hono();

app.get("/qc-supabase-client", async (c) => {
  const op = parseOp(new URL(c.req.url));
  const t0 = performance.now();

  const q0 = performance.now();
  if (op === "read") {
    const { error } = await supabase
      .from("bench_items")
      .select("id, payload, created_at")
      .order("id", { ascending: false })
      .limit(10);
    if (error) return jsonResponse({ error: error.message }, 500);
  } else {
    const { error } = await supabase
      .from("bench_items")
      .insert({ payload: newPayload() })
      .select("id");
    if (error) return jsonResponse({ error: error.message }, 500);
  }
  const queryMs = performance.now() - q0;

  const result: QcResult = {
    mode: "supabase-client",
    op,
    queryMs: round(queryMs),
    totalMs: round(performance.now() - t0),
    timestamp: new Date().toISOString(),
  };
  return jsonResponse(result);
});

Deno.serve(app.fetch);
