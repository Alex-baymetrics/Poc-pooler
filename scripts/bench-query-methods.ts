// Benchmarks manual SQL (qc-manual) vs Drizzle ORM (qc-drizzle) vs the
// Supabase client / PostgREST (qc-supabase-client), same bench_items table,
// same read/write ops as the direct-vs-pooler PoC.
//
// Usage:
//   deno run --allow-net --allow-env scripts/bench-query-methods.ts
//   deno run --allow-net --allow-env scripts/bench-query-methods.ts --op=write --requests=200 --concurrency=20
//
// Local: `supabase start` + `supabase functions serve --env-file supabase/functions/.env.local`
// Remote: set FUNCTIONS_URL and ANON_KEY env vars before running.

const FUNCTIONS_URL = Deno.env.get("FUNCTIONS_URL") ?? "http://127.0.0.1:58321/functions/v1";
const ANON_KEY = Deno.env.get("ANON_KEY") ??
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0";

function argNum(name: string, fallback: number): number {
  const arg = Deno.args.find((a) => a.startsWith(`--${name}=`));
  return arg ? Number(arg.split("=")[1]) : fallback;
}

const REQUESTS = argNum("requests", 100);
const CONCURRENCY = argNum("concurrency", 10);
// Requests fired (and discarded) per scenario before measuring, so isolate
// boot + first-connection setup don't land in the reported numbers.
const WARMUP = argNum("warmup", 0);
const ONLY = Deno.args.find((a) => a.startsWith("--only="))?.split("=")[1]; // "manual" | "drizzle" | "supabase-client"
const OP = Deno.args.find((a) => a.startsWith("--op="))?.split("=")[1] ?? "read"; // "read" | "write"

interface Sample {
  clientMs: number;
  queryMs: number;
  totalMs: number;
  ok: boolean;
}

async function callOnce(fn: string): Promise<Sample> {
  const url = `${FUNCTIONS_URL}/${fn}?op=${OP}`;
  const t0 = performance.now();
  try {
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${ANON_KEY}` },
    });
    const clientMs = performance.now() - t0;
    if (!res.ok) {
      const text = await res.text();
      if (Deno.env.get("DEBUG")) console.error(`[${res.status}] ${fn}: ${text.slice(0, 200)}`);
      return { clientMs, queryMs: NaN, totalMs: NaN, ok: false };
    }
    const body = await res.json();
    return { clientMs, queryMs: body.queryMs, totalMs: body.totalMs, ok: true };
  } catch (e) {
    if (Deno.env.get("DEBUG")) console.error(`[EXC] ${fn}: ${e}`);
    return { clientMs: performance.now() - t0, queryMs: NaN, totalMs: NaN, ok: false };
  }
}

async function runScenario(fn: string, total: number, concurrency: number): Promise<Sample[]> {
  const samples: Sample[] = [];
  let launched = 0;
  async function worker() {
    while (launched < total) {
      launched++;
      samples.push(await callOnce(fn));
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));
  return samples;
}

function stats(values: number[]) {
  const clean = values.filter((v) => !Number.isNaN(v)).sort((a, b) => a - b);
  if (clean.length === 0) return { min: NaN, avg: NaN, p50: NaN, p95: NaN, p99: NaN, max: NaN };
  const pct = (p: number) => clean[Math.min(clean.length - 1, Math.floor((p / 100) * clean.length))];
  const avg = clean.reduce((a, b) => a + b, 0) / clean.length;
  return { min: clean[0], avg, p50: pct(50), p95: pct(95), p99: pct(99), max: clean[clean.length - 1] };
}

function fmt(n: number) {
  return Number.isNaN(n) ? "n/a" : n.toFixed(2);
}

async function main() {
  console.log(
    `\nBenchmark: ${REQUESTS} requests, concurrency=${CONCURRENCY}, op=${OP}, warmup=${WARMUP}\nTarget: ${FUNCTIONS_URL}\n`,
  );

  let scenarios: { label: string; fn: string; key: string }[] = [
    { key: "manual", label: "manual SQL      (@db/postgres)", fn: "qc-manual" },
    { key: "manual-pgjs", label: "manual SQL      (postgres.js)", fn: "qc-manual-pgjs" },
    { key: "drizzle", label: "drizzle ORM     (postgres.js)", fn: "qc-drizzle" },
    { key: "supabase-client", label: "supabase-client (PostgREST/HTTP)", fn: "qc-supabase-client" },
  ];
  if (ONLY) {
    scenarios = scenarios.filter((s) => ONLY.split(",").includes(s.key));
  }

  const rows: Record<string, { client: ReturnType<typeof stats>; query: ReturnType<typeof stats> }> = {};

  for (const s of scenarios) {
    if (WARMUP > 0) {
      await runScenario(s.fn, WARMUP, Math.min(CONCURRENCY, WARMUP));
    }
    const samples = await runScenario(s.fn, REQUESTS, CONCURRENCY);
    const failed = samples.filter((x) => !x.ok).length;
    rows[s.label] = {
      client: stats(samples.map((x) => x.clientMs)),
      query: stats(samples.map((x) => x.queryMs)),
    };
    if (failed > 0) {
      console.log(`  [warn] ${s.label}: ${failed}/${REQUESTS} requests failed`);
    }
  }

  console.log("Client-observed latency (ms), end-to-end including HTTP round trip:\n");
  console.log(
    "scenario".padEnd(38) + "min".padStart(8) + "avg".padStart(8) + "p50".padStart(8) +
      "p95".padStart(8) + "p99".padStart(8) + "max".padStart(8),
  );
  for (const s of scenarios) {
    const r = rows[s.label].client;
    console.log(
      s.label.padEnd(38) + fmt(r.min).padStart(8) + fmt(r.avg).padStart(8) + fmt(r.p50).padStart(8) +
        fmt(r.p95).padStart(8) + fmt(r.p99).padStart(8) + fmt(r.max).padStart(8),
    );
  }

  console.log("\nServer-observed query latency (ms), excludes HTTP round trip:\n");
  console.log(
    "scenario".padEnd(38) + "min".padStart(8) + "avg".padStart(8) + "p50".padStart(8) +
      "p95".padStart(8) + "p99".padStart(8) + "max".padStart(8),
  );
  for (const s of scenarios) {
    const r = rows[s.label].query;
    console.log(
      s.label.padEnd(38) + fmt(r.min).padStart(8) + fmt(r.avg).padStart(8) + fmt(r.p50).padStart(8) +
        fmt(r.p95).padStart(8) + fmt(r.p99).padStart(8) + fmt(r.max).padStart(8),
    );
  }
  console.log();
}

await main();
