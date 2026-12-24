# Changelog

## 0.1.8

- Bundle tift 0.5.0 on Windows x64, Linux x64, and Intel and Apple Silicon Macs.

## 0.1.7

- Add **Tift: Apply Pangu Spacing** for the current TeX buffer.
- Stop automatic project `tift.toml` discovery at the workspace folder or repository boundary.
- Bundle tift 0.4.0 on Windows x64, Linux x64, and Intel and Apple Silicon Macs.

## 0.1.6

- Bundle tift 0.3.1 on Windows x64, Linux x64, and Intel and Apple Silicon Macs.

## 0.1.5

- Bundle tift 0.3.0 on Windows x64, Linux x64, and Intel and Apple Silicon Macs.
- Update the bundled CLI for the 0.3.0 formatting and library API release.

## 0.1.4

- Bundle tift 0.2.9 on Windows x64, Linux x64, and Intel and Apple Silicon Macs.

## 0.1.3

- Bundle tift 0.2.8 on all four platforms. Project settings can now select balanced prose wrapping and Chinese-name handling in BibTeX. Forest and qtree split branches by default.

## 0.1.2

- Run **Tift: Preview Formatting Changes** to open a read-only diff of the current editor buffer and its formatted result, including unsaved edits.
- Bundle tift 0.2.6 on all supported platforms.

## 0.1.1

- Format and check unsaved chapters with tift 0.2.5. The editor's encoding is used when the file and project supply none.
- Enable `tift.jumpToError` to move the cursor to the first located formatting error.

## 0.1.0

- Prefer a pre-installed `tift` from `PATH` when `tift.executablePath` is empty, while retaining the bundled runtime as a fallback.
- Keep formatter errors, cache cleanup, and context warnings in the temporary status bar item instead of notification popups.
- Add native LaTeX and BibTeX document and selection formatting.
- Bundle tift 0.2.4 per platform and verify its release checksum before packaging.
- Add a tift icon and common formatter preferences that respect project and global TOML settings.
- Show the effective configuration and check the current buffer or workspace without modifying files.
- Show short green formatting timings and link errors to the Tift output channel.
- Add a command to clear inactive formatting-cache entries.
