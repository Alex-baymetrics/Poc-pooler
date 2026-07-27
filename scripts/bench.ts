// Benchmarks the db-direct vs db-pooler Edge Functions, each in "warm" (reused
// module-level pool) and "cold" (brand new connection per call) mode.
//
// Usage:
//   deno run --allow-net --allow-env scripts/bench.ts
//   deno run --allow-net --allow-env scripts/bench.ts --requests=200 --concurrency=20
//
// Requires: `supabase start` + `supabase functions serve --env-file supabase/functions/.env.local`

const FUNCTIONS_URL = Deno.env.get("FUNCTIONS_URL") ?? "http://127.0.0.1:58321/functions/v1";
const ANON_KEY = Deno.env.get("ANON_KEY") ??
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0";

function argNum(name: string, fallback: number): number {
  const arg = Deno.args.find((a) => a.startsWith(`--${name}=`));
  return arg ? Number(arg.split("=")[1]) : fallback;
}

const REQUESTS = argNum("requests", 100);
const CONCURRENCY = argNum("concurrency", 10);
const ONLY = Deno.args.find((a) => a.startsWith("--only="))?.split("=")[1]; // "direct-cold" | "direct-warm" | "pooler-cold" | "pooler-warm"
const OP = Deno.args.find((a) => a.startsWith("--op="))?.split("=")[1] ?? "read"; // "read" | "write"

interface Sample {
  clientMs: number;
  connectMs: number;
  queryMs: number;
  totalMs: number;
  ok: boolean;
}

async function callOnce(fn: string, cold: boolean): Promise<Sample> {
  const url = `${FUNCTIONS_URL}/${fn}?op=${OP}${cold ? "&cold=1" : ""}`;
  const t0 = performance.now();
  try {
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${ANON_KEY}` },
    });
    const clientMs = performance.now() - t0;
    if (!res.ok) {
      const text = await res.text();
      if (Deno.env.get("DEBUG")) console.error(`[${res.status}] ${fn} cold=${cold}: ${text.slice(0, 200)}`);
      return { clientMs, connectMs: NaN, queryMs: NaN, totalMs: NaN, ok: false };
    }
    const body = await res.json();
    return {
      clientMs,
      connectMs: body.connectMs,
      queryMs: body.queryMs,
      totalMs: body.totalMs,
      ok: true,
    };
  } catch (e) {
    if (Deno.env.get("DEBUG")) console.error(`[EXC] ${fn} cold=${cold}: ${e}`);
    return { clientMs: performance.now() - t0, connectMs: NaN, queryMs: NaN, totalMs: NaN, ok: false };
  }
}

async function runScenario(fn: string, cold: boolean, total: number, concurrency: number): Promise<Sample[]> {
  const samples: Sample[] = [];
  let launched = 0;
  async function worker() {
    while (launched < total) {
      launched++;
      samples.push(await callOnce(fn, cold));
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
  return {
    min: clean[0],
    avg,
    p50: pct(50),
    p95: pct(95),
    p99: pct(99),
    max: clean[clean.length - 1],
  };
}

function fmt(n: number) {
  return Number.isNaN(n) ? "n/a" : n.toFixed(2);
}

async function main() {
  console.log(
    `\nBenchmark: ${REQUESTS} requests, concurrency=${CONCURRENCY}, op=${OP}\nTarget: ${FUNCTIONS_URL}\n`,
  );

  let scenarios: { label: string; fn: string; cold: boolean; key: string }[] = [
    { key: "direct-warm", label: "direct  / warm (reused pool)", fn: "db-direct", cold: false },
    { key: "direct-cold", label: "direct  / cold (new conn/call)", fn: "db-direct", cold: true },
    { key: "pooler-warm", label: "pooler  / warm (reused pool)", fn: "db-pooler", cold: false },
    { key: "pooler-cold", label: "pooler  / cold (new conn/call)", fn: "db-pooler", cold: true },
  ];
  if (ONLY) {
    scenarios = scenarios.filter((s) => ONLY.split(",").includes(s.key));
  }

  const rows: Record<string, ReturnType<typeof stats>> = {};

  for (const s of scenarios) {
    const samples = await runScenario(s.fn, s.cold, REQUESTS, CONCURRENCY);
    const failed = samples.filter((x) => !x.ok).length;
    rows[s.label] = stats(samples.map((x) => x.clientMs));
    if (failed > 0) {
      console.log(`  [warn] ${s.label}: ${failed}/${REQUESTS} requests failed`);
    }
  }

  console.log("Client-observed latency (ms), end-to-end including HTTP round trip:\n");
  console.log(
    "scenario".padEnd(32) + "min".padStart(8) + "avg".padStart(8) + "p50".padStart(8) +
      "p95".padStart(8) + "p99".padStart(8) + "max".padStart(8),
  );
  for (const s of scenarios) {
    const r = rows[s.label];
    console.log(
      s.label.padEnd(32) + fmt(r.min).padStart(8) + fmt(r.avg).padStart(8) + fmt(r.p50).padStart(8) +
        fmt(r.p95).padStart(8) + fmt(r.p99).padStart(8) + fmt(r.max).padStart(8),
    );
  }
  console.log();
}

await main();
