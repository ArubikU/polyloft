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
exports.PolyloftVirtualDocumentProvider = void 0;
const vscode = __importStar(require("vscode"));
class PolyloftVirtualDocumentProvider {
    constructor() {
        this.documents = new Map();
        this.emitter = new vscode.EventEmitter();
        this.onDidChange = this.emitter.event;
    }
    uriFor(symbol) {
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
    provideTextDocumentContent(uri) {
        const id = new URLSearchParams(uri.query).get('id');
        if (!id) {
            return '// Missing virtual symbol id';
        }
        return this.documents.get(id) ?? '// Symbol source is no longer available. Refresh the Polyloft index and try again.';
    }
}
exports.PolyloftVirtualDocumentProvider = PolyloftVirtualDocumentProvider;
PolyloftVirtualDocumentProvider.scheme = 'polyloft-bvm-symbol';
//# sourceMappingURL=virtualDocuments.js.map