export type Op = "read" | "write";

export interface BenchResult {
  mode: "direct" | "pooler";
  op: Op;
  cold: boolean;
  connectMs: number;
  queryMs: number;
  totalMs: number;
  timestamp: string;
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

export function parseOp(url: URL): Op {
  return url.searchParams.get("op") === "write" ? "write" : "read";
}

// Query executed against a live connection/pool client. Both read and write
// use unnamed/parameterized statements only (no named prepared statements),
// which is what keeps them safe under pgbouncer/Supavisor transaction mode.
export async function runQuery(
  // deno-lint-ignore no-explicit-any
  conn: any,
  op: Op,
): Promise<void> {
  if (op === "read") {
    await conn.queryArray("select id, payload, created_at from bench_items order by id desc limit 10");
  } else {
    await conn.queryArray(
      "insert into bench_items (payload) values ($1) returning id",
      [`bench-${crypto.randomUUID()}`],
    );
  }
}
