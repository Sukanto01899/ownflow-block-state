// A LIVE backend for the developer's command line (`pnpm agent:run --live`, `pnpm agent:record`): the same ops an agent sends, answered by the real chain and the
// real web. It is a dev tool, not the platform's host: the platform's backend adds the safeFetch protections, the model and the cache. Here: https only, a size
// cap, a time cap, and no model (record agents with a model through the platform, or give the CLI a mock answer with --mock-llm).
import { readDotenv } from "../../foundry.mjs";

const MAX_BODY = 1_000_000;

export function cliEnv() {
  return { ...readDotenv(), ...process.env };
}

async function jsonRpc(url, method, params, signal) {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal });
  if (!res.ok) throw new Error(`the RPC answered ${res.status}`);
  const body = await res.json();
  if (body.error) throw new Error(body.error.message ?? "RPC error");
  return body.result;
}

export function liveBackend({ mockLlm = false } = {}) {
  const env = cliEnv();
  const rpcUrl = env.TOKEN_SAFETY_RPC_URL;
  const logsUrl = env.BASE_LOGS_RPC_URL || rpcUrl;
  const cache = new Map();
  return {
    async call(op, signal) {
      switch (op.op) {
        case "rpc.request": {
          if (!rpcUrl) throw new Error("set TOKEN_SAFETY_RPC_URL in .env (a Base mainnet RPC) to run an agent live");
          return jsonRpc(op.method === "eth_getLogs" ? logsUrl : rpcUrl, op.method, op.params, signal);
        }
        case "fetch": {
          const res = await fetch(op.url, { redirect: "follow", signal: signal ?? AbortSignal.timeout(15_000), headers: { "user-agent": "ownflow-agent-cli" } });
          const buf = Buffer.from(await res.arrayBuffer());
          return { status: res.status, finalUrl: res.url, contentType: (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase(), text: buf.subarray(0, MAX_BODY).toString("utf8"), truncated: buf.length > MAX_BODY };
        }
        case "llm.complete": {
          if (!mockLlm) throw new Error("the command line has no language model: use --mock-llm for a fixed answer, or run it through the platform");
          return { text: `Mock answer to: ${op.user.slice(0, 80)}`, inputTokens: Math.ceil(op.user.length / 4), outputTokens: 12, droppedSentences: 0, model: "mock" };
        }
        case "cache.get":
          return cache.get(op.key);
        case "cache.set":
          cache.set(op.key, op.value);
          return null;
        case "log":
          console.error(`[agent ${op.level}] ${op.message}`, op.data ?? "");
          return null;
      }
    },
  };
}
