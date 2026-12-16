# Polyloft BVM VS Code Extension

This extension is focused on Polyloft BVM projects and libraries.

## What it does

- Syntax highlighting for `.pf`
- Workspace symbol indexing for top-level Polyloft declarations
- Reads manifest v2 files such as `polyloft.types.json`
- Reads `.pfx` bundles and extracts `META-INF/polyloft.types.json`
- Ships bundled builtin manifests generated from `polyloft-bvm types stdlib|primitives|runtime`
- Refreshes and caches builtin manifests from the CLI when available
- Uses `text_inserts` to open Lintcluded library symbols in virtual read-only documents
- Provides completion, hover, and go-to-definition across workspace symbols, imported namespaces, and indexed library manifests
- Resolves members from manifest metadata and workspace class declarations
- Resolves builtin and generic type references such as `number`, `Map<string, number>`, and local type parameters like `T`
- Runs real diagnostics through `polyloft-bvm runline --check`
- Exposes a command to refresh the symbol index
- Exposes a command to refresh builtin type caches
- Exposes a command to run the current file with `polyloft-bvm`
- Exposes a command to run the current selection or current line with `polyloft-bvm runline`

## Settings

- `polyloftBvm.cliPath`
- `polyloftBvm.indexWorkspaceSources`
- `polyloftBvm.indexBundles`
- `polyloftBvm.manifestPaths`
- `polyloftBvm.maxHoverSourceLines`
- `polyloftBvm.lint.enabled`
- `polyloftBvm.lint.onType`

## Notes

- `.pfx` bundles are treated as libraries and metadata containers, not as editable text files.
- The extension prioritizes manifest-backed metadata for external libraries and workspace files for project-local symbols.
- Use `.vscode/launch.json` to run the extension with F5 and `npm run package-extension` to build a `.vsix` package.
