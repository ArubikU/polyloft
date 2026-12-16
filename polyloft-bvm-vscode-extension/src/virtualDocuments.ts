import * as vscode from 'vscode';
import { IndexedSymbol } from './model';

export class PolyloftVirtualDocumentProvider implements vscode.TextDocumentContentProvider {
    public static readonly scheme = 'polyloft-bvm-symbol';

    private readonly documents = new Map<string, string>();
    private readonly emitter = new vscode.EventEmitter<vscode.Uri>();

    public readonly onDidChange = this.emitter.event;

    public uriFor(symbol: IndexedSymbol): vscode.Uri | undefined {
        if (!symbol.textInsert || !symbol.textInsertOrigin) {
            return undefined;
        }
        const id = Buffer.from(`${symbol.textInsertOrigin.toString()}::${symbol.containerLabel}::${symbol.name}`).toString('base64url');
        const path = `/${symbol.name}.pf`;
        const payload = [
            `// Virtual source for ${symbol.name}`,
            `// Origin: ${symbol.textInsertOrigin.fsPath}`,
            `// Container: ${symbol.containerLabel}`,
            '',
            symbol.textInsert.text,
            '',
        ].join('\n');
        const uri = vscode.Uri.parse(`${PolyloftVirtualDocumentProvider.scheme}:${path}?id=${id}`);
        this.documents.set(id, payload);
        this.emitter.fire(uri);
        return uri;
    }

    public provideTextDocumentContent(uri: vscode.Uri): string {
        const id = new URLSearchParams(uri.query).get('id');
        if (!id) {
            return '// Missing virtual symbol id';
        }
        return this.documents.get(id) ?? '// Symbol source is no longer available. Refresh the Polyloft index and try again.';
    }
}
