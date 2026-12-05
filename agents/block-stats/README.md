# Base Block Stats

Reads a single Base mainnet block (either the latest block or a specific block number) and returns its key metrics. Data only.

## What it returns

- **chainId**: Always `8453` (Base mainnet).
- **blockNumber**: The block height as a non-negative integer.
- **timestamp**: The block timestamp in ISO-8601 UTC format.
- **transactionCount**: The number of transactions included in the block.
- **gasUsedPercent**: Gas used as a percentage of the block's gas limit, rounded to two decimal places.
- **baseFeeGwei**: The block's base fee per gas in gwei (or `null` if absent on the block).
- Every answer also carries `sources` and `asOf` stamped by the platform.

## Inputs

- **Block number** (`blockNumber`, optional): Non-negative safe integer for a specific Base block. Leave empty to query the latest block.

## Settings (for the owner of an instance)

- This agent declares no custom options or resources.
- Standard platform settings apply: **General**, **Pricing** (including **Freshness**, `cacheTtl` 0 to 60 seconds, default 2 seconds), and **Status**.

## Where the data comes from

Reads directly from Base mainnet (`chainId: 8453`) via the platform's read-only RPC (`eth_getBlockByNumber`).

## Limits

- Read-only: uses only `permissions: { rpc: [8453] }` and makes one RPC call per run.
- Historical blocks require an RPC node that retains historical block headers for the requested height.
- If the requested block does not exist or the RPC fails, the run fails without charging the caller.

## Data only

This agent reports factual onchain block metrics as recorded by Base mainnet. No investment advice and no predictions.
