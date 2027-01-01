# tift for Visual Studio Code

[![VS Code Marketplace](https://img.shields.io/badge/VS%20Code-Marketplace-007ACC)](https://marketplace.visualstudio.com/items?itemName=PrimeX-06.tift-vscode)

Native LaTeX and BibTeX formatting powered by [tift](https://github.com/PrimeX-06/tift). Version 0.2.0 bundles tift 0.6.0 for Windows x64, Linux x64 (glibc), macOS Intel, and Apple Silicon. It requires VS Code 1.110 or later and works alongside LaTeX Workshop.

[tift CLI and source](https://github.com/PrimeX-06/tift) · [Online playground](https://primex-06.github.io/tift/#playground) · [Configuration guide](https://github.com/PrimeX-06/tift/wiki/Configuration)

Install from the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=PrimeX-06.tift-vscode) or search for `@id:PrimeX-06.tift-vscode` in the Extensions view. Open a `.tex` or `.bib` file, run **Format Document With… → Configure Default Formatter**, and select **tift**. To format on save, enable `editor.formatOnSave` for `[latex]` or `[bibtex]`.

For offline installation, download the VSIX for your platform from [GitHub Releases](https://github.com/PrimeX-06/tift-vscode/releases/latest) and run **Extensions: Install from VSIX…**.

Use **Format Selection** to format selected lines in the context of the whole document. **Tift: Apply Pangu Spacing (盘古之白)** adds Chinese and Latin spacing to the current TeX buffer without changing its layout. **Tift: Preview Formatting Changes** opens a read-only diff for the current buffer. **Tift: Show Effective Configuration** displays the configuration sources and overrides for the active file. **Tift: Check Current Document** checks unsaved edits; **Tift: Check Workspace Formatting** checks saved buffers with their individual settings without changing files. **Tift: Clear Formatting Cache** removes inactive cached results while retaining active entries.

Named files use their real path for filename overrides and `% !TEX root` resolution. Project `tift.toml` discovery stops at the opened workspace folder or repository boundary. Untitled LaTeX and BibTeX buffers use a `.tex` or `.bib` identity in the single open folder; in a multi-root window, save the buffer under its intended folder to apply project rules. Other project files and configuration are read from disk. The extension requires a trusted desktop workspace.

## Upgrading from 0.1.8

Rename `tift.format.wrapColumns` to `tift.format.layoutColumns` and `tift.format.alignTables` to `tift.format.alignmentEnabled` in user and workspace settings. In `tift.toml`, move `wrap.columns` to `layout.columns` and review the [0.6.0 migration guide](https://github.com/PrimeX-06/tift/blob/v0.6.0/CHANGELOG.md#breaking-configuration-changes) for other renamed keys. If you use tift from `PATH` or `tift.executablePath`, update it to 0.6.0.

## Settings

| Setting | Default | Purpose |
| --- | --- | --- |
| `tift.executablePath` | Empty | Absolute path to a custom executable. Empty uses the pre-installed `tift` from `PATH`, then the bundled runtime. |
| `tift.showFormatTime` | `true` | Show successful formatting time briefly as green `tift 24 ms`; errors and cache results use the status bar and open the Tift output on click. |
| `tift.trace` | `false` | Pass `--trace` and record formatting stages in the Tift output channel. |
| `tift.jumpToError` | `false` | Move the cursor to the first formatting error with a reported position in the active document. |
| `tift.format.indentStyle`, `tift.format.indentWidth` | `spaces`, `2` | Fallback indentation preferences. |
| `tift.format.wrapMode` | `preserve` | Prose wrapping mode (`wrap.mode`). |
| `tift.format.layoutColumns` | `88` | Target width (`layout.columns`). Override it per domain with `math.columns`, `tikz.columns` or `bibtex.columns`. |
| `tift.format.alignmentEnabled` | `true` | All TeX column alignment (`alignment.enabled`). BibTeX field alignment has its own switch. |
| `tift.format.addStructuralBreaks`, `tift.format.wrapComments` | `true`, `false` | Fallback structural breaks and comment wrapping. |
| `tift.format.normalizeBibtex`, `tift.format.bibtexNameCase` | `true`, `preserve` | Fallback BibTeX field layout and name casing. |
| `tift.format.normalizeMathSpacing` | `true` | Fallback formula whitespace normalization. |
| `tift.format.finalNewline` | `always` | Fallback final newline behavior. |

Each preference falls back by individual TOML key: project config, global `tift.toml`, project extension settings, then user extension settings. Settings with no project value fall through to the selected scope; explicit `false` values remain in effect. `tift.format.*` settings support workspace and user scopes.

LaTeX Workshop can remain installed for compiling and previewing documents. Its build tools are independent of this extension's formatter.

## Development and releases

With Node.js 24 and curl installed, run `npm ci` and `node scripts/bundle-tift.mjs --target <platform>` on the matching host. Targets are `win32-x64`, `linux-x64`, `darwin-x64`, and `darwin-arm64`. Run `npm test` for the formatter bridge and `node scripts/editor-test.cjs` for VS Code integration (use `xvfb-run -a` on headless Linux). Package with `npx vsce package --no-dependencies --target <platform>`.

The `v*` release workflow builds four platform-qualified VSIX packages and attaches them to the GitHub release. Marketplace releases are uploaded through the [publisher portal](https://marketplace.visualstudio.com/manage/publishers/primex-06).
