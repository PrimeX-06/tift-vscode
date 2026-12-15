import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { access, readFile, realpath, stat, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import ignore from "ignore";
import { parse, stringify } from "smol-toml";
import { runTift, type CancellationTokenLike, type ProcessResult } from "./process";

type Table = Record<string, unknown>;

export interface EditorFormatPreferences {
  indentStyle: "spaces" | "tabs";
  indentWidth: number;
  wrapMode: "preserve" | "wrap" | "rewrap" | "stable" | "unwrap";
  wrapColumns: number;
  alignTables: boolean;
  addStructuralBreaks: boolean;
  wrapComments: boolean;
  normalizeBibtex: boolean;
  bibtexNameCase: "preserve" | "lower" | "upper";
  normalizeMathSpacing: boolean;
  finalNewline: "always" | "preserve" | "never";
}

export interface EffectiveConfiguration {
  toml: string;
  display: string;
  sources: string[];
  excluded: boolean;
  matchedOverrides: number;
  resolutionMs: number;
  settingsApplied: string[];
}

export interface DisposableConfigFile {
  path: string;
  dispose(): Promise<void>;
}

interface ShowConfiguration {
  text: string;
  value: Table;
  sources: string[];
  matchedOverrides: number;
  excluded: boolean;
  result: ProcessResult;
}

interface ConfigurationLayer {
  values: Table;
  matchedOverrides: number;
  overrides?: { root: string; rules: unknown[] };
}

const bindings = [
  ["indentStyle", ["indent", "style"]],
  ["indentWidth", ["indent", "width"]],
  ["wrapMode", ["wrap", "mode"]],
  ["wrapColumns", ["wrap", "columns"]],
  ["alignTables", ["alignment", "enabled"]],
  ["addStructuralBreaks", ["breaks", "enabled"]],
  ["wrapComments", ["comments", "wrap"]],
  ["normalizeBibtex", ["bibtex", "normalize"]],
  ["bibtexNameCase", ["bibtex", "name-case"]],
  ["normalizeMathSpacing", ["math", "spacing"]],
  ["finalNewline", ["output", "final-newline"]],
] as const satisfies ReadonlyArray<readonly [keyof EditorFormatPreferences, readonly string[]]>;

function isTable(value: unknown): value is Table {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cloneTable(value: Table): Table {
  return structuredClone(value);
}

function mergeTables(target: Table, overlay: Table): void {
  for (const [key, value] of Object.entries(overlay)) {
    const existing = target[key];
    if (isTable(existing) && isTable(value)) {
      mergeTables(existing, value);
    } else {
      target[key] = structuredClone(value);
    }
  }
}

function withoutMetadata(value: Table): Table {
  const result = cloneTable(value);
  delete result.extend;
  delete result.overrides;
  return result;
}

function getNested(value: Table, keys: readonly string[]): { found: boolean; value?: unknown } {
  let current: unknown = value;
  for (const key of keys) {
    if (!isTable(current) || !Object.hasOwn(current, key)) return { found: false };
    current = current[key];
  }
  return { found: true, value: current };
}

function setNested(target: Table, keys: readonly string[], value: unknown): void {
  let current = target;
  for (const key of keys.slice(0, -1)) {
    const existing = current[key];
    if (!isTable(existing)) current[key] = {};
    current = current[key] as Table;
  }
  current[keys[keys.length - 1]] = structuredClone(value);
}

function samePath(left: string, right: string): boolean {
  const first = path.resolve(left);
  const second = path.resolve(right);
  return process.platform === "win32"
    ? first.toLocaleLowerCase("en-US") === second.toLocaleLowerCase("en-US")
    : first === second;
}

export function personalConfigurationPath(
  platform = process.platform,
  environment: NodeJS.ProcessEnv = process.env,
  home = os.homedir(),
): string | undefined {
  const paths = platform === "win32" ? path.win32 : path.posix;
  if (environment.TIFT_CONFIG_HOME !== undefined) {
    if (!environment.TIFT_CONFIG_HOME) return undefined;
    return paths.join(environment.TIFT_CONFIG_HOME, "tift.toml");
  }
  if (platform === "win32") {
    const directory = environment.APPDATA || paths.join(home, "AppData", "Roaming");
    return paths.join(directory, "tift", "tift.toml");
  }
  if (platform === "darwin") {
    return paths.join(home, "Library", "Application Support", "tift", "tift.toml");
  }
  const directory = environment.XDG_CONFIG_HOME || paths.join(home, ".config");
  return paths.join(directory, "tift", "tift.toml");
}

async function resolveGlobalConfigurationPath(): Promise<string | undefined> {
  const candidate = personalConfigurationPath();
  if (!candidate) return undefined;
  try {
    const actual = await realpath(candidate);
    await access(actual, constants.R_OK);
    return actual;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

function readSources(text: string): string[] {
  const sources: string[] = [];
  const prefix = "# Configuration source: ";
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith(prefix)) continue;
    const parsed = parse(`value = ${line.slice(prefix.length)}`) as Table;
    if (typeof parsed.value === "string") sources.push(parsed.value);
  }
  return [...new Set(sources.map(source => path.resolve(source)))];
}

function readMatchedOverrides(text: string): { count: number; excluded: boolean } {
  const match = text.match(/^# Matched overrides: (\d+); excluded: (true|false)$/m);
  return match ? { count: Number(match[1]), excluded: match[2] === "true" } : { count: 0, excluded: false };
}

async function showConfiguration(
  binary: string,
  args: string[],
  filename: string,
  cwd: string,
  token?: CancellationTokenLike,
): Promise<ShowConfiguration | undefined> {
  const result = await runTift(binary, [...args, "--show-config", filename], "", cwd, token);
  if (result.cancelled || token?.isCancellationRequested) return undefined;
  if (result.error || result.exitCode !== 0) {
    throw new Error(result.error?.message || result.stderr.trim() || `--show-config exited with ${result.exitCode}`);
  }
  const value = parse(result.stdout);
  if (!isTable(value)) throw new Error("tift returned an invalid effective configuration.");
  const status = readMatchedOverrides(result.stdout);
  return {
    text: result.stdout,
    value,
    sources: readSources(result.stdout),
    matchedOverrides: status.count,
    excluded: status.excluded,
    result,
  };
}

async function projectConfigurationArguments(cwd: string, filename: string): Promise<string[]> {
  const boundary = path.resolve(cwd);
  let directory = path.dirname(path.resolve(filename));
  const relative = path.relative(boundary, directory);
  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    directory = boundary;
  }

  for (;;) {
    const candidate = path.join(directory, "tift.toml");
    try {
      const metadata = await stat(candidate);
      if (!metadata.isFile()) throw new Error(`${candidate}: configuration must be a file`);
      return ["--config", await realpath(candidate)];
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }

    if (samePath(directory, boundary)) break;
    try {
      await stat(path.join(directory, ".git"));
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const parent = path.dirname(directory);
    const parentRelative = path.relative(boundary, parent);
    if (parent === directory || parentRelative === ".." || parentRelative.startsWith(`..${path.sep}`) || path.isAbsolute(parentRelative)) break;
    directory = parent;
  }

  return ["--no-config"];
}

function matchesFile(root: string, patterns: string[], filename: string): boolean {
  const relative = path.relative(root, filename).split(path.sep).join("/");
  if (relative === ".." || relative.startsWith("../") || path.isAbsolute(relative)) return false;
  return ignore().add(patterns.map(pattern => pattern.replaceAll("\\", "/"))).ignores(relative);
}

async function configurationLayer(sources: string[], filename: string): Promise<ConfigurationLayer> {
  const values: Table = {};
  let overrides: ConfigurationLayer["overrides"];
  let matchedOverrides = 0;
  for (const source of sources) {
    const text = await readFile(source, "utf8");
    const parsed = parse(text);
    if (!isTable(parsed)) throw new Error(`${source}: expected a TOML table.`);
    mergeTables(values, withoutMetadata(parsed));
    if (Object.hasOwn(parsed, "overrides")) {
      if (!Array.isArray(parsed.overrides)) throw new Error(`${source}: overrides must be an array of tables.`);
      overrides = { root: path.dirname(source), rules: parsed.overrides };
    }
  }
  if (overrides) {
    for (const rule of overrides.rules) {
      if (!isTable(rule) || !Array.isArray(rule.files) || !rule.files.every(item => typeof item === "string")) continue;
      if (!matchesFile(overrides.root, rule.files, filename)) continue;
      matchedOverrides += 1;
      const overlay = cloneTable(rule);
      delete overlay.files;
      mergeTables(values, overlay);
    }
  }
  return { values, matchedOverrides, ...(overrides ? { overrides } : {}) };
}

export async function resolveEffectiveConfiguration(
  binary: string,
  filename: string,
  cwd: string,
  preferences: EditorFormatPreferences,
  token?: CancellationTokenLike,
): Promise<EffectiveConfiguration | undefined> {
  const started = performance.now();
  const args = await projectConfigurationArguments(cwd, filename);
  const document = await showConfiguration(binary, args, filename, cwd, token);
  if (!document) return undefined;
  const globalPath = await resolveGlobalConfigurationPath();
  let globalSources: string[] = [];
  if (globalPath) {
    const chain: string[] = [];
    const visited = new Set<string>();
    let current = globalPath;
    for (;;) {
      current = await realpath(current);
      const key = process.platform === "win32" ? current.toLocaleLowerCase("en-US") : current;
      if (visited.has(key)) throw new Error(`Configuration extend cycle at ${current}.`);
      visited.add(key);
      const parsed = parse(await readFile(current, "utf8"));
      if (!isTable(parsed)) throw new Error(`${current}: expected a TOML table.`);
      chain.push(current);
      if (parsed.extend === undefined) break;
      if (typeof parsed.extend !== "string" || !parsed.extend) throw new Error(`${current}: extend must be a non-empty path string.`);
      current = path.resolve(path.dirname(current), parsed.extend);
    }
    globalSources = chain.reverse();
  }
  const globalSourceKeys = new Set(globalSources.map(source =>
    process.platform === "win32" ? source.toLocaleLowerCase("en-US") : source,
  ));
  const projectSources = document.sources.filter(source => {
    const key = process.platform === "win32" ? source.toLocaleLowerCase("en-US") : source;
    return !globalSourceKeys.has(key);
  });

  const [projectLayer, globalLayer] = await Promise.all([
    configurationLayer(projectSources, filename),
    globalSources.length ? configurationLayer(globalSources, filename) : undefined,
  ]);
  if (token?.isCancellationRequested) return undefined;

  const effective = cloneTable(document.value);
  const applied: string[] = [];
  for (const [setting, keys] of bindings) {
    if (getNested(projectLayer.values, keys).found) continue;
    const globalValue = globalLayer && getNested(globalLayer.values, keys);
    if (globalValue?.found) {
      setNested(effective, keys, globalValue.value);
      continue;
    }
    setNested(effective, keys, preferences[setting]);
    applied.push(keys.join("."));
  }

  const text = stringify(effective);
  const sources = [...new Set([
    ...globalSources,
    ...document.sources,
  ])];
  const globalOverridesIncluded = globalSources.some(source => document.sources.some(item => samePath(item, source)));
  const matchedOverrides = document.matchedOverrides + (
    globalOverridesIncluded ? 0 : globalLayer?.matchedOverrides ?? 0
  );
  const excluded = document.excluded;
  const display = [
    `# Effective configuration for ${JSON.stringify(filename)}`,
    ...sources.map(source => `# Configuration source: ${JSON.stringify(source)}`),
    `# Matched overrides: ${matchedOverrides}; excluded: ${excluded}`,
    "# VS Code format settings are fallbacks below tift.toml values.",
    text,
  ].join("\n");

  return {
    toml: display,
    display,
    sources,
    excluded,
    matchedOverrides,
    resolutionMs: performance.now() - started,
    settingsApplied: applied,
  };
}

export async function createTemporaryConfig(contents: string): Promise<DisposableConfigFile> {
  const filename = path.join(os.tmpdir(), `tift-vscode-${randomUUID()}.toml`);
  await writeFile(filename, contents, { encoding: "utf8", flag: "wx", mode: 0o600 });
  return {
    path: filename,
    async dispose() {
      await unlink(filename).catch(error => {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      });
    },
  };
}
