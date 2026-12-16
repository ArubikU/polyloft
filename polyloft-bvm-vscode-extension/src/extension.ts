import * as path from 'path';
import * as vscode from 'vscode';
import { PolyloftCli } from './cli';
import { PolyloftWorkspaceIndex } from './indexer';
import { PolyloftCompletionProvider, PolyloftDefinitionProvider, PolyloftHoverProvider } from './providers';
import { PolyloftVirtualDocumentProvider } from './virtualDocuments';

export async function activate(context: vscode.ExtensionContext): Promise<void> {
    const output = vscode.window.createOutputChannel('Polyloft BVM');
    const diagnostics = vscode.languages.createDiagnosticCollection('polyloft-bvm');
    const cli = new PolyloftCli(context, output);
    const index = new PolyloftWorkspaceIndex(output);
    const virtualDocuments = new PolyloftVirtualDocumentProvider();

    context.subscriptions.push(output, diagnostics);
    context.subscriptions.push(vscode.workspace.registerTextDocumentContentProvider(PolyloftVirtualDocumentProvider.scheme, virtualDocuments));

    const refreshBuiltins = async (announce = false): Promise<void> => {
        if (announce) {
            output.appendLine('[polyloft-bvm] Refreshing builtin types cache...');
        }
        index.setBuiltinManifests(await cli.loadBuiltinManifests());
        if (announce) {
            output.appendLine('[polyloft-bvm] Builtin types cache ready.');
        }
    };

    const refreshIndex = async (announce = false): Promise<void> => {
        if (announce) {
            output.appendLine('[polyloft-bvm] Refreshing index...');
        }
        await refreshBuiltins(false);
        await index.refresh();
        if (announce) {
            output.appendLine('[polyloft-bvm] Index ready.');
            void vscode.window.setStatusBarMessage('Polyloft BVM index refreshed', 2500);
        }
    };

    const lintDocument = async (document: vscode.TextDocument): Promise<void> => {
        if (document.languageId !== 'polyloft') {
            return;
        }
        const lintEnabled = vscode.workspace.getConfiguration('polyloftBvm').get<boolean>('lint.enabled', true);
        if (!lintEnabled) {
            diagnostics.delete(document.uri);
            return;
        }
        const items = await cli.lintDocument(document);
        diagnostics.set(document.uri, items);
    };

    const lintActive = debounceByKey((document: vscode.TextDocument) => {
        void lintDocument(document);
    }, 250, (document) => document.uri.toString());

    context.subscriptions.push(vscode.commands.registerCommand('polyloftBvm.refreshIndex', async () => {
        await refreshIndex(true);
    }));

    context.subscriptions.push(vscode.commands.registerCommand('polyloftBvm.refreshBuiltinTypes', async () => {
        await refreshBuiltins(true);
        await index.refresh();
    }));

    context.subscriptions.push(vscode.commands.registerCommand('polyloftBvm.runFile', async () => {
        const editor = vscode.window.activeTextEditor;
        if (!editor || editor.document.languageId !== 'polyloft') {
            void vscode.window.showErrorMessage('Open a Polyloft .pf file first.');
            return;
        }
        if (editor.document.isDirty) {
            await editor.document.save();
        }
        output.show(true);
        output.appendLine(`[polyloft-bvm] Running ${editor.document.uri.fsPath}`);
        const result = await cli.runFile(editor.document.uri.fsPath);
        if (result.stdout) {
            output.append(result.stdout);
        }
        if (result.stderr) {
            output.append(result.stderr);
        }
        output.appendLine(`\n[polyloft-bvm] Process finished with code ${result.exitCode}`);
    }));

    context.subscriptions.push(vscode.commands.registerCommand('polyloftBvm.runSelection', async () => {
        const editor = vscode.window.activeTextEditor;
        if (!editor || editor.document.languageId !== 'polyloft') {
            void vscode.window.showErrorMessage('Open a Polyloft .pf file first.');
            return;
        }
        const selectionText = editor.selection.isEmpty
            ? editor.document.lineAt(editor.selection.active.line).text
            : editor.document.getText(editor.selection);
        if (!selectionText.trim()) {
            void vscode.window.showWarningMessage('There is no Polyloft code to run in the current selection.');
            return;
        }
        output.show(true);
        const logicalPath = editor.document.uri.scheme === 'file'
            ? editor.document.uri.fsPath
            : path.join(vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd(), 'selection-inline.pf');
        const cwd = editor.document.uri.scheme === 'file' ? path.dirname(editor.document.uri.fsPath) : undefined;
        output.appendLine('[polyloft-bvm] Running inline selection');
        const result = await cli.runInline(selectionText, logicalPath, cwd);
        if (result.stdout) {
            output.append(result.stdout);
        }
        if (result.stderr) {
            output.append(result.stderr);
        }
        output.appendLine(`\n[polyloft-bvm] Inline process finished with code ${result.exitCode}`);
    }));

    const selector: vscode.DocumentSelector = [
        { language: 'polyloft', scheme: 'file' },
        { language: 'polyloft', scheme: 'untitled' },
        { language: 'polyloft', scheme: PolyloftVirtualDocumentProvider.scheme },
    ];

    context.subscriptions.push(vscode.languages.registerDefinitionProvider(selector, new PolyloftDefinitionProvider(index, virtualDocuments)));
    context.subscriptions.push(vscode.languages.registerHoverProvider(selector, new PolyloftHoverProvider(index)));
    context.subscriptions.push(vscode.languages.registerCompletionItemProvider(selector, new PolyloftCompletionProvider(index), '.', ':', '>', '{', ',', '<', '|'));

    const watcher = vscode.workspace.createFileSystemWatcher('**/*.{pf,pfx,json}');
    const debouncedRefresh = debounce(() => {
        void refreshIndex(false);
    }, 400);
    context.subscriptions.push(
        watcher,
        watcher.onDidCreate(() => debouncedRefresh()),
        watcher.onDidChange(() => debouncedRefresh()),
        watcher.onDidDelete(() => debouncedRefresh()),
        vscode.workspace.onDidOpenTextDocument((document) => {
            void lintDocument(document);
        }),
        vscode.workspace.onDidSaveTextDocument((document) => {
            void lintDocument(document);
            void refreshIndex(false);
        }),
        vscode.workspace.onDidChangeTextDocument((event) => {
            if (event.document.languageId !== 'polyloft') {
                return;
            }
            const lintOnType = vscode.workspace.getConfiguration('polyloftBvm').get<boolean>('lint.onType', true);
            if (lintOnType) {
                lintActive(event.document);
            }
        }),
        vscode.workspace.onDidCloseTextDocument((document) => {
            diagnostics.delete(document.uri);
        }),
        vscode.workspace.onDidChangeConfiguration((event: vscode.ConfigurationChangeEvent) => {
            if (event.affectsConfiguration('polyloftBvm')) {
                void refreshIndex(false);
                for (const document of vscode.workspace.textDocuments) {
                    void lintDocument(document);
                }
            }
        }),
    );

    await refreshIndex(false);
    for (const document of vscode.workspace.textDocuments) {
        await lintDocument(document);
    }
}

export function deactivate(): void {
    // no-op
}

function debounce(callback: () => void, delayMs: number): () => void {
    let timer: ReturnType<typeof setTimeout> | undefined;
    return () => {
        if (timer) {
            clearTimeout(timer);
        }
        timer = setTimeout(() => {
            timer = undefined;
            callback();
        }, delayMs);
    };
}

function debounceByKey<T>(callback: (value: T) => void, delayMs: number, keySelector: (value: T) => string): (value: T) => void {
    const timers = new Map<string, ReturnType<typeof setTimeout>>();
    return (value: T) => {
        const key = keySelector(value);
        const existing = timers.get(key);
        if (existing) {
            clearTimeout(existing);
        }
        timers.set(key, setTimeout(() => {
            timers.delete(key);
            callback(value);
        }, delayMs));
    };
}
