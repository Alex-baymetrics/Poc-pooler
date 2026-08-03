// "Manual query" scenario: hand-written, parameterized SQL against Postgres
// through the pooler (Supavisor), using the same minimal driver and warm-pool
// pattern as db-pooler in the direct-vs-pooler PoC. Routed through Hono just
// to show the framework in the mix, per the ask — the routing itself is a
// single endpoint so it doesn't affect the numbers.
import { Hono } from "jsr:@hono/hono@^4";
import { Pool } from "jsr:@db/postgres@^0";
import { jsonResponse, newPayload, parseOp, round, type QcResult } from "../_shared/qc.ts";

const POOLER_URL = Deno.env.get("DB_URL_POOLER")!;

// Created once at module scope, reused across warm invocations — same
// "warm" pattern established as best practice in the direct-vs-pooler PoC.
const pool = new Pool(POOLER_URL, 3, true);

const app = new Hono();

app.get("/qc-manual", async (c) => {
  const op = parseOp(new URL(c.req.url));
  const t0 = performance.now();

  const diag = new URL(c.req.url).searchParams.get("diag");

  const connection = await pool.connect();
  try {
    const q0 = performance.now();
    if (diag === "read-param") {
      // read, but WITH a bound parameter
      await connection.queryArray(
        "select id, payload, created_at from bench_items where id > $1 order by id desc limit 10",
        [0],
      );
    } else if (diag === "write-noparam") {
      // write, but WITHOUT any bound parameter (value inlined)
      await connection.queryArray(
        `insert into bench_items (payload) values ('${newPayload()}') returning id`,
      );
    } else if (op === "read") {
      await connection.queryArray(
        "select id, payload, created_at from bench_items order by id desc limit 10",
      );
    } else {
      await connection.queryArray(
        "insert into bench_items (payload) values ($1) returning id",
        [newPayload()],
      );
    }
    const queryMs = performance.now() - q0;

    const result: QcResult = {
      mode: "manual",
      op,
      queryMs: round(queryMs),
      totalMs: round(performance.now() - t0),
      timestamp: new Date().toISOString(),
    };
    return jsonResponse(result);
  } finally {
    connection.release();
  }
});

// Without this, a failure comes back as Hono's generic "Internal Server
// Error" with no body — which is exactly what made the first remote attempt
// undiagnosable (see README, POC 2 / "Por que não tem número remoto aqui").
app.onError((err, c) => {
  console.error(`[qc-manual] ${err.name}: ${err.message}`);
  return jsonResponse({ mode: "manual", error: `${err.name}: ${err.message}` }, 500);
});

Deno.serve(app.fetch);
