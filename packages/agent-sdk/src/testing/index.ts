import type { AgentDefinition } from "../defineAgent.js";
import type { CallLimits } from "../ops.js";
import { executeAgent, type RunOutcome, type SettingsInput } from "../run.js";
import { fixtureBackend, type Fixtures, type MemoryBackend } from "./fixtures.js";
import { loadFixtureDir } from "./files.js";

export { fixtureBackend, keyOf, mergeFixtures, MissingFixtureError, recordingBackend, stable } from "./fixtures.js";
export type { FixtureEntry, FixtureFile, Fixtures, MemoryBackend, RecordingBackend } from "./fixtures.js";
export { loadFixtureDir, loadFixtureFile, saveFixtureFile } from "./files.js";

export interface RunAgentOptions {
  /** Recorded responses, or the path of a fixtures directory. */
  fixtures: Fixtures | string;
  /** The command to run (default: the agent's only command). */
  command?: string;
  /** The agent's own settings: its options and its resources. */
  settings?: SettingsInput;
  now?: () => Date;
  limits?: Partial<CallLimits>;
}

/**
 * Runs an agent exactly as the platform does (`executeAgent`: settings, input, check, deadline, output schema, wording scan, stamp) against RECORDED responses.
 * No network: a request with no fixture fails the test. Returns the outcome plus every op the agent sent and what it logged.
 */
export async function runAgent(agent: AgentDefinition, input: unknown, opts: RunAgentOptions): Promise<RunOutcome & { ops: MemoryBackend["ops"]; logs: MemoryBackend["logs"]; misses: string[] }> {
  const backend = fixtureBackend(typeof opts.fixtures === "string" ? loadFixtureDir(opts.fixtures) : opts.fixtures);
  const outcome = await executeAgent(agent, input, { command: opts.command, settings: opts.settings, backend, now: opts.now, limits: opts.limits });
  // a request with no fixture is named in the failure, whatever the agent did with the error
  const named = !outcome.ok && backend.misses.length > 0 ? { ...outcome, reason: `MISSING FIXTURE: ${backend.misses[0]!.slice(0, 300)} (${outcome.reason.slice(0, 120)})` } : outcome;
  return { ...named, ops: backend.ops, logs: backend.logs, misses: backend.misses };
}
