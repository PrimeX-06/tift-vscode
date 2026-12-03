const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp, readFile, rm, writeFile } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const binary = process.env.TIFT_EXECUTABLE || path.resolve('resources/bin', process.platform === 'win32' ? 'tift.exe' : 'tift');
const run = (args, cwd, input = '') => spawnSync(binary, args, { cwd, input, encoding: 'utf8', windowsHide: true });

test('uses the editor codec after magic comments and project encodings', async () => {
  const directory = await mkdtemp(path.join(process.env.TIFT_TEST_TEMP || os.tmpdir(), 'tift-editor-codec-'));
  try {
    for (const [project, comment, editor, expected] of [
      ['', '', 'windows1252', 'windows-1252'],
      ['GBK', '', 'windows1252', 'GBK'],
      ['GBK', '% !TeX encoding = windows-1251\n', 'windows1252', 'windows-1251'],
    ]) {
      await writeFile(path.join(directory, 'tift.toml'), project ? `[project]\nencoding="${project}"\n` : '');
      const input = Buffer.from(`${comment}\\begin{quote}\nbody\n\\end{quote}\n`);
      const result = spawnSync(binary, ['--trace', '--stdin-filename', 'paper.tex', '-'], {
        cwd: directory, input, env: { ...process.env, TIFT_EDITOR_ENCODING: editor }, windowsHide: true,
      });
      assert.equal(result.status, 0, result.stderr.toString());
      assert.ok(result.stderr.toString().includes(`input encoding: ${expected}`), result.stderr.toString());
      assert.equal(result.stdout.toString(), input.toString().replace('body', '  body'));
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('real CLI uses stdin identity, project overrides, selections, and read-only checks', async () => {
  const parent = await require('node:fs/promises').realpath(process.env.TIFT_TEST_TEMP || os.tmpdir());
  const directory = await mkdtemp(path.join(parent, 'tift-vscode-'));
  try {
    await writeFile(path.join(directory, 'tift.toml'), '[indent]\nwidth = 4\n\n[[overrides]]\nfiles = ["slides/**/*.tex"]\n\n[overrides.indent]\nwidth = 2\n');
    const source = String.raw`\begin{itemize}` + '\n' + String.raw`\item one` + '\n' + String.raw`\begin{itemize}` + '\n' + String.raw`\item two` + '\n' + String.raw`\end{itemize}` + '\n' + String.raw`\end{itemize}` + '\n';
    const file = path.join(directory, 'slides', 'chapter.tex');
    const workspace = path.dirname(file);
    await require('node:fs/promises').mkdir(workspace, { recursive: true });
    await writeFile(file, source);

    const formatted = run(['-', '--stdin-filename', file], directory, source);
    assert.equal(formatted.status, 0, formatted.stderr);
    assert.notEqual(formatted.stdout, source);
    assert.equal(await readFile(file, 'utf8'), source);
    assert.equal(run(['--check', '-', '--stdin-filename', file], directory, formatted.stdout).status, 0);

    const config = run(['--show-config', file], directory);
    assert.equal(config.status, 0, config.stderr);
    assert.match(config.stdout, /Matched overrides: 1/);
    assert.match(config.stdout, /width = 2/);

    const selection = run(['--lines', '4', '-', '--stdin-filename', file], directory, source);
    assert.equal(selection.status, 0, selection.stderr);
    assert.equal(selection.stdout, source.replace('\\item two', '      \\item two'));
    assert.equal(run(['--check', '.'], directory).status, 1);
    assert.equal(await readFile(file, 'utf8'), source);

    const bib = run(['-', '--stdin-filename', path.join(directory, 'refs.bib')], directory, '@article{k,title={Hello},year={2024}}');
    assert.equal(bib.status, 0, bib.stderr);
    assert.match(bib.stdout, /@article/);
  } finally {
    assert.equal(path.dirname(await require('node:fs/promises').realpath(directory)), parent);
    await rm(directory, { recursive: true, force: true });
  }
});
