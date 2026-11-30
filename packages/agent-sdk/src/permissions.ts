import { z } from "zod";

/**
 * What an agent may reach. Declared in `defineAgent`, enforced by `createContext` on every call, shown in the gallery as badges, and the thing a reviewer
 * reads first when an agent is uploaded. Nothing is allowed by default.
 */

/** The chains the platform can read. Adding one here is a platform decision (it needs an RPC behind it), never an agent's. */
export const SUPPORTED_CHAINS: Record<number, { name: string; multicall3: `0x${string}` }> = {
  8453: { name: "Base", multicall3: "0xcA11bde05977b3631167028862bE2a173976CA11" },
};

/**
 * The JSON-RPC methods an agent can send. All of them only READ (eth_call and eth_estimateGas simulate; neither changes anything). Every write, signing and
 * node-admin method is absent, so there is no way to move funds from agent code even through the raw `request`.
 */
export const RPC_READ_METHODS: ReadonlySet<string> = new Set([
  "eth_chainId",
  "eth_blockNumber",
  "eth_call",
  "eth_estimateGas",
  "eth_gasPrice",
  "eth_getBalance",
  "eth_getCode",
  "eth_getStorageAt",
  "eth_getLogs",
  "eth_getBlockByNumber",
  "eth_getBlockByHash",
  "eth_getTransactionByHash",
  "eth_getTransactionReceipt",
]);

const DOMAIN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

export const permissionsSchema = z
  .object({
    /** Chain ids the agent reads (eth_call and friends). */
    rpc: z.array(z.number().int().refine((id) => id in SUPPORTED_CHAINS, "a chain the platform supports")).max(4).default([]),
    /** Hosts `ctx.fetch` may call (a host and its subdomains), or "any-public" for an agent whose input is a user-chosen URL (flagged for review). */
    fetch: z.union([z.literal("any-public"), z.array(z.string().toLowerCase().regex(DOMAIN, "a host like api.example.com")).max(20)]).default([]),
    /** The platform's language model through `ctx.llm`. `required`: the agent cannot work without one (the owner must pick a model). */
    llm: z.union([z.literal(false), z.object({ maxInputChars: z.number().int().min(100).max(50_000), required: z.boolean().optional() }).strict()]).default(false),
  })
  .strict();

export type PermissionsInput = z.input<typeof permissionsSchema>;
export type Permissions = z.output<typeof permissionsSchema>;

/** Does `host` match an allowlist entry (the host itself or one of its subdomains)? */
export function hostAllowed(host: string, allow: Permissions["fetch"]): boolean {
  if (allow === "any-public") return true;
  const h = host.toLowerCase().replace(/\.$/, "");
  return allow.some((d) => h === d || h.endsWith(`.${d}`));
}

/** The permissions in words, for the gallery badges and the review. */
export function describePermissions(p: Permissions): string[] {
  const out: string[] = [];
  for (const id of p.rpc) out.push(`reads ${SUPPORTED_CHAINS[id]?.name ?? `chain ${id}`}`);
  if (p.fetch === "any-public") out.push("fetches any public web page");
  else if (p.fetch.length > 0) out.push(`calls ${p.fetch.join(", ")}`);
  if (p.llm) out.push(p.llm.required ? "uses a language model (required)" : "can use a language model");
  return out;
}
