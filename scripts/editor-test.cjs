const { runTests } = require('@vscode/test-electron');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

async function main() {
  const root = path.resolve(__dirname, '..');
  const parent = await fs.realpath(process.env.TIFT_TEST_TEMP || os.tmpdir());
  const temporary = await fs.mkdtemp(path.join(parent, 'tift-editor-'));
  try {
    const folders = ['Paper One', 'Paper Two'];
    for (const name of folders) await fs.mkdir(path.join(temporary, name));
    const profile = path.join(temporary, 'profile');
    await fs.mkdir(path.join(profile, 'User'), { recursive: true });
    await fs.writeFile(path.join(profile, 'User', 'settings.json'), JSON.stringify({
      ...(process.env.TIFT_EXECUTABLE ? { 'tift.executablePath': process.env.TIFT_EXECUTABLE } : {}),
      'tift.format.wrapComments': false,
    }));
    const globalConfig = path.join(temporary, 'global-config');
    await fs.mkdir(globalConfig);
    await fs.writeFile(path.join(globalConfig, 'tift.toml'), '[indent]\nwidth = 2\n[layout]\ncolumns = 64\n[math]\ncolumns = 100\n');
    const workspace = path.join(temporary, 'projects.code-workspace');
    await fs.writeFile(workspace, JSON.stringify({ folders: folders.map(name => ({ path: name })), settings: {
      '[latex]': { 'editor.defaultFormatter': 'PrimeX-06.tift-vscode', 'editor.formatOnSave': true, 'editor.formatOnSaveMode': 'file' },
      '[plaintext]': { 'files.trimTrailingWhitespace': true },
      'tift.format.wrapComments': true,
      'tift.format.layoutColumns': 96,
      'tift.format.alignmentEnabled': false,
      'files.autoSave': 'off', 'editor.tabSize': 8,
    } }));
    await runTests({
      version: '1.110.0',
      vscodeExecutablePath: process.env.VSCODE_EXECUTABLE_PATH || undefined,
      extensionDevelopmentPath: root,
      extensionTestsPath: path.join(root, 'test/editor.cjs'),
      launchArgs: [workspace, '--disable-extensions', '--disable-gpu', '--disable-workspace-trust', '--skip-welcome', '--skip-release-notes', `--extensions-dir=${path.join(temporary, 'extensions')}`, `--user-data-dir=${profile}`],
      extensionTestsEnv: { TIFT_TEST_ROOT: temporary, TIFT_CONFIG_HOME: globalConfig, TIFT_CACHE_HOME: path.join(temporary, 'cache') },
    });
  } catch (error) {
    const logDirectory = path.join(temporary, 'profile', 'logs');
    const logs = await fs.readdir(logDirectory, { recursive: true }).catch(() => []);
    for (const log of logs.filter(name => /(?:^|[-/\\])Tift\.log$/i.test(name))) {
      console.error(await fs.readFile(path.join(logDirectory, log), 'utf8').catch(() => ''));
    }
    throw error;
  } finally {
    const candidate = await fs.realpath(temporary);
    if (path.dirname(candidate) !== parent || !path.basename(candidate).startsWith('tift-editor-')) throw new Error('Unexpected test directory');
    await fs.rm(candidate, { recursive: true, force: true, maxRetries: 6, retryDelay: 500 });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
