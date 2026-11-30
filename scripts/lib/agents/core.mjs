// The agent build, as functions: discover the folders, load and validate every agent, make the manifests and the registry. The CLIs in scripts/agents/ call these;
// scripts/agents.test.mjs tests them on temporary folders. Loading an agent.ts needs the tsx loader (`node --import tsx`).
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { displayProblems, flagFor, isAgentDefinition, resourceKinds, scanText, toManifest, urlsOutsidePermissions } from "@ownflow/agent-sdk";
import { checkRelease, releaseSchemas } from "./compat.mjs";
import { scanAgentTree } from "./scan-imports.mjs";
import { readSubmission, SUBMISSION_FILE } from "./submission.mjs";

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
export const AGENTS_ROOT = join(REPO_ROOT, "agents");

/** The agent folders: every directory with an agent.ts whose name does not start with "_" or ".". */
export function agentFolders(root = AGENTS_ROOT) {
  if (!existsSync(root)) return [];
  return readdirSync(root)
    .filter((n) => !n.startsWith("_") && !n.startsWith(".") && n !== "node_modules" && n !== "dist" && statSync(join(root, n)).isDirectory() && existsSync(join(root, n, "agent.ts")))
    .sort()
    .map((id) => ({ id, dir: join(root, id) }));
}

/** `agents/<id>/legacy/<major>/agent.ts`: the code of an older major, kept so instances pinned to it keep running. */
export function legacyFolders(dir) {
  const base = join(dir, "legacy");
  if (!existsSync(base)) return [];
  return readdirSync(base)
    .filter((n) => /^\d+$/.test(n) && existsSync(join(base, n, "agent.ts")))
    .map((n) => ({ major: Number(n), dir: join(base, n) }))
    .sort((a, b) => a.major - b.major);
}

let loadCount = 0;
export async function loadDefinition(file) {
  // a fresh copy each time (the file may have changed since it was last imported in this process)
  const mod = await import(`${pathToFileURL(file).href}?v=${Date.now()}-${loadCount++}`);
  return mod.default;
}

function listFiles(dir, skip) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (!skip.has(name)) out.push(...listFiles(p, skip));
    } else out.push(p);
  }
  return out;
}

/** A hash of everything that runs or is shown: sources, README, icon (not the tests, the release lock or the generated manifest). */
export function contentHash(dir) {
  const h = createHash("sha256");
  for (const f of listFiles(dir, new Set(["test", "node_modules", "dist"]))) {
    const name = relative(dir, f).split(sep).join("/");
    if (name === "manifest.json" || name === "releases.json" || name === SUBMISSION_FILE) continue;
    h.update(name).update("\0").update(readFileSync(f)).update("\0");
  }
  return h.digest("hex");
}

export const readReleases = (dir) => {
  const f = join(dir, "releases.json");
  return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")).releases ?? [] : [];
};

const SVG_BAD = [/<script/i, /\son[a-z]+\s*=/i, /javascript:/i, /<foreignObject/i, /<iframe/i, /<image\b/i, /(?:href|src)\s*=\s*["']?\s*(?:https?:|data:)/i, /@import/i, /url\(\s*["']?\s*https?:/i];

/**
 * Every rule an agent folder must pass. `def` is the loaded definition, `manifest` its generated manifest. Returns `{ problems, warnings }`: a problem fails the
 * build, a warning is shown (a reviewer should look at it).
 */
export function validateAgent({ id, dir, def, manifest, libRoot, requireReleased = false, legacyMajors = [] }) {
  const problems = [];
  const warnings = [];
  if (!isAgentDefinition(def)) return { problems: [`agent.ts must export default defineAgent({...})`], warnings };
  if (def.id !== id) problems.push(`the id "${def.id}" must equal the folder name "${id}"`);

  const readme = join(dir, "README.md");
  if (!existsSync(readme)) problems.push("README.md is missing");
  else {
    const text = readFileSync(readme, "utf8");
    if (text.trim().length < 80) problems.push("README.md is too short (say what it returns, its settings and where the data comes from)");
    for (const hit of scanText(text)) problems.push(`README.md reads like advice: "${hit}"`);
  }

  const icon = join(dir, "icon.svg");
  if (!existsSync(icon)) problems.push("icon.svg is missing");
  else {
    const svg = readFileSync(icon, "utf8");
    if (!/<svg[\s>]/i.test(svg)) problems.push("icon.svg is not an SVG");
    if (svg.length > 20_000) problems.push("icon.svg is larger than 20 KB");
    for (const re of SVG_BAD) if (re.test(svg)) problems.push(`icon.svg contains something not allowed (${re.source})`);
  }

  if (!existsSync(join(dir, "test", "agent.test.ts"))) problems.push("test/agent.test.ts is missing");
  const external = def.permissions.rpc.length > 0 || def.permissions.fetch === "any-public" || def.permissions.fetch.length > 0 || def.permissions.llm !== false;
  const fixtureDir = join(dir, "test", "fixtures");
  const fixtureFiles = existsSync(fixtureDir) ? readdirSync(fixtureDir).filter((n) => n.endsWith(".json")) : [];
  if (external && fixtureFiles.length === 0) problems.push("test/fixtures/ has no recorded fixture (run pnpm agent:record " + id + " '<input json>')");

  for (const p of scanAgentTree(dir, libRoot)) problems.push(p);

  // a submitted agent says whose it is; a broken binding must never turn it into an agent for everybody
  const submission = readSubmission(dir);
  if (submission?.error) problems.push(`${SUBMISSION_FILE}: ${submission.error}`);

  // the words the agent says about itself obey the data-only rule too
  const texts = [def.name, def.description, ...def.dataSources, ...manifest.commands.map((c) => c.description), ...manifest.presets.flatMap((p) => [p.name, p.description])];
  const addFromSchema = (schema) => {
    const walk = (n) => {
      if (!n || typeof n !== "object") return;
      if (typeof n["x-label"] === "string") texts.push(n["x-label"]);
      if (typeof n["x-help"] === "string") texts.push(n["x-help"]);
      for (const v of Object.values(n)) if (v && typeof v === "object") walk(v);
    };
    walk(schema);
  };
  addFromSchema(manifest.options);
  addFromSchema(manifest.resources);
  for (const c of manifest.commands) addFromSchema(c.inputSchema);
  for (const t of texts) for (const hit of scanText(t)) problems.push(`"${t.slice(0, 60)}" reads like advice: "${hit}"`);

  for (const c of manifest.commands) for (const p of displayProblems(c.display, c.outputSchema)) problems.push(`command ${c.name}: ${p}`);

  // a new instance starts from the defaults, so the options and the resources must parse from nothing
  if (!def.options.safeParse({}).success) problems.push("options must have a default for every field (a new instance starts from {})");
  if (!def.resources.safeParse({}).success) problems.push("resources must have a default for every field (a new instance starts from {})");

  // a list of URLs can only point at hosts the agent may call, and presets may only offer such URLs
  const kinds = resourceKinds(manifest.resources);
  const urlKeys = Object.keys(kinds).filter((k) => kinds[k] === "urlList");
  if (urlKeys.length > 0 && def.permissions.fetch !== "any-public" && def.permissions.fetch.length === 0) problems.push(`resources ${urlKeys.join(", ")} hold URLs but permissions.fetch declares no host`);
  for (const p of def.presets) for (const k of urlKeys) {
    const outside = urlsOutsidePermissions(Array.isArray(p.resources?.[k]) ? p.resources[k] : [], def.permissions);
    if (outside.length > 0) problems.push(`preset ${p.id}: ${outside[0]} is not on a host the agent may call`);
  }

  // labels make the generated forms readable
  for (const [name, schema] of [["options", manifest.options], ["resources", manifest.resources], ...manifest.commands.map((c) => [`commands.${c.name}.input`, c.inputSchema])]) {
    for (const [key, prop] of Object.entries(schema.properties ?? {})) if (!prop["x-label"]) warnings.push(`${name}.${key} has no label: build the field with s.* so the form can show it`);
  }
  if (def.permissions.fetch === "any-public") warnings.push('permissions.fetch is "any-public": a reviewer must confirm the agent needs to fetch user-chosen pages');
  if (def.permissions.llm && def.permissions.llm.maxInputChars > 20_000) warnings.push("permissions.llm.maxInputChars is large: a model call can cost a lot");

  // the release lock
  const releases = readReleases(dir);
  const verdict = checkRelease({
    releases,
    current: { version: def.version, schemas: releaseSchemas(manifest) },
    requireReleased,
    hasLegacyFor: (major) => legacyMajors.includes(major),
  });
  problems.push(...verdict.problems);
  warnings.push(...verdict.notes);
  return { problems, warnings };
}

export function makeManifest({ id, dir, def }) {
  return toManifest(def, {
    readme: existsSync(join(dir, "README.md")) ? readFileSync(join(dir, "README.md"), "utf8") : "",
    icon: existsSync(join(dir, "icon.svg")) ? readFileSync(join(dir, "icon.svg"), "utf8") : "",
    contentHash: contentHash(dir),
    flag: flagFor(id),
  });
}

/** The generated TypeScript the gateway imports: the manifests as data, and the registry with a static import of every agent (so tsc and Docker bundle them). */
export function registrySources(entries) {
  const header = "// GENERATED by `pnpm agents:build`. Do not edit: it is rewritten on every build.\n";
  const manifests = `${header}import type { Manifest } from "@ownflow/agent-sdk";\n\nexport const MANIFESTS: Record<string, Manifest> = ${JSON.stringify(Object.fromEntries(entries.map((e) => [e.key, e.manifest])), null, 1)};\n`;
  const imports = entries.map((e, i) => `import a${i} from "${e.importPath}";`).join("\n");
  const binding = (s) => (s ? ` submission: ${JSON.stringify({ owner: s.owner, vault: s.vault })},` : "");
  const rows = entries.map((e, i) => `  { key: ${JSON.stringify(e.key)}, id: ${JSON.stringify(e.manifest.id)}, version: ${JSON.stringify(e.manifest.version)}, major: ${e.manifest.version.split(".")[0]}, legacy: ${e.legacy ? "true" : "false"},${binding(e.submission)} manifest: MANIFESTS[${JSON.stringify(e.key)}]!, agent: a${i} as unknown as AgentDefinition },`).join("\n");
  const registry = `${header}import type { AgentDefinition, Manifest } from "@ownflow/agent-sdk";\n${imports}\nimport { MANIFESTS } from "./manifests.js";\n\nexport interface RegisteredAgent {\n  /** "id" for the current code of an agent, "id@major" for the kept code of an older major. */\n  key: string;\n  id: string;\n  version: string;\n  major: number;\n  legacy: boolean;\n  manifest: Manifest;\n  agent: AgentDefinition;\n  /** Set for a submitted agent: only this wallet may make agents from it, paying into this vault. */\n  submission?: { owner: string; vault: string };\n}\n\nexport const REGISTRY: RegisteredAgent[] = [\n${rows}\n];\n\nexport { MANIFESTS };\n`;
  return { manifests, registry };
}

/** Discovers, loads, validates and (unless `check`) writes manifests + registry under `<root>/_generated`. */
export async function buildAgents({ root = AGENTS_ROOT, only, check = false, requireReleased = false } = {}) {
  const libRoot = join(root, "_lib");
  const found = agentFolders(root).filter((f) => !only || f.id === only);
  const results = [];
  const entries = [];
  const ids = new Set();
  for (const { id, dir } of found) {
    const legacy = legacyFolders(dir);
    let def;
    try {
      def = await loadDefinition(join(dir, "agent.ts"));
    } catch (e) {
      results.push({ id, problems: [`agent.ts could not be loaded: ${String(e?.message ?? e).split("\n")[0]}`], warnings: [] });
      continue;
    }
    if (isAgentDefinition(def) && ids.has(def.id)) results.push({ id, problems: [`the id "${def.id}" is used by another agent`], warnings: [] });
    if (isAgentDefinition(def)) ids.add(def.id);
    const manifest = isAgentDefinition(def) ? makeManifest({ id, dir, def }) : undefined;
    const verdict = manifest ? validateAgent({ id, dir, def, manifest, libRoot, requireReleased, legacyMajors: legacy.map((l) => l.major) }) : validateAgent({ id, dir, def, manifest: undefined, libRoot });
    results.push({ id, ...verdict });
    if (!manifest) continue;
    const submission = readSubmission(dir)?.value;
    entries.push({ key: id, manifest, importPath: `../${id}/agent.js`, dir, legacy: false, submission });
    for (const l of legacy) {
      try {
        const ldef = await loadDefinition(join(l.dir, "agent.ts"));
        if (!isAgentDefinition(ldef)) throw new Error("legacy/" + l.major + "/agent.ts must export default defineAgent({...})");
        entries.push({ key: `${id}@${l.major}`, manifest: makeManifest({ id, dir: l.dir, def: ldef }), importPath: `../${id}/legacy/${l.major}/agent.js`, dir: l.dir, legacy: true, submission });
      } catch (e) {
        results.at(-1).problems.push(`legacy/${l.major}: ${String(e?.message ?? e).split("\n")[0]}`);
      }
    }
  }
  const failed = results.some((r) => r.problems.length > 0);
  if (!check && !failed) {
    const out = join(root, "_generated");
    mkdirSync(out, { recursive: true });
    const { manifests, registry } = registrySources(entries);
    writeFileSync(join(out, "manifests.ts"), manifests);
    writeFileSync(join(out, "registry.ts"), registry);
    for (const e of entries) if (!e.legacy) writeFileSync(join(e.dir, "manifest.json"), `${JSON.stringify(e.manifest, null, 2)}\n`);
  }
  return { results, entries, failed };
}
