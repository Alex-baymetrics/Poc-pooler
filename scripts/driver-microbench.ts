// Isolates the DRIVER from everything else (no Hono, no edge runtime, no HTTP):
// runs the exact same read and write straight against the pooler with both
// drivers used in POC 2, sequentially, on an already-warm connection.
//
// Exists because qc-manual's write latency sat at a suspiciously constant
// ~46ms across wildly different environments (local Docker on Windows AND
// managed Postgres in sa-east-1), while the same insert via psql takes
// ~1.7ms and via postgres.js takes ~12ms. A cost that stable across
// different disks is not disk — this script confirms where it comes from.
//
// Usage (host, against the local stack):
//   deno run --allow-net --allow-env scripts/driver-microbench.ts
//   deno run --allow-net --allow-env scripts/driver-microbench.ts --iterations=30

import { Pool } from "jsr:@db/postgres@^0";
import postgres from "npm:postgres@^3";

const POOLER_URL = Deno.env.get("DB_URL_POOLER") ??
  "postgresql://postgres.pooler-dev:postgres@127.0.0.1:58329/postgres";

function argNum(name: string, fallback: number): number {
  const a = Deno.args.find((x) => x.startsWith(`--${name}=`));
  return a ? Number(a.split("=")[1]) : fallback;
}

const ITERATIONS = argNum("iterations", 20);

function stats(v: number[]) {
  const s = [...v].sort((a, b) => a - b);
  return {
    min: s[0],
    avg: s.reduce((a, b) => a + b, 0) / s.length,
    p50: s[Math.floor(s.length * 0.5)],
    max: s[s.length - 1],
  };
}

const fmt = (n: number) => n.toFixed(2).padStart(8);

function report(label: string, v: number[]) {
  const r = stats(v);
  console.log(label.padEnd(34) + fmt(r.min) + fmt(r.avg) + fmt(r.p50) + fmt(r.max));
}

async function main() {
  console.log(`\nDriver microbenchmark: ${ITERATIONS} sequential ops, warm connection`);
  console.log(`Target: ${POOLER_URL.replace(/:[^:@]*@/, ":***@")}\n`);
  console.log("op".padEnd(34) + "min".padStart(8) + "avg".padStart(8) + "p50".padStart(8) + "max".padStart(8));

  // --- jsr:@db/postgres (the driver qc-manual uses) ---
  const pool = new Pool(POOLER_URL, 3, true);
  const conn = await pool.connect();
  // warm up: first query on a fresh connection pays one-time setup
  await conn.queryArray("select 1");

  const denoRead: number[] = [];
  const denoWrite: number[] = [];
  for (let i = 0; i < ITERATIONS; i++) {
    let t = performance.now();
    await conn.queryArray("select id, payload, created_at from bench_items order by id desc limit 10");
    denoRead.push(performance.now() - t);

    t = performance.now();
    await conn.queryArray("insert into bench_items (payload) values ($1) returning id", [`micro-deno-${i}`]);
    denoWrite.push(performance.now() - t);
  }
  conn.release();
  await pool.end();

  report("@db/postgres  read", denoRead);
  report("@db/postgres  write", denoWrite);

  // --- postgres.js (the driver qc-drizzle uses, via drizzle) ---
  const sql = postgres(POOLER_URL, { prepare: false, max: 3 });
  await sql`select 1`;

  const pgRead: number[] = [];
  const pgWrite: number[] = [];
  for (let i = 0; i < ITERATIONS; i++) {
    let t = performance.now();
    await sql`select id, payload, created_at from bench_items order by id desc limit 10`;
    pgRead.push(performance.now() - t);

    t = performance.now();
    await sql`insert into bench_items (payload) values (${`micro-pgjs-${i}`}) returning id`;
    pgWrite.push(performance.now() - t);
  }
  await sql.end();

  report("postgres.js   read", pgRead);
  report("postgres.js   write", pgWrite);
  console.log();
}

await main();
