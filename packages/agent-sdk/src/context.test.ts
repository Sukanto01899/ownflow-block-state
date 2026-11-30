import { describe, expect, it } from "vitest";
import { createContext, DEFAULT_LIMITS, findSdkError, LimitError, PermissionError, TimeoutError, type Backend, type Op, type Permissions } from "./index.js";

/** What the agent sees when viem wraps our error: the SDK error underneath. */
const sdkError = async (p: Promise<unknown>) => findSdkError(await p.then(() => undefined, (e) => e));

const perms = (over: Partial<Permissions> = {}): Permissions => ({ rpc: [], fetch: [], llm: false, ...over });

/** A backend that records every op and answers from a small script. */
function recorder(answer: (op: Op) => unknown = () => null) {
  const ops: Op[] = [];
  const backend: Backend = { call: async (op) => (ops.push(op), answer(op)) };
  return { ops, backend };
}
const ctxOf = (permissions: Permissions, backend: Backend, extra: Record<string, unknown> = {}) => createContext({ permissions, backend, options: { a: 1 }, resources: { notes: "n" }, ...extra });

describe("ctx.rpc", () => {
  it("is refused for a chain the agent did not declare, before the backend is asked", () => {
    const { backend, ops } = recorder();
    expect(() => ctxOf(perms(), backend).rpc(8453)).toThrow(PermissionError);
    expect(() => ctxOf(perms({ rpc: [8453] }), backend).rpc(1)).toThrow(/did not declare chain 1/);
    expect(ops).toHaveLength(0);
  });

  it("is a real viem client: its reads become JSON-RPC ops for the declared chain", async () => {
    const { backend, ops } = recorder((op) => (op.op === "rpc.request" && op.method === "eth_blockNumber" ? "0x1e8480" : op.op === "rpc.request" && op.method === "eth_getBalance" ? "0xde0b6b3a7640000" : null));
    const client = ctxOf(perms({ rpc: [8453] }), backend).rpc(8453);
    expect(await client.getBlockNumber()).toBe(2_000_000n);
    expect(await client.getBalance({ address: "0x0000000000000000000000000000000000000001" })).toBe(10n ** 18n);
    expect(ops.map((o) => (o.op === "rpc.request" ? [o.chainId, o.method] : null))).toEqual([[8453, "eth_blockNumber"], [8453, "eth_getBalance"]]);
    expect(ctxOf(perms({ rpc: [8453] }), backend).rpc(8453)).toBeDefined();
  });

  it("carries READS only: a transaction, a signature or an admin method is refused, even through the raw request", async () => {
    const { backend, ops } = recorder();
    const client = ctxOf(perms({ rpc: [8453] }), backend).rpc(8453);
    for (const method of ["eth_sendRawTransaction", "eth_sendTransaction", "personal_sign", "eth_signTypedData_v4", "debug_traceCall", "admin_peers", "eth_accounts", "wallet_switchEthereumChain"]) {
      expect(await sdkError((client as unknown as { request(a: { method: string; params: unknown[] }): Promise<unknown> }).request({ method, params: [] })), method).toBeInstanceOf(PermissionError);
    }
    expect(ops).toHaveLength(0);
  });
});

describe("ctx.fetch", () => {
  const page = { status: 200, finalUrl: "https://api.example.com/x", contentType: "application/json", text: "{}", truncated: false };

  it("calls only https and only the declared hosts (and their subdomains)", async () => {
    const { backend, ops } = recorder(() => page);
    const ctx = ctxOf(perms({ fetch: ["api.example.com"] }), backend);
    expect(await ctx.fetch("https://api.example.com/x")).toEqual(page);
    await ctx.fetch("https://v2.api.example.com/y", { accept: "json" });
    expect(ops.map((o) => (o.op === "fetch" ? [o.url, o.accept] : null))).toEqual([["https://api.example.com/x", "text"], ["https://v2.api.example.com/y", "json"]]);
    for (const bad of ["http://api.example.com/x", "https://evil.com/x", "https://example.com/x", "https://notapi.example.com.evil.com/", "ftp://api.example.com", "api.example.com/x", "javascript:alert(1)"]) {
      await expect(ctx.fetch(bad), bad).rejects.toThrow(PermissionError);
    }
    expect(ops).toHaveLength(2);
  });

  it("an agent that declared no host cannot fetch at all, and 'any-public' lets it fetch any https page", async () => {
    const { backend, ops } = recorder(() => page);
    await expect(ctxOf(perms(), backend).fetch("https://api.example.com")).rejects.toThrow(/did not declare any host/);
    await ctxOf(perms({ fetch: "any-public" }), backend).fetch("https://anything.example.org/p");
    expect(ops).toHaveLength(1);
  });
});

describe("ctx.llm", () => {
  it("is refused without the permission, and capped by the declared input size", async () => {
    const answer = { text: "ok", inputTokens: 5, outputTokens: 2, droppedSentences: 0, model: "m" };
    const { backend, ops } = recorder(() => answer);
    await expect(ctxOf(perms(), backend).llm.complete({ user: "hi" })).rejects.toThrow(/did not declare permissions.llm/);
    const ctx = ctxOf(perms({ llm: { maxInputChars: 100 } }), backend);
    expect(await ctx.llm.complete({ system: "be brief", user: "hello", maxOutputTokens: 50 })).toEqual(answer);
    expect(ops).toEqual([{ op: "llm.complete", system: "be brief", user: "hello", maxOutputTokens: 50 }]);
    await expect(ctx.llm.complete({ user: "x".repeat(101) })).rejects.toThrow(LimitError);
    expect(ops).toHaveLength(1);
  });
});

describe("ctx.cache, ctx.log, ctx.now, ctx.options, ctx.resources", () => {
  it("passes JSON values and keys of a sane size, clamps the TTL, and refuses what is not JSON", async () => {
    const { backend, ops } = recorder();
    const ctx = ctxOf(perms(), backend);
    await ctx.cache.set("k", { a: [1, "x"] }, 0);
    await ctx.cache.set("k2", 1, 10 ** 9);
    await ctx.cache.get("k");
    expect(ops).toEqual([
      { op: "cache.set", key: "k", value: { a: [1, "x"] }, ttlSeconds: 1 },
      { op: "cache.set", key: "k2", value: 1, ttlSeconds: 86_400 },
      { op: "cache.get", key: "k" },
    ]);
    await expect(ctx.cache.set("", 1)).rejects.toThrow(LimitError);
    await expect(ctx.cache.get("x".repeat(201))).rejects.toThrow(LimitError);
    await expect(ctx.cache.set("big", "x".repeat(65_000))).rejects.toThrow(LimitError);
    await expect(ctx.cache.set("n", { v: 10n } as never)).rejects.toThrow(); // a bigint is not JSON
  });

  it("logs are bounded and best effort (a failing backend never breaks the agent)", async () => {
    const ops: Op[] = [];
    const backend: Backend = { call: async (op) => { ops.push(op); if (op.op === "log") throw new Error("log sink down"); return null; } };
    const ctx = ctxOf(perms(), backend, { limits: { log: 3 } });
    for (let i = 0; i < 10; i++) ctx.log.info("m".repeat(900), { i });
    ctx.log.warn("w");
    await new Promise((r) => setTimeout(r, 5));
    expect(ops.filter((o) => o.op === "log")).toHaveLength(3);
    expect((ops[0] as { message: string }).message).toHaveLength(500);
  });

  it("gives the options, the resources, the clock and a frozen context", () => {
    const { backend } = recorder();
    const fixed = new Date("2026-11-25T10:00:00Z");
    const ctx = ctxOf(perms(), backend, { now: () => fixed });
    expect(ctx.options).toEqual({ a: 1 });
    expect(ctx.resources).toEqual({ notes: "n" });
    expect(ctx.now()).toBe(fixed);
    expect(Object.isFrozen(ctx)).toBe(true);
    expect(ctx.signal.aborted).toBe(false);
  });
});

describe("limits and time", () => {
  it("stops a run that makes more calls than the ceiling of that kind", async () => {
    const { backend, ops } = recorder(() => "0x1");
    const ctx = ctxOf(perms({ rpc: [8453] }), backend, { limits: { rpc: 3 } });
    const client = ctx.rpc(8453);
    const who = "0x0000000000000000000000000000000000000001" as const; // (viem caches getBlockNumber for a few seconds, so a balance is used here)
    for (let i = 0; i < 3; i++) await client.getBalance({ address: who });
    const limited = await sdkError(client.getBalance({ address: who }));
    expect(limited).toBeInstanceOf(LimitError);
    expect(limited?.message).toMatch(/more than 3 rpc calls/);
    expect(ops).toHaveLength(3);
    expect(DEFAULT_LIMITS.rpc).toBeGreaterThanOrEqual(300); // a Token Safety report needs about a hundred
  });

  it("stops every call once the run's time is up", async () => {
    const { backend, ops } = recorder(() => "0x1");
    const abort = new AbortController();
    const ctx = ctxOf(perms({ rpc: [8453], fetch: ["a.example.com"] }), backend, { signal: abort.signal });
    const who = "0x0000000000000000000000000000000000000001" as const;
    await ctx.rpc(8453).getBalance({ address: who });
    abort.abort();
    expect(await sdkError(ctx.rpc(8453).getBalance({ address: who }))).toBeInstanceOf(TimeoutError);
    await expect(ctx.fetch("https://a.example.com")).rejects.toThrow(TimeoutError);
    expect(ops).toHaveLength(1);
  });
});
