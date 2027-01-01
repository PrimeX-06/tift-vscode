import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { access, readFile, realpath, stat, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import ignore from "ignore";
import { parse, stringify } from "smol-toml";
import { runTift, type CancellationTokenLike } from "./process";

type Table = Record<string, unknown>;

export interface EditorFormatPreferences {
  indentStyle: "spaces" | "tabs";
  indentWidth: number;
  wrapMode: "preserve" | "wrap" | "rewrap" | "stable" | "unwrap";
  layoutColumns: number;
  alignmentEnabled: boolean;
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
  value: Table;
  sources: string[];
  matchedOverrides: number;
  excluded: boolean;
}

const bindings = [
  ["indentStyle", ["indent", "style"]],
  ["indentWidth", ["indent", "width"]],
  ["wrapMode", ["wrap", "mode"]],
  ["layoutColumns", ["layout", "columns"]],
  ["alignmentEnabled", ["alignment", "enabled"]],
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

function mergeTables(target: Table, overlay: Table, explicit?: Table): void {
  for (const [key, value] of Object.entries(overlay)) {
    const existing = Object.hasOwn(target, key) ? target[key] : undefined;
    const override = explicit && Object.hasOwn(explicit, key) ? explicit[key] : undefined;
    if (isTable(existing) && isTable(value)) {
      mergeTables(existing, value, isTable(override) ? override : undefined);
    } else if (override === undefined) {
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

function hasNested(value: Table, keys: readonly string[]): boolean {
  let current: unknown = value;
  for (const key of keys) {
    if (!isTable(current) || !Object.hasOwn(current, key)) return false;
    current = current[key];
  }
  return true;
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
  if (!isTable(value.layout) || typeof value.layout.columns !== "number") {
    throw new Error(`${binary} does not support layout.columns. Select an updated tift executable in tift.executablePath.`);
  }
  const status = readMatchedOverrides(result.stdout);
  return {
    value,
    sources: readSources(result.stdout),
    matchedOverrides: status.count,
    excluded: status.excluded,
  };
}

async function projectConfigurationPath(cwd: string, filename: string): Promise<string | undefined> {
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
      return await realpath(candidate);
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

  return undefined;
}

function matchesFile(root: string, patterns: string[], filename: string): boolean {
  const relative = path.relative(root, filename).split(path.sep).join("/");
  if (relative === ".." || relative.startsWith("../") || path.isAbsolute(relative)) return false;
  return ignore().add(patterns.map(pattern => pattern.replaceAll("\\", "/"))).ignores(relative);
}

async function configurationLayer(sources: string[], filename: string): Promise<Table> {
  const values: Table = {};
  let overrides: { root: string; rules: unknown[] } | undefined;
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
      const overlay = cloneTable(rule);
      delete overlay.files;
      mergeTables(values, overlay);
    }
  }
  return values;
}

export async function resolveEffectiveConfiguration(
  binary: string,
  filename: string,
  cwd: string,
  preferences: EditorFormatPreferences,
  token?: CancellationTokenLike,
): Promise<EffectiveConfiguration | undefined> {
  const started = performance.now();
  const [projectPath, globalPath] = await Promise.all([
    projectConfigurationPath(cwd, filename),
    resolveGlobalConfigurationPath(),
  ]);
  const primaryPath = projectPath ?? globalPath;
  const args = primaryPath ? ["--config", primaryPath] : ["--no-config"];
  const document = await showConfiguration(binary, args, filename, cwd, token);
  if (!document) return undefined;

  // Let the CLI validate every source, including inherited and unmatched override keys.
  let global: ShowConfiguration | undefined;
  if (globalPath && !document.sources.some(source => samePath(source, globalPath))) {
    global = await showConfiguration(binary, ["--config", globalPath], filename, cwd, token);
    if (!global) return undefined;
  }
  const [primary, defaults] = await Promise.all([
    configurationLayer(document.sources, filename),
    configurationLayer(global?.sources ?? [], filename),
  ]);
  if (token?.isCancellationRequested) return undefined;

  // Keep path-dependent settings and exclusions relative to the primary config.
  delete defaults.project;
  delete defaults.files;
  delete defaults.cache;
  const effective = document.value;
  mergeTables(effective, defaults, primary);
  const applied: string[] = [];
  for (const [setting, keys] of bindings) {
    if (hasNested(primary, keys) || hasNested(defaults, keys)) continue;
    setNested(effective, keys, preferences[setting]);
    applied.push(keys.join("."));
  }

  const text = stringify(effective);
  const sources = [...new Set([...(global?.sources ?? []), ...document.sources])];
  const matchedOverrides = document.matchedOverrides + (global?.matchedOverrides ?? 0);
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
