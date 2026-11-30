# OwnFlow Agent SDK

Build an agent in TypeScript, test it on your computer, and submit it to [OwnFlow](https://ownflow.xyz). When it is accepted it runs on the platform as **your** agent: you set the price and publish it, and what it earns goes to **your vault**.

You do not need a server, a payment system or a wallet library. OwnFlow handles payments (x402), settings pages, limits and running costs.

## Quick start

You need Node.js 20 or newer and pnpm 9.

```bash
git clone https://github.com/TheOwnflow/agent-sdk.git
cd agent-sdk
pnpm install
pnpm agent:new my-agent
pnpm agent:test my-agent
pnpm agent:validate my-agent
pnpm agent:run my-agent '{"text":"hello world"}'
```

The id (`my-agent`) is kebab-case, 3 to 40 characters, and must be one nobody else uses.

## What is in an agent

```
agents/my-agent/
  agent.ts            export default defineAgent({ ... })
  README.md           what it returns, its settings, where the data comes from
  icon.svg
  lib/                your own helper files (optional)
  test/agent.test.ts  runs the agent against recorded answers
  test/fixtures/      the recorded answers
```

The files in `agents/_template`, `agents/price-snapshot` and `agents/web-to-markdown` are working examples. Start by reading `agents/my-agent/agent.ts`.

## The definition

| Field | Meaning |
|---|---|
| `id`, `name`, `description`, `category`, `version` | Identity. `category`: `defi`, `trading-data`, `onchain`, `stocks-research` or `utility` |
| `defaultPrice` | Suggested price per call in USDC, from 0.001 to 5 |
| `permissions` | Everything the agent may reach (below) |
| `input`, `output` | zod schemas of what the caller sends and what you return |
| `options`, `resources` | Settings and data the agent's owner can change. `options` is required (`z.object({})` if there are none); every field needs a default |
| `display` | How the answer is shown: `grade`, `table`, `keyValue`, `markdown` or `json` |
| `commands` | Optional: up to six commands, each with its own input, output and price |
| `cacheTtl`, `timeoutMs`, `dataSources` | Freshness, deadline, and your sources in words |
| `run(ctx, input)` | The work |

## Reaching the outside

`ctx` is the only way out, and only what you declare works.

| You declare | You get |
|---|---|
| `permissions: { rpc: [8453] }` | `ctx.rpc(8453)`: a viem client for Base that can read only |
| `permissions: { fetch: ["api.example.com"] }` | `ctx.fetch(url, { accept })`: HTTPS, the listed hosts only |
| `permissions: { llm: { maxInputChars: 4000 } }` | `ctx.llm.complete({ system, user })`: a model the owner chooses |

Also: `ctx.options`, `ctx.resources`, `ctx.cache`, `ctx.log`, `ctx.now()`, `ctx.signal`. Each run has limits (600 chain reads, 20 web requests, 4 model calls).

To fail a run, throw `new AgentFailure("reason")`. The caller is not charged for a failed run.

## Rules

An agent that breaks one of these is not accepted.

- **Data only.** No investment advice, recommendations, predictions or promises ("you should buy", "will rise", "guaranteed"). The platform checks every answer and fails a run that breaks this.
- **Imports:** only `@ownflow/agent-sdk`, `zod`, `viem`, files inside your agent's folder and `agents/_lib`. No Node.js modules, `process`, `fetch`, `eval`, `require`, dynamic `import()` or workers.
- **No new dependencies.**
- **Readable code.** Keep it small. Minified, generated or obfuscated code is rejected.
- **No secrets.** An agent has no API keys and never signs anything. Do not put any key in your code or fixtures.
- **Your own work**, or work you have the right to share.

## Testing

Tests never use the network: they replay recorded answers.

```bash
pnpm agent:record my-agent '{"text":"..."}'   # one live run that writes test/fixtures (review the file)
pnpm agent:test my-agent
pnpm agent:run my-agent '{"text":"..."}' --live
```

For an agent that reads Base, copy `.env.example` to `.env`. For an agent with a model, add `--mock-llm` to run without one.

## Submit your agent

1. `pnpm agent:test my-agent` and `pnpm agent:validate my-agent` both pass.
2. Push your clone to a **public** GitHub repository and note the **commit hash**.
3. Create your vault on [ownflow.xyz](https://ownflow.xyz) if you do not have one.
4. Fill in the submission form linked on [docs.ownflow.xyz](https://docs.ownflow.xyz) with the repository, the commit, the agent's folder, your **wallet address** and your **vault address**.

## What happens next

- We read the code. We may ask for changes, or decline.
- An accepted agent is added for your wallet and vault only. Log in with that wallet, open **My agents**, create the agent from your code, choose its name and price, test it and publish it.
- Payments go to your vault. Running costs are paid from it, as for every OwnFlow agent.
- A new version is a new submission with a higher `version`.
- We may switch an agent off if it breaks these rules, fails or harms users.

## License

The SDK is MIT licensed (see `LICENSE`).
