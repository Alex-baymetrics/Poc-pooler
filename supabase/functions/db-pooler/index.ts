import { Client, Pool } from "jsr:@db/postgres@^0";
import { type BenchResult, jsonResponse, parseOp, runQuery } from "../_shared/bench.ts";

const POOLER_URL = Deno.env.get("DB_URL_POOLER")!;

// Created once when the isolate boots (module scope), reused across invocations
// while the isolate stays warm. Each connection acquired from this pool is itself
// a client of the pgbouncer/Supavisor pooler running in front of Postgres.
const pool = new Pool(POOLER_URL, 3, true);

function round(n: number) {
  return Math.round(n * 100) / 100;
}

Deno.serve(async (req) => {
  const url = new URL(req.url);
  const cold = url.searchParams.get("cold") === "1";
  const op = parseOp(url);
  const t0 = performance.now();

  let connectMs: number;
  let queryMs: number;

  if (cold) {
    // Simulates NOT reusing any local pool: a brand new pooler-side connection every call.
    const client = new Client(POOLER_URL);
    const c0 = performance.now();
    await client.connect();
    connectMs = performance.now() - c0;

    const q0 = performance.now();
    await runQuery(client, op);
    queryMs = performance.now() - q0;

    await client.end();
  } else {
    const c0 = performance.now();
    const connection = await pool.connect();
    connectMs = performance.now() - c0;
    try {
      const q0 = performance.now();
      await runQuery(connection, op);
      queryMs = performance.now() - q0;
    } finally {
      connection.release();
    }
  }

  const result: BenchResult = {
    mode: "pooler",
    op,
    cold,
    connectMs: round(connectMs),
    queryMs: round(queryMs),
    totalMs: round(performance.now() - t0),
    timestamp: new Date().toISOString(),
  };
  return jsonResponse(result);
});
