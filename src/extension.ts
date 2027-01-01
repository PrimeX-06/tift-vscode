import * as vscode from "vscode";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import {
  createTemporaryConfig,
  personalConfigurationPath,
  resolveEffectiveConfiguration,
  type EditorFormatPreferences,
  type EffectiveConfiguration,
} from "./configuration";
import {
  buildStdinArguments,
  documentRangeToLineRange,
  executablePath,
  formatDuration,
  isSupportedFileName,
  supportedExtensions,
} from "./core";
import { runTift } from "./process";
import { formatEdits } from "./formatEdits";

function bufferLocation(document: vscode.TextDocument) {
  const folder = vscode.workspace.getWorkspaceFolder(document.uri);
  if (document.uri.scheme === "file" && isSupportedFileName(document.fileName)) {
    return { filename: document.uri.fsPath, cwd: folder?.uri.fsPath ?? path.dirname(document.uri.fsPath) };
  }
  if (document.uri.scheme === "untitled") {
    if (path.isAbsolute(document.uri.fsPath) && isSupportedFileName(document.fileName)) {
      return { filename: document.uri.fsPath, cwd: folder?.uri.fsPath ?? path.dirname(document.uri.fsPath) };
    }
    const suffix = { latex: "tex", tex: "tex", bibtex: "bib" }[document.languageId];
    if (suffix) {
      const cwd = folder?.uri.fsPath ?? (vscode.workspace.workspaceFolders?.length === 1 ? vscode.workspace.workspaceFolders[0].uri.fsPath : tmpdir());
      return { filename: path.join(cwd, `${path.basename(document.fileName)}.${suffix}`), cwd };
    }
  }
  return undefined;
}

async function bufferCodec(document: vscode.TextDocument, source: string) {
  const encoding = document.encoding.toLowerCase();
  if (encoding === "utf8" || encoding === "utf8bom") {
    const bom = encoding === "utf8bom";
    return { encoding, input: bom ? "\uFEFF" + source : source, decode: async (bytes: Buffer) => {
      if (bom && !bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))) throw new Error("Missing UTF-8 BOM in formatter output.");
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bom ? bytes.subarray(3) : bytes);
    } };
  }
  const options = { encoding };
  const input = await vscode.workspace.encode(source, options);
  if (await vscode.workspace.decode(input, options) !== source) throw new Error(`Cannot represent this buffer in ${encoding}; document unchanged.`);
  return { encoding, input, decode: async (bytes: Buffer) => {
    const text = await vscode.workspace.decode(bytes, options);
    if (!bytes.equals(await vscode.workspace.encode(text, options))) throw new Error(`Invalid ${encoding} formatter output; document unchanged.`);
    return text;
  } };
}

function formatPreferences(settings: vscode.WorkspaceConfiguration): EditorFormatPreferences {
  return {
    indentStyle: settings.get("indentStyle", "spaces"),
    indentWidth: settings.get("indentWidth", 2),
    wrapMode: settings.get("wrapMode", "preserve"),
    layoutColumns: settings.get("layoutColumns", 88),
    alignmentEnabled: settings.get("alignmentEnabled", true),
    addStructuralBreaks: settings.get("addStructuralBreaks", true),
    wrapComments: settings.get("wrapComments", false),
    normalizeBibtex: settings.get("normalizeBibtex", true),
    bibtexNameCase: settings.get("bibtexNameCase", "preserve"),
    normalizeMathSpacing: settings.get("normalizeMathSpacing", true),
    finalNewline: settings.get("finalNewline", "always"),
  };
}

class TiftInvocationError extends Error {
  constructor(message: string, readonly stderr: string) {
    super(message);
  }
}

async function errorOffset(stderr: string, filename: string, source: string, codec: Awaited<ReturnType<typeof bufferCodec>>): Promise<number | undefined> {
  const prefix = `${filename}: error: `;
  const lines = stderr.split(/\r?\n/);
  for (const [index, line] of lines.entries()) {
    const detail = lines[index + 1] ?? "";
    const diagnostic = /^  line \d+, column \d+: /.test(detail) ? detail : line;
    const match = line.startsWith(prefix)
      ? / \[bytes (\d+)\.\.\d+\]$/.exec(diagnostic)
      : /^error: stdin: invalid UTF-8 at byte (\d+);/.exec(line);
    if (!match) continue;
    const offset = Number(match[1]);
    if (offset === 0) return 0;
    const input = typeof codec.input === "string" ? Buffer.from(codec.input) : Buffer.from(codec.input.buffer, codec.input.byteOffset, codec.input.byteLength);
    if (!Number.isSafeInteger(offset) || offset > input.length) return undefined;
    const before = await codec.decode(input.subarray(0, offset)).catch(() => undefined);
    if (before !== undefined && source.startsWith(before)) return before.length;
  }
  return undefined;
}

function byteCount(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KiB", "MiB", "GiB"];
  let value = bytes / 1024;
  let unit = units[0];
  for (let index = 1; value >= 1024 && index < units.length; index += 1) {
    value /= 1024;
    unit = units[index];
  }
  return `${value.toFixed(value < 10 ? 1 : 0)} ${unit}`;
}

export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel("Tift");
  context.subscriptions.push(output);
  const versions = new Map<string, Promise<string>>();
  const configurations = new Map<string, Promise<EffectiveConfiguration | undefined>>();
  const watchedSources = new Set<string>();
  const previewScheme = "tift-preview";
  const previewContents = new Map<string, string>();
  const extension = context.extension.packageJSON;
  output.appendLine(`Tift extension ${extension.version}; bundled fallback tift ${extension.tiftRuntimeVersion}.`);

  context.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider(previewScheme, {
      provideTextDocumentContent: uri => previewContents.get(uri.toString()) ?? "",
    }),
    vscode.window.tabGroups.onDidChangeTabs(({ closed }) => {
      for (const { input } of closed) {
        if (input instanceof vscode.TabInputTextDiff && input.original.scheme === previewScheme && input.modified.scheme === previewScheme) {
          previewContents.delete(input.original.toString());
          previewContents.delete(input.modified.toString());
        }
      }
    }),
  );

  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, -1);
  status.name = "tift formatter";
  status.command = "tift.showOutput";
  context.subscriptions.push(status);
  let statusTimer: NodeJS.Timeout | undefined;

  function hideStatus(): void {
    if (statusTimer) clearTimeout(statusTimer);
    statusTimer = undefined;
    status.hide();
  }

  function showStatus(text: string, color: vscode.ThemeColor, duration: number, tooltip: string): void {
    if (statusTimer) clearTimeout(statusTimer);
    status.text = text;
    status.color = color;
    status.tooltip = tooltip;
    status.show();
    statusTimer = setTimeout(hideStatus, duration);
  }

  function invalidateConfigurations(): void {
    configurations.clear();
  }

  function watchSourceFile(filename: string): void {
    const key = process.platform === "win32" ? filename.toLocaleLowerCase("en-US") : filename;
    if (watchedSources.has(key)) return;
    const directory = path.dirname(filename);
    try {
      const watcher = vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(vscode.Uri.file(directory), path.basename(filename)),
      );
      context.subscriptions.push(
        watcher,
        watcher.onDidChange(invalidateConfigurations),
        watcher.onDidCreate(invalidateConfigurations),
        watcher.onDidDelete(invalidateConfigurations),
      );
      watchedSources.add(key);
    } catch (error) {
      output.appendLine(`Could not watch configuration ${filename}: ${error}`);
    }
  }

  function watchWorkspaceFolder(folder: vscode.WorkspaceFolder): void {
    const key = `${folder.uri.toString()}|tift-config-glob`;
    if (watchedSources.has(key)) return;
    const watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(folder, "**/tift.toml"),
    );
    context.subscriptions.push(
      watcher,
      watcher.onDidChange(invalidateConfigurations),
      watcher.onDidCreate(invalidateConfigurations),
      watcher.onDidDelete(invalidateConfigurations),
    );
    watchedSources.add(key);
  }

  for (const folder of vscode.workspace.workspaceFolders ?? []) watchWorkspaceFolder(folder);
  const personalPath = personalConfigurationPath();
  if (personalPath) watchSourceFile(personalPath);
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration(event => {
      if (event.affectsConfiguration("tift.format") || event.affectsConfiguration("tift.executablePath")) {
        invalidateConfigurations();
      }
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(event => {
      invalidateConfigurations();
      for (const folder of event.added) watchWorkspaceFolder(folder);
    }),
  );

  const selector: vscode.DocumentSelector = [
    ...supportedExtensions.map(extension => ({ scheme: "file", pattern: `**/*.${extension}` })),
    ...["latex", "tex", "bibtex"].flatMap(language => ["file", "untitled"].map(scheme => ({ language, scheme }))),
  ];

  async function effectiveConfiguration(
    filename: string,
    cwd: string,
    preferences: EditorFormatPreferences,
    binary: string,
    token?: vscode.CancellationToken,
  ): Promise<EffectiveConfiguration | undefined> {
    const key = `${path.resolve(filename)}\0${path.resolve(cwd)}\0${binary}\0${JSON.stringify(preferences)}`;
    const cached = configurations.get(key);
    if (cached) return cached;
    const pending = resolveEffectiveConfiguration(binary, filename, cwd, preferences, token).then(result => {
      if (!result) configurations.delete(key);
      else {
        for (const source of result.sources) watchSourceFile(source);
        output.appendLine(`Configuration: ${filename} | ${result.resolutionMs.toFixed(3)} ms | ${result.settingsApplied.length} VS Code fallback(s) applied.`);
      }
      return result;
    }).catch(error => {
      configurations.delete(key);
      throw error;
    });
    configurations.set(key, pending);
    return pending;
  }

  async function invoke(
    action: string,
    filename: string,
    cwd: string,
    args: string[],
    input: string | Uint8Array,
    check = false,
    token?: vscode.CancellationToken,
    chapterContext = false,
    editorEncoding?: string,
  ) {
    if (token?.isCancellationRequested) return undefined;
    const config = vscode.workspace.getConfiguration("tift", vscode.Uri.file(filename));
    const binary = executablePath(context.extensionPath, config.get<string>("executablePath", ""));
    let version = versions.get(binary);
    if (!version) {
      version = runTift(binary, ["--version"], "", cwd).then(result => {
        if (result.error || result.exitCode !== 0 || !/^tift \S+/.test(result.stdout)) throw new Error(`${binary}: ${result.error?.message || result.stderr.trim() || "invalid --version response"}`);
        return result.stdout.trim();
      }).catch(error => { versions.delete(binary); throw error; });
      versions.set(binary, version);
    }
    const runtime = await version;
    if (token?.isCancellationRequested) return undefined;
    const result = await runTift(binary, args, input, cwd, token, chapterContext, editorEncoding);
    output.appendLine(`${action}: ${filename} | ${runtime} | ${binary} | ${result.durationMs.toFixed(3)} ms | ${result.cancelled ? "cancelled" : `exit ${result.exitCode ?? "unknown"}`}`);
    if (result.stderr.trim()) output.appendLine(result.stderr.trimEnd());
    if (check && result.stdout.trim()) output.appendLine(result.stdout.trimEnd());
    if (result.cancelled) return undefined;
    if (result.error || (result.exitCode !== 0 && !(check && result.exitCode === 1))) {
      throw new TiftInvocationError(`${action}: ${result.error?.message || result.stderr.trim() || `exit ${result.exitCode}`}`, result.stderr);
    }
    return result;
  }

  function failure(error: unknown): void {
    const detail = error instanceof Error ? error.message : String(error);
    output.appendLine(detail);
    showStatus("tift error", new vscode.ThemeColor("statusBarItem.errorForeground"), 5000, `${detail}\nClick to show the Tift output.`);
  }

  async function runFormatter(
    document: vscode.TextDocument,
    action: "Format" | "Preview" | "Pangu spacing",
    token?: vscode.CancellationToken,
    range?: vscode.Range,
    panguOnly = false,
  ) {
    const location = bufferLocation(document);
    if (!location || range?.isEmpty) return undefined;
    const started = performance.now();
    const revision = document.version;
    const source = document.getText();
    const editor = vscode.window.activeTextEditor;
    let codec: Awaited<ReturnType<typeof bufferCodec>> | undefined;
    const settings = vscode.workspace.getConfiguration("tift", vscode.Uri.file(location.filename));
    const preferences = formatPreferences(vscode.workspace.getConfiguration("tift.format", vscode.Uri.file(location.filename)));
    try {
      const config = await effectiveConfiguration(location.filename, location.cwd, preferences, executablePath(context.extensionPath, settings.get<string>("executablePath", "")), token);
      if (!config || token?.isCancellationRequested || document.isClosed || document.version !== revision) return undefined;
      if (config.excluded) {
        output.appendLine(`${action} skipped: ${location.filename} is excluded by tift configuration.`);
        return undefined;
      }
      const temporary = await createTemporaryConfig(config.toml);
      try {
        const lineRange = range && documentRangeToLineRange(range.start.line, range.start.character, range.end.line, range.end.character);
        const args = buildStdinArguments(location.filename, {
          panguOnly,
          lineRange,
          trace: settings.get("trace", false),
          configPath: temporary.path,
        });
        codec = await bufferCodec(document, source);
        const result = await invoke(action, location.filename, location.cwd, args, codec.input, false, token, !panguOnly, codec.encoding);
        if (!result || token?.isCancellationRequested || document.isClosed || document.version !== revision) return undefined;
        const formatted = await codec.decode(result.bytes);
        if (token?.isCancellationRequested || document.isClosed || document.version !== revision) return undefined;
        const elapsed = performance.now() - started;
        output.appendLine(`${action} ${source !== formatted ? "changed" : "unchanged"}: ${elapsed.toFixed(3)} ms total.`);
        return { source, formatted, revision, elapsed, filename: location.filename, settings };
      } finally {
        await temporary.dispose();
      }
    } catch (error) {
      if (token?.isCancellationRequested) return undefined;
      failure(error);
      if (action === "Format" && settings.get("jumpToError", false) && error instanceof TiftInvocationError && codec && editor?.document === document) {
        const offset = await errorOffset(error.stderr, location.filename, source, codec);
        if (offset !== undefined && !token?.isCancellationRequested && !document.isClosed && document.version === revision && vscode.window.activeTextEditor === editor) {
          const position = document.positionAt(offset);
          editor.selection = new vscode.Selection(position, position);
          editor.revealRange(editor.selection, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
        }
      }
      return undefined;
    }
  }

  async function format(document: vscode.TextDocument, token: vscode.CancellationToken, range?: vscode.Range): Promise<vscode.TextEdit[]> {
    try {
      const result = await runFormatter(document, "Format", token, range);
      if (!result || token.isCancellationRequested || document.isClosed || document.version !== result.revision) return [];
      const { source, formatted, elapsed, settings } = result;
      const replacements = formatEdits(source, formatted.replace(/\r\n|\n/g, document.eol === vscode.EndOfLine.CRLF ? "\r\n" : "\n"));
      if (settings.get("showFormatTime", true)) {
        showStatus(`tift ${formatDuration(elapsed)}`, new vscode.ThemeColor("charts.green"), 3000, `Formatting completed in ${formatDuration(elapsed)}. Click to show the Tift output.`);
      } else {
        hideStatus();
      }
      const edits = replacements.map(edit => vscode.TextEdit.replace(new vscode.Range(document.positionAt(edit.start), document.positionAt(edit.end)), edit.text));
      if (!range && formatted.includes("\n")) {
        const eol = formatted.includes("\r\n") ? vscode.EndOfLine.CRLF : vscode.EndOfLine.LF;
        if (eol !== document.eol) edits.push(vscode.TextEdit.setEndOfLine(eol));
      }
      return edits;
    } catch (error) {
      if (!token.isCancellationRequested) failure(error);
      return [];
    }
  }

  async function applyPanguSpacing(): Promise<void> {
    const document = vscode.window.activeTextEditor?.document;
    if (!document || !bufferLocation(document)) {
      const message = "Open a TeX document first.";
      output.appendLine(message);
      showStatus("tift no document", new vscode.ThemeColor("statusBarItem.warningForeground"), 3000, message);
      return;
    }

    const result = await runFormatter(document, "Pangu spacing", undefined, undefined, true);
    if (!result || document.isClosed || document.version !== result.revision) return;
    const replacements = formatEdits(result.source, result.formatted);
    if (!replacements.length) {
      void vscode.window.showInformationMessage("Tift found no Pangu spacing changes.");
      return;
    }

    const edit = new vscode.WorkspaceEdit();
    edit.set(document.uri, replacements.map(replacement => vscode.TextEdit.replace(
      new vscode.Range(document.positionAt(replacement.start), document.positionAt(replacement.end)),
      replacement.text,
    )));
    if (document.isClosed || document.version !== result.revision) return;
    await vscode.workspace.applyEdit(edit);
  }

  async function previewFormatting(): Promise<void> {
    const document = vscode.window.activeTextEditor?.document;
    if (!document || !bufferLocation(document)) {
      const message = "Open a TeX or BibTeX document first.";
      output.appendLine(message);
      showStatus("tift no document", new vscode.ThemeColor("statusBarItem.warningForeground"), 3000, message);
      return;
    }

    try {
      const result = await runFormatter(document, "Preview");
      if (!result || document.isClosed || document.version !== result.revision) return;
      if (result.source === result.formatted) {
        void vscode.window.showInformationMessage("Tift found no formatting changes to preview.");
        return;
      }

      const pair = randomUUID();
      const basename = path.basename(result.filename);
      const before = vscode.Uri.from({ scheme: previewScheme, path: `/${pair}/before/${basename}` });
      const after = vscode.Uri.from({ scheme: previewScheme, path: `/${pair}/after/${basename}` });
      previewContents.set(before.toString(), result.source);
      previewContents.set(after.toString(), result.formatted);
      try {
        await vscode.commands.executeCommand(
          "vscode.diff", before, after, `${basename} — Tift formatting preview`, { preview: true },
        );
      } catch (error) {
        previewContents.delete(before.toString());
        previewContents.delete(after.toString());
        throw error;
      }
    } catch (error) {
      failure(error);
    }
  }

  function documentCommand(check: boolean) {
    return async () => {
      const document = vscode.window.activeTextEditor?.document;
      const location = document && bufferLocation(document);
      if (!location || !document) {
        const message = "Open a TeX or BibTeX document first.";
        output.appendLine(message);
        showStatus("tift no document", new vscode.ThemeColor("statusBarItem.warningForeground"), 3000, message);
        return;
      }
      try {
        const settings = vscode.workspace.getConfiguration("tift", vscode.Uri.file(location.filename));
        const preferences = formatPreferences(vscode.workspace.getConfiguration("tift.format", vscode.Uri.file(location.filename)));
        const config = await effectiveConfiguration(location.filename, location.cwd, preferences, executablePath(context.extensionPath, settings.get<string>("executablePath", "")));
        if (!config) return;
        if (check) {
          if (config.excluded) {
            output.appendLine(`${path.basename(location.filename)}: excluded by tift configuration.`);
            return;
          }
          const revision = document.version;
          const temporary = await createTemporaryConfig(config.toml);
          try {
            const codec = await bufferCodec(document, document.getText());
            const result = await invoke("Check buffer", location.filename, location.cwd,
              buildStdinArguments(location.filename, { check: true, trace: settings.get("trace", false), configPath: temporary.path }), codec.input, true, undefined, true, codec.encoding);
            if (result && !document.isClosed && document.version === revision) {
              const message = `${path.basename(location.filename)}: ${result.exitCode === 1 ? "formatting changes needed" : "already formatted"}.`;
              output.appendLine(message);
            }
          } finally {
            await temporary.dispose();
          }
        } else {
          await vscode.window.showTextDocument(await vscode.workspace.openTextDocument({ language: "toml", content: config.display }), { preview: true });
        }
      } catch (error) { failure(error); }
    };
  }

  async function checkWorkspace(): Promise<void> {
    const folders = vscode.workspace.workspaceFolders;
    if (!folders?.length) {
      const message = "Open a workspace folder first.";
      output.appendLine(message);
      showStatus("tift no workspace", new vscode.ThemeColor("statusBarItem.warningForeground"), 3000, message);
      return;
    }
    output.show(true);
    const patterns = `**/*.{${supportedExtensions.join(",")}}`;
    const files = await vscode.workspace.findFiles(patterns);
    const summary = { checked: 0, changed: 0, excluded: 0, failed: 0 };
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: "Tift: checking workspace formatting", cancellable: true }, async (progress, token) => {
      for (let index = 0; index < files.length; index += 1) {
        if (token.isCancellationRequested) break;
        const uri = files[index];
        const folder = vscode.workspace.getWorkspaceFolder(uri);
        if (!folder) continue;
        progress.report({ message: `${path.basename(uri.fsPath)} (${index + 1}/${files.length})`, increment: files.length ? 100 / files.length : 0 });
        try {
          const document = await vscode.workspace.openTextDocument(uri);
          const location = bufferLocation(document);
          if (!location) continue;
          const settings = vscode.workspace.getConfiguration("tift", uri);
          const preferences = formatPreferences(vscode.workspace.getConfiguration("tift.format", uri));
          const config = await effectiveConfiguration(location.filename, location.cwd, preferences, executablePath(context.extensionPath, settings.get<string>("executablePath", "")), token);
          if (!config || token.isCancellationRequested) break;
          if (config.excluded) {
            summary.excluded += 1;
            output.appendLine(`Check skipped: ${location.filename} is excluded by tift configuration.`);
            continue;
          }
          const temporary = await createTemporaryConfig(config.toml);
          try {
            const codec = await bufferCodec(document, document.getText());
            const result = await invoke("Check workspace buffer", location.filename, location.cwd,
              buildStdinArguments(location.filename, { check: true, trace: settings.get("trace", false), configPath: temporary.path }), codec.input, true, token, false, codec.encoding);
            if (!result) continue;
            summary.checked += 1;
            if (result.exitCode === 1) summary.changed += 1;
            output.appendLine(`${location.filename}: ${result.exitCode === 1 ? "formatting changes needed" : "clean"}.`);
          } finally {
            await temporary.dispose();
          }
        } catch (error) {
          summary.failed += 1;
          output.appendLine(`${uri.fsPath}: failed: ${error}`);
        }
      }
    });
    output.appendLine(`Workspace check: ${summary.checked} checked, ${summary.changed} need formatting, ${summary.excluded} excluded, ${summary.failed} failed.`);
  }

  async function clearCache(): Promise<void> {
    const folders = vscode.workspace.workspaceFolders;
    const active = vscode.window.activeTextEditor?.document;
    const targets = folders?.length
      ? folders.map(folder => ({ name: folder.name, cwd: folder.uri.fsPath }))
      : active && bufferLocation(active)
        ? [{ name: path.dirname(active.fileName), cwd: path.dirname(active.fileName) }]
        : [];
    if (!targets.length) {
      const message = "Open a workspace folder or TeX/BibTeX document first.";
      output.appendLine(message);
      showStatus("tift no workspace", new vscode.ThemeColor("statusBarItem.warningForeground"), 3000, message);
      return;
    }
    try {
      let freed = 0;
      for (const target of targets) {
        const result = await invoke("Clear cache", target.cwd, target.cwd, ["--clear-cache"], "");
        if (!result) continue;
        const match = result.stdout.match(/Freed (\d+) bytes/);
        if (match) freed += Number(match[1]);
      }
      const message = `Tift cache cleared · ${byteCount(freed)} freed.`;
      output.appendLine(message);
      showStatus("tift cache cleared", new vscode.ThemeColor("charts.green"), 3000, `${message}\nClick to show the Tift output.`);
    } catch (error) { failure(error); }
  }

  context.subscriptions.push(
    vscode.languages.registerDocumentFormattingEditProvider(selector, { provideDocumentFormattingEdits: (doc, _options, token) => format(doc, token) }),
    vscode.languages.registerDocumentRangeFormattingEditProvider(selector, { provideDocumentRangeFormattingEdits: (doc, range, _options, token) => format(doc, token, range) }),
    vscode.commands.registerCommand("tift.showEffectiveConfiguration", documentCommand(false)),
    vscode.commands.registerCommand("tift.checkCurrentDocument", documentCommand(true)),
    vscode.commands.registerCommand("tift.previewFormattingChanges", previewFormatting),
    vscode.commands.registerCommand("tift.applyPanguSpacing", applyPanguSpacing),
    vscode.commands.registerCommand("tift.checkWorkspaceFormatting", checkWorkspace),
    vscode.commands.registerCommand("tift.clearCache", clearCache),
    vscode.commands.registerCommand("tift.showOutput", () => output.show(true)),
  );
}
