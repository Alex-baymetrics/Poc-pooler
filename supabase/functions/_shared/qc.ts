// Shared helpers for the "query comparison" PoC: manual SQL vs Drizzle ORM
// vs the Supabase client (PostgREST), all reading/writing the same
// `bench_items` table used by the direct-vs-pooler PoC.

export type Op = "read" | "write";
export type Mode = "manual" | "manual-pgjs" | "drizzle" | "supabase-client";

export interface QcResult {
  mode: Mode;
  op: Op;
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

export function round(n: number): number {
  return Math.round(n * 100) / 100;
}

export function newPayload(): string {
  return `bench-${crypto.randomUUID()}`;
}
