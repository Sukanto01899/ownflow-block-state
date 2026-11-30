// pnpm agent:test [id]   run the tests of one agent (or all of them)
import { spawn } from "node:child_process";
import { AGENTS_ROOT } from "../lib/agents/core.mjs";

const id = process.argv.slice(2).find((a) => !a.startsWith("--"));
const filter = id ? [`${id}/`] : [];
const child = spawn("pnpm", ["exec", "vitest", "run", ...filter], { cwd: AGENTS_ROOT, stdio: "inherit", shell: true });
child.on("exit", (code) => process.exit(code ?? 1));
