const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp, mkdir, readFile, rm, writeFile } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { parse } = require('smol-toml');
const { personalConfigurationPath, resolveEffectiveConfiguration, createTemporaryConfig } = require('../out/configuration.js');

const binary = process.env.TIFT_EXECUTABLE || path.resolve('resources/bin', process.platform === 'win32' ? 'tift.exe' : 'tift');

test('resolves project TOML, global TOML, and editor fallbacks by key', async () => {
  const parent = await require('node:fs/promises').realpath(process.env.TIFT_TEST_TEMP || os.tmpdir());
  const directory = await mkdtemp(path.join(parent, 'tift-vscode-config-'));
  const previousConfigHome = process.env.TIFT_CONFIG_HOME;
  const globalConfig = path.join(directory, 'global', 'tift.toml');
  const project = path.join(directory, 'project');
  const file = path.join(project, 'slides', 'chapter.tex');
  const isolated = path.join(directory, 'isolated');
  try {
    await mkdir(path.dirname(globalConfig), { recursive: true });
    await mkdir(path.dirname(file), { recursive: true });
    await mkdir(isolated);
    await writeFile(path.join(directory, 'global', 'base.toml'), '[layout]\ncolumns = 55\n[math]\ncolumns = 100\n[tikz]\ncolumns = 120\n');
    await writeFile(globalConfig, 'extend = "base.toml"\n[indent]\nstyle = "tabs"\nwidth = 2\n[wrap]\nmode = "wrap"\n[alignment]\nenabled = false\n[bibtex]\ncolumns = 110\nname-case = "lower"\n[output]\nfinal-newline = "never"\n');
    await writeFile(path.join(directory, 'tift.toml'), '[indent]\nwidth = 9\n');
    await writeFile(path.join(project, 'tift.toml'), '[indent]\nwidth = 3\n[alignment]\nenabled = true\n[[overrides]]\nfiles = ["slides/**/*.tex"]\n[overrides.layout]\ncolumns = 74\n[overrides.math]\ncolumns = 90\n');
    await writeFile(file, '% unchanged on disk\n');
    process.env.TIFT_CONFIG_HOME = path.dirname(globalConfig);

    const preferences = {
      indentStyle: 'spaces', indentWidth: 8, wrapMode: 'stable', layoutColumns: 96,
      alignmentEnabled: false, addStructuralBreaks: false, wrapComments: true,
      normalizeBibtex: false, bibtexNameCase: 'upper', normalizeMathSpacing: false,
      finalNewline: 'always',
    };
    const resolved = await resolveEffectiveConfiguration(binary, file, project, preferences);
    assert.ok(resolved);
    const config = parse(resolved.toml);
    assert.equal(config.indent.width, 3, 'project tift.toml wins');
    assert.equal(config.indent.style, 'tabs', 'global tift.toml wins over editor preferences');
    assert.equal(config.wrap.mode, 'wrap', 'global tift.toml supplies the missing project preference');
    assert.equal(config.layout.columns, 74, 'a matching project override has highest priority');
    assert.ok(!Object.hasOwn(config.wrap, 'columns'));
    assert.equal(config.math.columns, 90);
    assert.equal(config.tikz.columns, 120);
    assert.equal(config.bibtex.columns, 110);
    assert.equal(resolved.matchedOverrides, 1);
    assert.equal(config.alignment.enabled, true, 'explicit false in the global config does not replace a project value');
    assert.equal(config.bibtex['name-case'], 'lower');
    assert.equal(config.output['final-newline'], 'never');
    assert.equal(config.comments.wrap, true, 'the resolved workspace editor setting applies when TOML omits a key');
    assert.equal(config.math.spacing, false, 'explicit editor false values are preserved');
    assert.equal(resolved.excluded, false);
    assert.ok(resolved.sources.some(source => source.endsWith(path.join('global', 'tift.toml'))));
    assert.ok(resolved.sources.some(source => source.endsWith(path.join('project', 'tift.toml'))));
    assert.ok(resolved.settingsApplied.includes('comments.wrap'));

    const outsideProjectFile = path.join(isolated, 'chapter.tex');
    await writeFile(outsideProjectFile, '% unchanged on disk\n');
    const isolatedConfig = await resolveEffectiveConfiguration(binary, outsideProjectFile, isolated, preferences);
    assert.ok(isolatedConfig);
    const isolatedValues = parse(isolatedConfig.toml);
    assert.equal(isolatedValues.indent.width, 2, 'a parent project config is outside the workspace boundary');
    assert.equal(isolatedValues.layout.columns, 55);
    assert.equal(isolatedValues.math.columns, 100);
    assert.equal(isolatedValues.alignment.enabled, false);
    assert.ok(!isolatedConfig.sources.some(source => source === path.join(directory, 'tift.toml')));

    const temporary = await createTemporaryConfig(resolved.toml);
    try {
      const source = '\\begin{itemize}\n\\item first\n\\end{itemize}\n';
      const output = execFileSync(binary, ['--config', temporary.path, '-', '--stdin-filename', file], {
        cwd: project,
        input: source,
        encoding: 'utf8',
      });
      assert.match(output, /\t\\item first/, 'the composed config reaches the formatter');
      assert.equal(await readFile(file, 'utf8'), '% unchanged on disk\n');
    } finally {
      await temporary.dispose();
    }

    await writeFile(globalConfig, '[wrap]\ncolumns = 55\n');
    await assert.rejects(resolveEffectiveConfiguration(binary, file, project, preferences), /columns/);
    process.env.TIFT_CONFIG_HOME = '';
    const editorOnly = await resolveEffectiveConfiguration(binary, outsideProjectFile, isolated, preferences);
    const fallback = parse(editorOnly.toml);
    assert.equal(fallback.layout.columns, 96);
    assert.equal(fallback.alignment.enabled, false);
    assert.ok(editorOnly.settingsApplied.includes('layout.columns'));
    assert.ok(editorOnly.settingsApplied.includes('alignment.enabled'));
  } finally {
    if (previousConfigHome === undefined) delete process.env.TIFT_CONFIG_HOME;
    else process.env.TIFT_CONFIG_HOME = previousConfigHome;
    assert.equal(path.dirname(await require('node:fs/promises').realpath(directory)), parent);
    await rm(directory, { recursive: true, force: true });
  }
});

test('finds the platform-specific personal tift.toml directory', () => {
  assert.equal(personalConfigurationPath('win32', { APPDATA: 'C:\\Users\\A\\Roaming' }, 'C:\\Users\\A'), 'C:\\Users\\A\\Roaming\\tift\\tift.toml');
  assert.equal(personalConfigurationPath('linux', { XDG_CONFIG_HOME: '/home/a/config' }, '/home/a'), '/home/a/config/tift/tift.toml');
  assert.equal(personalConfigurationPath('darwin', {}, '/Users/a'), '/Users/a/Library/Application Support/tift/tift.toml');
  assert.equal(personalConfigurationPath('linux', { TIFT_CONFIG_HOME: '/custom/tift' }, '/home/a'), '/custom/tift/tift.toml');
  assert.equal(personalConfigurationPath('linux', { TIFT_CONFIG_HOME: '' }, '/home/a'), undefined);
});
