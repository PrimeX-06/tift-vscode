import { accessSync, constants, statSync } from "node:fs";
import path from "node:path";

export const supportedExtensions = [
  "tex",
  "ltx",
  "drv",
  "tikz",
  "sty",
  "def",
  "cfg",
  "fd",
  "bbx",
  "cbx",
  "lbx",
  "dbx",
  "cls",
  "clo",
  "lco",
  "bib",
  "bst",
  "ist",
  "dtx",
  "fdd",
  "ins",
] as const;

export interface StdinArguments {
  check?: boolean;
  panguOnly?: boolean;
  lineRange?: string;
  trace?: boolean;
  configPath?: string;
}

export interface TextReplacement {
  start: number;
  end: number;
  text: string;
}

export function isSupportedFileName(fileName: string): boolean {
  const extension = path.extname(fileName).slice(1).toLowerCase();
  return supportedExtensions.some((value) => value === extension);
}

export function buildStdinArguments(fileName: string, options: StdinArguments = {}): string[] {
  const args: string[] = [];
  if (options.check) {
    args.push("--check");
  }
  if (options.panguOnly) {
    args.push("--pangu-only");
  }
  if (options.trace) {
    args.push("--trace");
  }
  if (options.configPath) {
    args.push("--config", options.configPath);
  }
  if (options.lineRange) {
    args.push("--lines", options.lineRange);
  }
  args.push("-", "--stdin-filename", fileName);
  return args;
}

export function documentRangeToLineRange(
  startLine: number,
  startCharacter: number,
  endLine: number,
  endCharacter: number,
): string | undefined {
  if (startLine === endLine && startCharacter === endCharacter) {
    return undefined;
  }
  if (endLine < startLine) return documentRangeToLineRange(endLine, endCharacter, startLine, startCharacter);

  const firstLine = Math.min(startLine, endLine);
  const inclusiveEndLine = Math.max(
    firstLine,
    endLine - (endCharacter === 0 && endLine > firstLine ? 1 : 0),
  );
  const first = firstLine + 1;
  const last = inclusiveEndLine + 1;
  return first === last ? String(first) : `${first}-${last}`;
}

export function minimalTextReplacement(before: string, after: string): TextReplacement | undefined {
  if (before === after) {
    return undefined;
  }

  let prefix = 0;
  const sharedLength = Math.min(before.length, after.length);
  while (prefix < sharedLength && before.charCodeAt(prefix) === after.charCodeAt(prefix)) {
    prefix += 1;
  }
  if (
    prefix > 0 &&
    (isHighSurrogate(before.charCodeAt(prefix - 1)) || isHighSurrogate(after.charCodeAt(prefix - 1)))
  ) {
    prefix -= 1;
  }
  if (before.slice(prefix - 1, prefix + 1) === "\r\n" || after.slice(prefix - 1, prefix + 1) === "\r\n") prefix--;

  let suffix = 0;
  while (
    suffix < before.length - prefix &&
    suffix < after.length - prefix &&
    before.charCodeAt(before.length - suffix - 1) === after.charCodeAt(after.length - suffix - 1)
  ) {
    suffix += 1;
  }
  if (
    suffix > 0 &&
    (isHighSurrogate(before.charCodeAt(before.length - suffix - 1)) ||
      isHighSurrogate(after.charCodeAt(after.length - suffix - 1)))
  ) {
    suffix -= 1;
  }
  if (suffix && (before.slice(before.length - suffix - 1, before.length - suffix + 1) === "\r\n" || after.slice(after.length - suffix - 1, after.length - suffix + 1) === "\r\n")) suffix--;

  return {
    start: prefix,
    end: before.length - suffix,
    text: after.slice(prefix, after.length - suffix),
  };
}

export function formatDuration(milliseconds: number): string {
  if (milliseconds < 1000) {
    return `${Math.max(1, Math.round(milliseconds))} ms`;
  }
  const decimals = milliseconds >= 10_000 ? 1 : 2;
  return `${(milliseconds / 1000).toFixed(decimals)} s`;
}

export function targetPlatformFor(platform: string, architecture: string): string {
  const targets: Record<string, string> = {
    "win32-x64": "win32-x64",
    "linux-x64": "linux-x64",
    "darwin-x64": "darwin-x64",
    "darwin-arm64": "darwin-arm64",
  };
  const key = `${platform}-${architecture}`;
  const target = targets[key];
  if (!target) {
    throw new Error(`tift does not bundle a runtime for ${key}.`);
  }
  return target;
}

function isHighSurrogate(value: number): boolean {
  return value >= 0xd800 && value <= 0xdbff;
}

function installedExecutable(platform: string, environment: NodeJS.ProcessEnv): string | undefined {
  const pathValue = environment.PATH || environment.Path || "";
  const pathApi = platform === "win32" ? path.win32 : path.posix;
  const separator = platform === "win32" ? ";" : ":";
  const name = platform === "win32" ? "tift.exe" : "tift";
  for (const entry of pathValue.split(separator)) {
    if (!entry) continue;
    const candidate = pathApi.join(entry, name);
    try {
      if (!statSync(candidate).isFile()) continue;
      if (platform !== "win32") accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      continue;
    }
  }
  return undefined;
}

export function executablePath(
  extensionRoot: string,
  override: string,
  platform = process.platform,
  arch = process.arch,
  environment: NodeJS.ProcessEnv = process.env,
): string {
  const requested = override.trim();
  if (requested) {
    if (!path.isAbsolute(requested)) throw new Error("tift.executablePath must be an absolute path.");
    return requested;
  }
  const installed = installedExecutable(platform, environment);
  if (installed) return installed;
  targetPlatformFor(platform, arch);
  return path.join(extensionRoot, "resources", "bin", platform === "win32" ? "tift.exe" : "tift");
}
