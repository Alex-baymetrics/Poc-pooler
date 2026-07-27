// Ramps concurrency up for one scenario until failures start, to find the
// practical "max requests" ceiling for direct vs pooler, warm vs cold.
//
// Usage:
//   deno run --allow-net --allow-env scripts/find-max.ts --scenario=direct-cold
//   deno run --allow-net --allow-env scripts/find-max.ts --scenario=pooler-cold --levels=10,25,50,75,100,150,200,300

const FUNCTIONS_URL = Deno.env.get("FUNCTIONS_URL") ?? "http://127.0.0.1:58321/functions/v1";
const ANON_KEY = Deno.env.get("ANON_KEY") ??
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0";

function arg(name: string, fallback: string): string {
  const a = Deno.args.find((x) => x.startsWith(`--${name}=`));
  return a ? a.split("=")[1] : fallback;
}

const SCENARIO = arg("scenario", "direct-cold"); // direct-warm|direct-cold|pooler-warm|pooler-cold
const OP = arg("op", "read");
const LEVELS = arg("levels", "10,20,40,60,80,100,120,150,200,300").split(",").map(Number);
const STOP_AFTER_FAILURES = arg("stop-after-failures", "2"); // stop ramping after N consecutive levels with failures

const [target, mode] = SCENARIO.split("-"); // "direct"|"pooler", "warm"|"cold"
const fn = target === "pooler" ? "db-pooler" : "db-direct";
const cold = mode === "cold";

async function callOnce(): Promise<{ ok: boolean; ms: number; status?: number }> {
  const url = `${FUNCTIONS_URL}/${fn}?op=${OP}${cold ? "&cold=1" : ""}`;
  const t0 = performance.now();
  try {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${ANON_KEY}` } });
    const ms = performance.now() - t0;
    if (!res.ok) {
      await res.body?.cancel();
      return { ok: false, ms, status: res.status };
    }
    await res.json();
    return { ok: true, ms };
  } catch {
    return { ok: false, ms: performance.now() - t0 };
  }
}

async function runLevel(n: number): Promise<{ ok: number; fail: number; avgMs: number; maxMs: number }> {
  const results = await Promise.all(Array.from({ length: n }, () => callOnce()));
  const ok = results.filter((r) => r.ok).length;
  const fail = n - ok;
  const times = results.map((r) => r.ms);
  const avgMs = times.reduce((a, b) => a + b, 0) / times.length;
  const maxMs = Math.max(...times);
  return { ok, fail, avgMs, maxMs };
}

async function main() {
  console.log(`\nRamp test: scenario=${SCENARIO} op=${OP}\nTarget: ${FUNCTIONS_URL}/${fn}\n`);
  console.log("concurrency".padEnd(14) + "ok".padStart(8) + "fail".padStart(8) + "avgMs".padStart(10) + "maxMs".padStart(10));

  let consecutiveFailLevels = 0;
  let lastClean = 0;
  let firstBreak: number | null = null;

  for (const n of LEVELS) {
    const r = await runLevel(n);
    console.log(
      String(n).padEnd(14) + String(r.ok).padStart(8) + String(r.fail).padStart(8) +
        r.avgMs.toFixed(1).padStart(10) + r.maxMs.toFixed(1).padStart(10),
    );

    if (r.fail === 0) {
      lastClean = n;
      consecutiveFailLevels = 0;
    } else {
      if (firstBreak === null) firstBreak = n;
      consecutiveFailLevels++;
      if (consecutiveFailLevels >= Number(STOP_AFTER_FAILURES)) {
        console.log(`\n(parando: ${STOP_AFTER_FAILURES} niveis seguidos com falha)`);
        break;
      }
    }
  }

  console.log(`\nÚltimo nível 100% ok: ${lastClean}`);
  console.log(`Primeiro nível com falha: ${firstBreak ?? "nenhum (aguentou tudo)"}\n`);
}

await main();
