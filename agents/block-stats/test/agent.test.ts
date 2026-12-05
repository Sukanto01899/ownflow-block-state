import { fileURLToPath } from "node:url";
import { scanOutput } from "@ownflow/agent-sdk";
import { runAgent } from "@ownflow/agent-sdk/testing";
import { describe, expect, it } from "vitest";
import agent from "../agent.js";

const fixtures = fileURLToPath(new URL("./fixtures", import.meta.url));
const NOW = () => new Date("2026-12-05T18:00:00.000Z");

describe("block-stats", () => {
  it("returns stats for the latest Base block when input is empty", async () => {
    const r = await runAgent(agent, {}, { fixtures, now: NOW });
    expect(r.ok).toBe(true);
    if (!r.ok) return;

    expect(r.output).toMatchObject({
      chainId: 8453,
      blockNumber: 66_511_498,
      timestamp: "2026-12-05T17:44:35.000Z",
      transactionCount: 19,
      gasUsedPercent: 3.96,
      baseFeeGwei: 0.005172803,
      asOf: NOW().toISOString(),
    });
    expect(r.ops.filter((op) => op.op === "rpc.request")).toHaveLength(1);
    expect(scanOutput(r.output, agent.freeTextKeys)).toEqual([]);
  });

  it("returns stats for a specific block number (including query-string coercion)", async () => {
    const r = await runAgent(agent, { blockNumber: "23000000" }, { fixtures, now: NOW });
    expect(r.ok).toBe(true);
    if (!r.ok) return;

    expect(r.output).toMatchObject({
      chainId: 8453,
      blockNumber: 23_000_000,
      timestamp: "2024-11-28T10:22:27.000Z",
      transactionCount: 153,
      gasUsedPercent: 16.68,
      baseFeeGwei: 0.039374955,
    });
  });

  it("refuses invalid or unsafe block numbers before running", async () => {
    for (const bad of [{ blockNumber: -1 }, { blockNumber: 1.5 }, { blockNumber: "nope" }]) {
      const r = await runAgent(agent, bad, { fixtures });
      expect(r).toMatchObject({ ok: false, kind: "invalid-input" });
    }

    const unsafe = await runAgent(agent, { blockNumber: 1e20 }, { fixtures });
    expect(unsafe).toMatchObject({
      ok: false,
      kind: "refused",
      reason: "blockNumber must be a safe integer",
    });
  });

  it("fails cleanly on an upstream RPC error or missing block", async () => {
    const rpcDown = await runAgent(
      agent,
      {},
      {
        fixtures: {
          'rpc:8453:eth_getBlockByNumber:["latest",false]': { error: "upstream RPC error" },
        },
        now: NOW,
      },
    );
    expect(rpcDown).toMatchObject({
      ok: false,
      kind: "failure",
      publicReason: "could not read that block from Base right now",
    });

    const missingBlock = await runAgent(
      agent,
      { blockNumber: 999_999_999 },
      {
        fixtures: {
          'rpc:8453:eth_getBlockByNumber:["0x3b9ac9ff",false]': { result: null },
        },
        now: NOW,
      },
    );
    expect(missingBlock).toMatchObject({
      ok: false,
      kind: "failure",
      publicReason: "could not read that block from Base right now",
    });
  });
});
