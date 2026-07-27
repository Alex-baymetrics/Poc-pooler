import { Client, Pool } from "jsr:@db/postgres@^0";
import { type BenchResult, jsonResponse, parseOp, runQuery } from "../_shared/bench.ts";

const DIRECT_URL = Deno.env.get("DB_URL_DIRECT")!;

// Created once when the isolate boots (module scope), reused across invocations
// while the isolate stays warm — this is the "keep the connection up" pattern.
const pool = new Pool(DIRECT_URL, 3, true);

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
    // Simulates NOT reusing any pool: a brand new physical connection every call.
    const client = new Client(DIRECT_URL);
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
    mode: "direct",
    op,
    cold,
    connectMs: round(connectMs),
    queryMs: round(queryMs),
    totalMs: round(performance.now() - t0),
    timestamp: new Date().toISOString(),
  };
  return jsonResponse(result);
});
