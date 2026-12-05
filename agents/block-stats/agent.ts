import { AgentFailure, defineAgent, s, z } from "@ownflow/agent-sdk";
import { formatGwei } from "viem";

/**
 * Base Block Stats: reads a single Base mainnet block (the latest block by default, or a given block number)
 * and reports its number, ISO timestamp, transaction count, gas used percentage, and base fee in gwei.
 */
export default defineAgent({
  id: "block-stats",
  name: "Base Block Stats",
  description:
    "Reports a snapshot of a Base mainnet block: block number, ISO timestamp, transaction count, gas used percentage, and base fee in gwei. Data only.",
  category: "onchain",
  version: "0.1.0",
  defaultPrice: "0.002",
  cacheTtl: { default: 2, min: 0, max: 60 },
  timeoutMs: 15_000,
  dataSources: ["Base mainnet RPC (eth_getBlockByNumber)"],
  permissions: { rpc: [8453] },
  options: z.object({}),
  input: z.object({
    blockNumber: s.number({
      label: "Block number",
      help: "Optional Base block number to read. Leave empty to inspect the latest block.",
      min: 0,
      integer: true,
      optional: true,
    }),
  }),
  check(input) {
    if (input.blockNumber !== undefined && !Number.isSafeInteger(input.blockNumber)) {
      return "blockNumber must be a safe integer";
    }
    return null;
  },
  output: z.object({
    chainId: z.literal(8453),
    blockNumber: z.number().int().nonnegative(),
    timestamp: z.string(),
    transactionCount: z.number().int().nonnegative(),
    gasUsedPercent: z.number().nonnegative(),
    baseFeeGwei: z.number().nonnegative().nullable(),
  }),
  display: {
    type: "keyValue",
    title: "Base Block",
    items: [
      { label: "Block number", path: "blockNumber", format: "number" },
      { label: "Block time", path: "timestamp", format: "date" },
      { label: "Transactions", path: "transactionCount", format: "number" },
      { label: "Gas used (%)", path: "gasUsedPercent", format: "percent" },
      { label: "Base fee (gwei)", path: "baseFeeGwei", format: "number" },
    ],
  },
  async run(ctx, input) {
    const client = ctx.rpc(8453);
    try {
      const block = await client.getBlock(
        input.blockNumber === undefined
          ? { blockTag: "latest" }
          : { blockNumber: BigInt(input.blockNumber) },
      );
      if (block.number === null) {
        throw new AgentFailure(
          "block has no number",
          "the requested block does not have a block number yet",
        );
      }
      const gasUsedPercent =
        block.gasLimit > 0n
          ? Math.round((Number(block.gasUsed) / Number(block.gasLimit)) * 10_000) / 100
          : 0;
      const baseFeeGwei =
        block.baseFeePerGas !== null && block.baseFeePerGas !== undefined
          ? Number(formatGwei(block.baseFeePerGas))
          : null;

      return {
        chainId: 8453 as const,
        blockNumber: Number(block.number),
        timestamp: new Date(Number(block.timestamp) * 1000).toISOString(),
        transactionCount: block.transactions.length,
        gasUsedPercent,
        baseFeeGwei,
      };
    } catch (error) {
      if (error instanceof AgentFailure) throw error;
      const message = error instanceof Error ? error.message : "the chain could not be read";
      throw new AgentFailure(message, "could not read that block from Base right now");
    }
  },
});
