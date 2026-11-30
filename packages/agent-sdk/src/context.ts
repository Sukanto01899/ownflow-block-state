import { createPublicClient, custom, type Chain, type PublicClient } from "viem";
import { LimitError, PermissionError, TimeoutError } from "./errors.js";
import { DEFAULT_LIMITS, type Backend, type CallLimits, type FetchResult, type Json, type LlmResult } from "./ops.js";
import { hostAllowed, RPC_READ_METHODS, SUPPORTED_CHAINS, type Permissions } from "./permissions.js";

/**
 * `ctx`: the ONLY way an agent reaches the outside. It is built per run from the agent's declared permissions and a backend. Calling anything that was not
 * declared throws a PermissionError (before the backend is ever asked); every kind of call has a ceiling per run; every call stops when the run's time is up.
 * The agent never sees a URL of ours, a key, the environment or a raw `fetch`.
 */
export interface AgentContext<Op = unknown, Rs = unknown> {
  /** The owner's choices for the agent's own knobs (already validated against the agent's `options` schema). */
  readonly options: Op;
  /** The owner's data for this instance (a glossary, token addresses, URLs, notes), validated and size capped. */
  readonly resources: Rs;
  /** Aborted when `timeoutMs` has passed. Pass it on if you start long work of your own. */
  readonly signal: AbortSignal;
  /** A read-only viem client for a declared chain. Writes are impossible: the transport only carries read methods. */
  rpc(chainId: number): PublicClient;
  /** GET a public https page through the platform's safeFetch; the host must be declared in `permissions.fetch`. */
  fetch(url: string, init?: { accept?: "text" | "json" | "any" }): Promise<FetchResult>;
  /** The platform's language model; only if `permissions.llm` is declared. The answer comes back already stripped of advice. */
  llm: { complete(req: { system?: string; user: string; maxOutputTokens?: number; /** The answer must be one JSON object: `text` is that object as JSON, advice-filtered string by string. */ json?: boolean }): Promise<LlmResult> };
  /** Small per-instance cache (JSON values, TTL). */
  cache: { get<T extends Json = Json>(key: string): Promise<T | undefined>; set(key: string, value: Json, ttlSeconds?: number): Promise<void> };
  /** Bounded logging into the run record (never stdout). */
  log: { info(message: string, data?: Json): void; warn(message: string, data?: Json): void };
  now(): Date;
}

export interface CreateContextOptions<Op, Rs> {
  permissions: Permissions;
  backend: Backend;
  options: Op;
  resources: Rs;
  /** Aborted by the runner when the run's time is up. */
  signal?: AbortSignal;
  now?: () => Date;
  limits?: Partial<CallLimits>;
}

const MAX_CACHE_KEY = 200;
const MAX_CACHE_VALUE_CHARS = 64_000;
const MAX_LOG_CHARS = 500;
const DEFAULT_CACHE_TTL = 60;
const MAX_CACHE_TTL = 86_400;

const viemChain = (chainId: number): Chain => {
  const info = SUPPORTED_CHAINS[chainId]!;
  return {
    id: chainId,
    name: info.name,
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [] } },
    contracts: { multicall3: { address: info.multicall3 } },
  };
};

export function createContext<Op, Rs>(opts: CreateContextOptions<Op, Rs>): AgentContext<Op, Rs> {
  const { permissions, backend } = opts;
  const limits: CallLimits = { ...DEFAULT_LIMITS, ...opts.limits };
  const used = { rpc: 0, fetch: 0, llm: 0, cache: 0, log: 0 };
  const signal = opts.signal ?? new AbortController().signal;
  const clock = opts.now ?? (() => new Date());

  const spend = (kind: keyof CallLimits) => {
    if (signal.aborted) throw new TimeoutError();
    if (++used[kind] > limits[kind]) throw new LimitError(`the agent made more than ${limits[kind]} ${kind} calls in one run`);
  };

  const clients = new Map<number, PublicClient>();
  const rpc = (chainId: number): PublicClient => {
    if (!permissions.rpc.includes(chainId)) throw new PermissionError(`this agent did not declare chain ${chainId} in permissions.rpc`);
    let client = clients.get(chainId);
    if (!client) {
      client = createPublicClient({
        chain: viemChain(chainId),
        transport: custom({
          request: async ({ method, params }: { method: string; params?: unknown }) => {
            if (!RPC_READ_METHODS.has(method)) throw new PermissionError(`the RPC method ${method} is not allowed for agents (read methods only)`);
            spend("rpc");
            return backend.call({ op: "rpc.request", chainId, method, params: (Array.isArray(params) ? params : []) as Json[] }, signal);
          },
        }, { retryCount: 0 }), // a refused or limited call must not be retried
      }) as PublicClient;
      clients.set(chainId, client);
    }
    return client;
  };

  const fetchPage: AgentContext<Op, Rs>["fetch"] = async (url, init) => {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new PermissionError("ctx.fetch needs an absolute https URL");
    }
    if (parsed.protocol !== "https:") throw new PermissionError("ctx.fetch only calls https URLs");
    if (permissions.fetch !== "any-public" && permissions.fetch.length === 0) throw new PermissionError("this agent did not declare any host in permissions.fetch");
    if (!hostAllowed(parsed.hostname, permissions.fetch)) throw new PermissionError(`this agent did not declare the host ${parsed.hostname} in permissions.fetch`);
    spend("fetch");
    return (await backend.call({ op: "fetch", url: parsed.toString(), accept: init?.accept ?? "text" }, signal)) as FetchResult;
  };

  const llm: AgentContext<Op, Rs>["llm"] = {
    async complete(req) {
      if (!permissions.llm) throw new PermissionError("this agent did not declare permissions.llm");
      if ((req.system?.length ?? 0) + req.user.length > permissions.llm.maxInputChars) throw new LimitError(`the model input is longer than the ${permissions.llm.maxInputChars} characters this agent declared`);
      spend("llm");
      return (await backend.call({ op: "llm.complete", ...(req.system === undefined ? {} : { system: req.system }), user: req.user, ...(req.maxOutputTokens === undefined ? {} : { maxOutputTokens: req.maxOutputTokens }), ...(req.json ? { json: true } : {}) }, signal)) as LlmResult;
    },
  };

  const cache: AgentContext<Op, Rs>["cache"] = {
    async get<T extends Json = Json>(key: string) {
      if (key.length === 0 || key.length > MAX_CACHE_KEY) throw new LimitError(`a cache key is 1 to ${MAX_CACHE_KEY} characters`);
      spend("cache");
      return (await backend.call({ op: "cache.get", key }, signal)) as T | undefined;
    },
    async set(key, value, ttlSeconds = DEFAULT_CACHE_TTL) {
      if (key.length === 0 || key.length > MAX_CACHE_KEY) throw new LimitError(`a cache key is 1 to ${MAX_CACHE_KEY} characters`);
      const text = JSON.stringify(value); // throws on a bigint: values must be JSON
      if (text === undefined || text.length > MAX_CACHE_VALUE_CHARS) throw new LimitError(`a cached value is at most ${MAX_CACHE_VALUE_CHARS} characters of JSON`);
      spend("cache");
      await backend.call({ op: "cache.set", key, value, ttlSeconds: Math.max(1, Math.min(MAX_CACHE_TTL, Math.floor(ttlSeconds))) }, signal);
    },
  };

  const log = (level: "info" | "warn") => (message: string, data?: Json) => {
    if (++used.log > limits.log) return; // logging is best effort: past the ceiling it is dropped, never fatal
    void Promise.resolve(backend.call({ op: "log", level, message: String(message).slice(0, MAX_LOG_CHARS), ...(data === undefined ? {} : { data }) }, signal)).catch(() => undefined);
  };

  return Object.freeze({ options: opts.options, resources: opts.resources, signal, rpc, fetch: fetchPage, llm, cache, log: { info: log("info"), warn: log("warn") }, now: clock });
}
