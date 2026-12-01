const vscode = require('vscode');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');

async function waitForSaveParticipants(root) {
  const probeFile = path.join(root, 'save-readiness.txt');
  await fs.writeFile(probeFile, 'starting\n');
  const probe = await vscode.workspace.openTextDocument(vscode.Uri.file(probeFile));
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const edit = new vscode.WorkspaceEdit();
    edit.replace(probe.uri, new vscode.Range(probe.positionAt(0), probe.positionAt(probe.getText().length)), `ready ${attempt}   \n`);
    assert.ok(await vscode.workspace.applyEdit(edit));
    assert.ok(await probe.save());
    if (await fs.readFile(probeFile, 'utf8') === `ready ${attempt}\n`) return;
    await delay(250);
  }
  assert.fail('VS Code save participants did not start');
}

exports.run = async () => {
  const [first, second] = vscode.workspace.workspaceFolders;
  const cli = path.resolve(__dirname, '../resources/bin', process.platform === 'win32' ? 'tift.exe' : 'tift');
  const root = first.uri.fsPath;
  await waitForSaveParticipants(root);
  const file = path.join(root, 'chapter.tex');
  const command = (args, input) => execFileSync(cli, args, { input, cwd: root, encoding: 'utf8' });
  const direct = (name, text, args = []) => command([...args, '-', '--stdin-filename', name], text);
  const seed = '% original on disk\n';
  await fs.writeFile(file, seed);
  await fs.writeFile(path.join(root, 'base.toml'), '[indent]\nwidth = 6\n');
  await fs.writeFile(path.join(root, 'tift.toml'), 'extend = "base.toml"\n[[overrides]]\nfiles = ["chapter.tex"]\n[overrides.indent]\nwidth = 3\n');
  await fs.writeFile(path.join(second.uri.fsPath, 'tift.toml'), '[indent]\nwidth = 2\n');
  const extension = vscode.extensions.getExtension('primex06.tift-vscode');
  await extension.activate();
  const options = { tabSize: 8, insertSpaces: false };

  async function apply(document, edits) {
    assert.ok(edits?.length, `expected formatting edits for ${document.fileName}`);
    const change = new vscode.WorkspaceEdit();
    change.set(document.uri, edits);
    assert.ok(await vscode.workspace.applyEdit(change));
  }
  async function assertFormats(document, expected, selection) {
    const edits = selection
      ? await vscode.commands.executeCommand('vscode.executeFormatRangeProvider', document.uri, selection, options)
      : await vscode.commands.executeCommand('vscode.executeFormatDocumentProvider', document.uri, options);
    await apply(document, edits);
    assert.equal(document.getText(), expected);
  }

  await fs.writeFile(path.join(root, 'main.tex'), '\\documentclass{article}\n\\newenvironment{questions}{\\begin{enumerate}}{\\end{enumerate}}\n\\begin{document}\n\\input{chapter}\n\\end{document}\n');
  const source = '% !TEX root = main.tex\n\\begin{questions}\n\\item 中文😀\ncontinuation\n\\end{questions}\n';
  const document = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
  const editor = await vscode.window.showTextDocument(document);
  await editor.edit(builder => builder.replace(new vscode.Range(document.positionAt(0), document.positionAt(seed.length)), source));
  await vscode.commands.executeCommand('tift.checkCurrentDocument');
  assert.equal(document.getText(), source);
  await assertFormats(document, direct(file, source, ['--lines', '3']), new vscode.Range(2, 0, 3, 0));
  assert.equal(await fs.readFile(file, 'utf8'), seed);
  const saveSettings = vscode.workspace.getConfiguration('editor', document);
  assert.equal(saveSettings.get('formatOnSave'), true);
  assert.equal(saveSettings.get('defaultFormatter'), extension.id);
  assert.equal(saveSettings.get('formatOnSaveMode'), 'file');
  assert.ok(document.isDirty, 'selection formatting leaves the document unsaved');
  assert.ok(await document.save(), 'the LaTeX document saves successfully');
  const expected = direct(file, source);
  assert.equal(await fs.readFile(file, 'utf8'), expected, 'format on save writes the full CLI output');
  assert.equal(document.getText(), expected);
  await vscode.commands.executeCommand('tift.showEffectiveConfiguration');
  const effectiveConfiguration = vscode.window.activeTextEditor.document.getText();
  assert.match(effectiveConfiguration, /Matched overrides: 1/);
  assert.match(effectiveConfiguration, /base\.toml/);
  assert.match(effectiveConfiguration, /columns = 64/, 'global tift.toml fills a project-unset preference');
  assert.match(effectiveConfiguration, /width = 3/, 'the project file override takes precedence');
  assert.match(effectiveConfiguration, /wrap = true/, 'workspace extension settings override user settings');
  const secondFile = path.join(second.uri.fsPath, 'refs.bib');
  const bib = '@article{k,title={Title},year={2024}}\n';
  await fs.writeFile(secondFile, bib);
  const bibliography = await vscode.workspace.openTextDocument(vscode.Uri.file(secondFile));
  await vscode.window.showTextDocument(bibliography);
  await assertFormats(bibliography, direct(secondFile, bib));
  await vscode.commands.executeCommand('tift.checkWorkspaceFormatting');
  await vscode.commands.executeCommand('tift.clearCache');
  await vscode.commands.executeCommand('tift.showOutput');
  assert.equal(await fs.readFile(secondFile, 'utf8'), bib);
  const legacyFile = path.join(root, 'legacy.tex');
  const legacy = Buffer.from('% !TeX encoding = windows-1252\n\\begin{itemize}\n\\item Caf\xe9\n\\end{itemize}\n', 'latin1');
  await fs.writeFile(legacyFile, legacy);
  const legacyDocument = await vscode.workspace.openTextDocument(vscode.Uri.file(legacyFile), { encoding: 'windows1252' });
  await vscode.window.showTextDocument(legacyDocument);
  const formattedLegacy = execFileSync(cli, ['-', '--stdin-filename', legacyFile], { cwd: root, input: legacy }).toString('latin1');
  await assertFormats(legacyDocument, formattedLegacy);
  assert.ok((await fs.readFile(legacyFile)).equals(legacy));
  const unsaved = await vscode.workspace.openTextDocument({ language: 'latex', content: '\\begin{itemize}\n\\item draft\n\\end{itemize}\n' });
  await vscode.window.showTextDocument(unsaved);
  const edits = await vscode.commands.executeCommand('vscode.executeFormatDocumentProvider', unsaved.uri, options);
  assert.ok(edits?.length, 'untitled LaTeX has a formatter');
  console.log('Editor integration passed: dirty buffer, root comment, partial selection, inherited override, format on save, BibTeX, multi-root check, legacy encoding, untitled buffer.');
};
