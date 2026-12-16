"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.activate = activate;
exports.deactivate = deactivate;
const path = __importStar(require("path"));
const vscode = __importStar(require("vscode"));
const cli_1 = require("./cli");
const indexer_1 = require("./indexer");
const providers_1 = require("./providers");
const virtualDocuments_1 = require("./virtualDocuments");
async function activate(context) {
    const output = vscode.window.createOutputChannel('Polyloft BVM');
    const diagnostics = vscode.languages.createDiagnosticCollection('polyloft-bvm');
    const cli = new cli_1.PolyloftCli(context, output);
    const index = new indexer_1.PolyloftWorkspaceIndex(output);
    const virtualDocuments = new virtualDocuments_1.PolyloftVirtualDocumentProvider();
    context.subscriptions.push(output, diagnostics);
    context.subscriptions.push(vscode.workspace.registerTextDocumentContentProvider(virtualDocuments_1.PolyloftVirtualDocumentProvider.scheme, virtualDocuments));
    const refreshBuiltins = async (announce = false) => {
        if (announce) {
            output.appendLine('[polyloft-bvm] Refreshing builtin types cache...');
        }
        index.setBuiltinManifests(await cli.loadBuiltinManifests());
        if (announce) {
            output.appendLine('[polyloft-bvm] Builtin types cache ready.');
        }
    };
    const refreshIndex = async (announce = false) => {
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
    const lintDocument = async (document) => {
        if (document.languageId !== 'polyloft') {
            return;
        }
        const lintEnabled = vscode.workspace.getConfiguration('polyloftBvm').get('lint.enabled', true);
        if (!lintEnabled) {
            diagnostics.delete(document.uri);
            return;
        }
        const items = await cli.lintDocument(document);
        diagnostics.set(document.uri, items);
    };
    const lintActive = debounceByKey((document) => {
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
    const selector = [
        { language: 'polyloft', scheme: 'file' },
        { language: 'polyloft', scheme: 'untitled' },
        { language: 'polyloft', scheme: virtualDocuments_1.PolyloftVirtualDocumentProvider.scheme },
    ];
    context.subscriptions.push(vscode.languages.registerDefinitionProvider(selector, new providers_1.PolyloftDefinitionProvider(index, virtualDocuments)));
    context.subscriptions.push(vscode.languages.registerHoverProvider(selector, new providers_1.PolyloftHoverProvider(index)));
    context.subscriptions.push(vscode.languages.registerCompletionItemProvider(selector, new providers_1.PolyloftCompletionProvider(index), '.', ':', '>', '{', ',', '<', '|'));
    const watcher = vscode.workspace.createFileSystemWatcher('**/*.{pf,pfx,json}');
    const debouncedRefresh = debounce(() => {
        void refreshIndex(false);
    }, 400);
    context.subscriptions.push(watcher, watcher.onDidCreate(() => debouncedRefresh()), watcher.onDidChange(() => debouncedRefresh()), watcher.onDidDelete(() => debouncedRefresh()), vscode.workspace.onDidOpenTextDocument((document) => {
        void lintDocument(document);
    }), vscode.workspace.onDidSaveTextDocument((document) => {
        void lintDocument(document);
        void refreshIndex(false);
    }), vscode.workspace.onDidChangeTextDocument((event) => {
        if (event.document.languageId !== 'polyloft') {
            return;
        }
        const lintOnType = vscode.workspace.getConfiguration('polyloftBvm').get('lint.onType', true);
        if (lintOnType) {
            lintActive(event.document);
        }
    }), vscode.workspace.onDidCloseTextDocument((document) => {
        diagnostics.delete(document.uri);
    }), vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration('polyloftBvm')) {
            void refreshIndex(false);
            for (const document of vscode.workspace.textDocuments) {
                void lintDocument(document);
            }
        }
    }));
    await refreshIndex(false);
    for (const document of vscode.workspace.textDocuments) {
        await lintDocument(document);
    }
}
function deactivate() {
    // no-op
}
function debounce(callback, delayMs) {
    let timer;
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
function debounceByKey(callback, delayMs, keySelector) {
    const timers = new Map();
    return (value) => {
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
//# sourceMappingURL=extension.js.map