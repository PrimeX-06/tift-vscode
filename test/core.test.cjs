const test = require('node:test');
const assert = require('node:assert/strict');
const { buildStdinArguments, documentRangeToLineRange, executablePath, formatDuration, isSupportedFileName, minimalTextReplacement, targetPlatformFor } = require('../out/core.js');

test('recognizes tift source types case-insensitively', () => {
  for (const file of ['paper.TEX', 'chapter.ltx', 'style.sty', 'index.bst', 'refs.bib', 'source.fdd']) assert.equal(isSupportedFileName(file), true, file);
  for (const file of ['paper.tex.bak', 'readme.md', 'file', 'dir.tex/name']) assert.equal(isSupportedFileName(file), false, file);
});

test('uses whole-document stdin with actual identity and optional flags', () => {
  assert.deepEqual(buildStdinArguments('C:\\work\\paper.tex'), ['-', '--stdin-filename', 'C:\\work\\paper.tex']);
  assert.deepEqual(buildStdinArguments('/work/paper.tex', { check: true, trace: true, lineRange: '3-5' }), ['--check', '--trace', '--lines', '3-5', '-', '--stdin-filename', '/work/paper.tex']);
  assert.deepEqual(buildStdinArguments('/work/paper.tex', { panguOnly: true }), ['--pangu-only', '-', '--stdin-filename', '/work/paper.tex']);
});

test('maps editor selections to one-based inclusive source lines', () => {
  assert.equal(documentRangeToLineRange(0, 0, 0, 1), '1');
  assert.equal(documentRangeToLineRange(1, 0, 4, 0), '2-4');
  assert.equal(documentRangeToLineRange(1, 0, 4, 2), '2-5');
  assert.equal(documentRangeToLineRange(4, 0, 1, 0), '2-4');
  assert.equal(documentRangeToLineRange(3, 2, 3, 2), undefined);
});

test('builds one replacement while retaining Unicode and CRLF boundaries', () => {
  assert.deepEqual(minimalTextReplacement('α\r\nb', 'α\r\n猫'), { start: 3, end: 4, text: '猫' });
  assert.deepEqual(minimalTextReplacement('x😀y', 'x😎y'), { start: 1, end: 3, text: '😎' });
  assert.equal(minimalTextReplacement('same', 'same'), undefined);
});

test('formats duration and rejects unsupported runtimes or relative overrides', () => {
  assert.equal(formatDuration(0.2), '1 ms');
  assert.equal(formatDuration(999.6), '1000 ms');
  assert.equal(formatDuration(1000), '1.00 s');
  assert.equal(formatDuration(15000), '15.0 s');
  assert.equal(targetPlatformFor('darwin', 'arm64'), 'darwin-arm64');
  assert.throws(() => targetPlatformFor('linux', 'arm64'), /does not bundle/);
  assert.throws(() => executablePath('C:\\extension', 'tift.exe'), /absolute path/);
  assert.equal(executablePath('extension', '', 'win32', 'x64', { PATH: '' }), require('node:path').join('extension', 'resources', 'bin', 'tift.exe'));
});
