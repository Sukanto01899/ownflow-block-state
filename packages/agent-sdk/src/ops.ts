/**
 * The boundary between an agent and the world. Every `ctx` call becomes one `Op`: a plain JSON-serialisable message handed to a `Backend`. The platform's
 * backend does the real work; a test backend answers from recorded fixtures; a future sandbox backend forwards the message over a channel. The agent's code
 * is the same in all three, which is what lets uploaded agents run in a sandbox later.
 */
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

export type Op =
  /** A JSON-RPC read. `method` is already checked against the allowlist; the backend checks it again. */
  | { op: "rpc.request"; chainId: number; method: string; params: Json[] }
  /** An HTTP GET through the platform's safeFetch (https only, SSRF protection, size and time caps). */
  | { op: "fetch"; url: string; accept: "text" | "json" | "any" }
  /** One model call. The platform composes the guardrails and the owner's prompt around `user`, applies the instance's model and strips advice from the answer. */
  /** With `json`, the answer must be ONE JSON object: the platform asks for it, parses it, runs the advice filter over each string inside it (the structure stays) and returns it as `text`. */
  | { op: "llm.complete"; system?: string; user: string; maxOutputTokens?: number; json?: boolean }
  | { op: "cache.get"; key: string }
  | { op: "cache.set"; key: string; value: Json; ttlSeconds: number }
  | { op: "log"; level: "info" | "warn"; message: string; data?: Json };

export interface FetchResult {
  status: number;
  finalUrl: string;
  /** The media type without parameters, lower case ("text/html"). */
  contentType: string;
  /** The body decoded as UTF-8. */
  text: string;
  /** The platform cut the body at its size cap. */
  truncated: boolean;
}

export interface LlmResult {
  /** The answer, ALREADY stripped of advice-like sentences by the platform. */
  text: string;
  inputTokens: number;
  outputTokens: number;
  /** How many sentences the advice filter removed. */
  droppedSentences: number;
  model: string;
}

/** Whatever carries the ops out. Results are JSON; errors are thrown. */
export interface Backend {
  call(op: Op, signal?: AbortSignal): Promise<unknown>;
}

/** The most one run may do, per kind (a runaway agent stops here, whatever it was written to do). */
export interface CallLimits {
  rpc: number;
  fetch: number;
  llm: number;
  cache: number;
  log: number;
}

export const DEFAULT_LIMITS: CallLimits = { rpc: 600, fetch: 20, llm: 4, cache: 200, log: 50 };
