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
exports.PolyloftCompletionProvider = exports.PolyloftHoverProvider = exports.PolyloftDefinitionProvider = void 0;
const vscode = __importStar(require("vscode"));
const model_1 = require("./model");
const KEYWORDS = [
    'let', 'var', 'const', 'final', 'def', 'native', 'class', 'record', 'enum', 'interface',
    'public', 'private', 'protected', 'abstract', 'sealed', 'static', 'import', 'if', 'elif',
    'else', 'switch', 'case', 'default', 'for', 'in', 'where', 'loop', 'do', 'break', 'continue',
    'try', 'catch', 'throw', 'return', 'type', 'extends', 'implements', 'new', 'this', 'super', 'thread', 'spawn', 'end'
];
const BLOCK_SNIPPETS = [
    {
        label: 'def',
        detail: 'Function snippet',
        description: 'Insert a function block',
        body: 'def ${1:name}(${2}):\n\t$0\nend',
    },
    {
        label: 'class',
        detail: 'Class snippet',
        description: 'Insert a class block',
        body: 'class ${1:Name}:\n\t$0\nend',
    },
    {
        label: 'interface',
        detail: 'Interface snippet',
        description: 'Insert an interface block',
        body: 'interface ${1:Name}:\n\t$0\nend',
    },
    {
        label: 'record',
        detail: 'Record snippet',
        description: 'Insert a record declaration',
        body: 'record ${1:Name}(${2:field}: ${3:type})',
    },
    {
        label: 'enum',
        detail: 'Enum snippet',
        description: 'Insert an enum block',
        body: 'enum ${1:Name}:\n\t${2:VALUE}\nend',
    },
    {
        label: 'if',
        detail: 'If snippet',
        description: 'Insert an if block',
        body: 'if ${1:condition}:\n\t$0\nend',
    },
    {
        label: 'ifelse',
        detail: 'If/else snippet',
        description: 'Insert an if/else block',
        body: 'if ${1:condition}:\n\t${2}\nelse:\n\t$0\nend',
    },
    {
        label: 'for',
        detail: 'For snippet',
        description: 'Insert a for/in block',
        body: 'for ${1:item} in ${2:items}:\n\t$0\nend',
    },
    {
        label: 'try',
        detail: 'Try/catch snippet',
        description: 'Insert a try/catch block',
        body: 'try:\n\t${1}\ncatch ${2:err}:\n\t$0\nend',
    },
    {
        label: 'switch',
        detail: 'Switch snippet',
        description: 'Insert a switch block',
        body: 'switch ${1:value}:\ncase ${2:pattern}:\n\t${3}\ndefault:\n\t$0\nend',
    },
    {
        label: 'import',
        detail: 'Import snippet',
        description: 'Insert an import statement',
        body: 'import ${1:module} { ${2:Symbol} }',
    },
];
class PolyloftDefinitionProvider {
    constructor(index, virtualDocuments) {
        this.index = index;
        this.virtualDocuments = virtualDocuments;
    }
    async provideDefinition(document, position) {
        const importDefinition = this.provideImportDefinition(document, position);
        if (importDefinition) {
            return importDefinition;
        }
        const chain = getChainAtPosition(document, position);
        if (!chain) {
            const wordRange = document.getWordRangeAtPosition(position, /[A-Za-z_][\w]*/);
            if (!wordRange) {
                return undefined;
            }
            const name = document.getText(wordRange);
            return this.index.resolveLocalDefinition(document, name, position);
        }
        if (chain.parts.length === 1) {
            const localDefinition = this.index.resolveLocalDefinition(document, chain.parts[0], position);
            if (localDefinition) {
                return localDefinition;
            }
            const imports = this.index.parseImports(document);
            const modulePath = imports.namespaceImports.get(chain.parts[0]);
            if (modulePath) {
                const module = this.index.moduleByImportPath(modulePath);
                if (module?.originUri) {
                    return new vscode.Location(module.originUri, new vscode.Position(0, 0));
                }
            }
        }
        const resolved = await this.index.resolveChain(document, chain.parts, position);
        if (!resolved) {
            return undefined;
        }
        return this.toDefinition(resolved);
    }
    toDefinition(symbol) {
        if (symbol.location) {
            return symbol.location;
        }
        const uri = this.virtualDocuments.uriFor(symbol);
        if (uri) {
            return new vscode.Location(uri, new vscode.Position(0, 0));
        }
        return undefined;
    }
    provideImportDefinition(document, position) {
        const line = document.lineAt(position.line).text;
        const match = /^\s*import\s+([A-Za-z_][\w.]*)(?:\s*\{([^}]*)\})?/.exec(line);
        if (!match) {
            return undefined;
        }
        const importPath = match[1];
        const moduleStart = line.indexOf(importPath);
        const moduleEnd = moduleStart + importPath.length;
        if (position.character >= moduleStart && position.character <= moduleEnd) {
            const module = this.index.moduleByImportPath(importPath);
            if (module?.originUri) {
                return new vscode.Location(module.originUri, new vscode.Position(0, 0));
            }
        }
        const payload = match[2];
        if (!payload) {
            return undefined;
        }
        let searchOffset = line.indexOf('{') + 1;
        const module = this.index.moduleByImportPath(importPath);
        for (const rawName of payload.split(',')) {
            const name = rawName.trim();
            if (!name) {
                continue;
            }
            const start = line.indexOf(name, searchOffset);
            if (start === -1) {
                continue;
            }
            const end = start + name.length;
            searchOffset = end;
            if (position.character < start || position.character > end) {
                continue;
            }
            const symbol = module?.exports.get(name);
            return symbol ? this.toDefinition(symbol) : undefined;
        }
        return undefined;
    }
}
exports.PolyloftDefinitionProvider = PolyloftDefinitionProvider;
class PolyloftHoverProvider {
    constructor(index) {
        this.index = index;
    }
    async provideHover(document, position) {
        const chain = getChainAtPosition(document, position);
        if (!chain) {
            return undefined;
        }
        const candidate = chain.parts.length > 1
            ? await this.index.resolveChain(document, chain.parts, position)
            : await this.index.resolveChain(document, chain.parts, position);
        if (!candidate) {
            return undefined;
        }
        const maxLines = vscode.workspace.getConfiguration('polyloftBvm').get('maxHoverSourceLines', 24);
        const markdown = new vscode.MarkdownString(undefined, true);
        markdown.appendMarkdown(`**${candidate.name}**\n\n`);
        markdown.appendCodeblock(candidate.signature, 'polyloft');
        markdown.appendMarkdown(`Source: ${candidate.source}  \n`);
        markdown.appendMarkdown(`Container: ${candidate.containerLabel}`);
        if (candidate.textInsert?.text) {
            const excerpt = candidate.textInsert.text.split(/\r?\n/).slice(0, maxLines).join('\n');
            markdown.appendMarkdown('\n\nEmbedded source:\n');
            markdown.appendCodeblock(excerpt, 'polyloft');
        }
        return new vscode.Hover(markdown, chain.range);
    }
}
exports.PolyloftHoverProvider = PolyloftHoverProvider;
class PolyloftCompletionProvider {
    constructor(index) {
        this.index = index;
    }
    async provideCompletionItems(document, position) {
        const typeContext = this.getTypeCompletionContext(document, position);
        if (typeContext) {
            return this.index.visibleTypeSymbols(document, position)
                .filter((symbol) => !typeContext.partial || symbol.name.startsWith(typeContext.partial))
                .map((symbol) => this.toCompletionItem(symbol));
        }
        const importContext = this.getImportCompletionContext(document, position);
        if (importContext?.kind === 'module') {
            return this.index.allModules()
                .filter((module) => module.importPath.startsWith(importContext.partial))
                .map((module) => {
                const item = new vscode.CompletionItem(module.importPath, vscode.CompletionItemKind.Module);
                item.detail = module.importPath;
                item.documentation = `${module.source} module`;
                item.sortText = `0-${module.importPath}`;
                return item;
            });
        }
        if (importContext?.kind === 'symbol') {
            const module = this.index.moduleByImportPath(importContext.importPath);
            if (!module) {
                return [];
            }
            return [...module.exports.values()]
                .filter((symbol) => symbol.name.startsWith(importContext.partial))
                .map((symbol) => this.toCompletionItem(symbol));
        }
        const memberAccess = getCompletionChain(document, position);
        if (memberAccess) {
            const members = await this.index.completionCandidatesForChain(document, memberAccess.parts, position);
            return members
                .filter((symbol) => !memberAccess.partial || symbol.name.startsWith(memberAccess.partial))
                .map((symbol) => this.toCompletionItem(symbol));
        }
        const items = [];
        for (const snippet of BLOCK_SNIPPETS) {
            items.push(this.toSnippetCompletionItem(snippet));
        }
        for (const keyword of KEYWORDS) {
            const item = new vscode.CompletionItem(keyword, vscode.CompletionItemKind.Keyword);
            item.sortText = `0-${keyword}`;
            items.push(item);
        }
        const seen = new Set();
        for (const symbol of this.index.visibleSymbols(document)) {
            if (seen.has(symbol.name)) {
                continue;
            }
            seen.add(symbol.name);
            items.push(this.toCompletionItem(symbol));
        }
        return items;
    }
    toCompletionItem(symbol) {
        const item = new vscode.CompletionItem(symbol.name, (0, model_1.completionItemKind)(symbol.kind));
        item.detail = symbol.signature;
        item.documentation = `${symbol.containerLabel} (${symbol.source})`;
        item.sortText = `1-${symbol.name}`;
        item.commitCharacters = this.commitCharactersFor(symbol);
        if (symbol.textInsert?.text) {
            item.insertText = new vscode.SnippetString(this.toSnippetBody(symbol.textInsert.text));
            item.detail = `${symbol.signature} [snippet]`;
            item.documentation = new vscode.MarkdownString([
                `${symbol.containerLabel} (${symbol.source})`,
                '',
                'Expands embedded source from the types manifest.',
            ].join('\n'));
        }
        else if (symbol.kind === 'function' || symbol.kind === 'native_def' || symbol.kind === 'function_source') {
            item.insertText = new vscode.SnippetString(`${symbol.name}($0)`);
        }
        return item;
    }
    toSnippetCompletionItem(spec) {
        const item = new vscode.CompletionItem(spec.label, vscode.CompletionItemKind.Snippet);
        item.detail = spec.detail;
        item.documentation = spec.description;
        item.insertText = new vscode.SnippetString(spec.body);
        item.sortText = `0-${spec.label}`;
        item.filterText = spec.label;
        return item;
    }
    commitCharactersFor(symbol) {
        switch (symbol.kind) {
            case 'function':
            case 'native_def':
            case 'function_source':
                return ['('];
            case 'module':
                return ['.'];
            default:
                return undefined;
        }
    }
    toSnippetBody(text) {
        const escaped = text
            .replace(/\\/g, '\\\\')
            .replace(/\$/g, '\\$')
            .replace(/\}/g, '\\}');
        return `${escaped}$0`;
    }
    getImportCompletionContext(document, position) {
        const linePrefix = document.lineAt(position.line).text.slice(0, position.character);
        const symbolMatch = /^\s*import\s+([A-Za-z_][\w.]*)\s*\{\s*([^}]*)$/.exec(linePrefix);
        if (symbolMatch) {
            const importPath = symbolMatch[1];
            const rawSymbols = symbolMatch[2].split(',');
            const partial = (rawSymbols[rawSymbols.length - 1] ?? '').trim();
            return {
                kind: 'symbol',
                importPath,
                partial,
            };
        }
        const moduleMatch = /^\s*import\s+([A-Za-z_][\w.]*)?$/.exec(linePrefix);
        if (moduleMatch) {
            return {
                kind: 'module',
                partial: moduleMatch[1] ?? '',
            };
        }
        return undefined;
    }
    getTypeCompletionContext(document, position) {
        const linePrefix = document.lineAt(position.line).text.slice(0, position.character);
        const directTypeMatch = /(?:^|\s|[:,(<])([A-Za-z_][\w]*)?$/.exec(linePrefix);
        const annotationMatch = /(?:\:\s*|->\s*|new\s+|extends\s+|implements\s+|instanceof\s+)([A-Za-z_][\w]*)?$/.exec(linePrefix);
        if (annotationMatch) {
            return { partial: annotationMatch[1] ?? '' };
        }
        if (/\b(?:type\s+[A-Za-z_][\w]*\s*=\s*)$/.test(linePrefix)) {
            return { partial: '' };
        }
        if (/\b(?:type\s+[A-Za-z_][\w]*\s*=\s*.+\|\s*)([A-Za-z_][\w]*)?$/.test(linePrefix)) {
            const unionMatch = /\|\s*([A-Za-z_][\w]*)?$/.exec(linePrefix);
            return { partial: unionMatch?.[1] ?? '' };
        }
        if (/\b(?:let|var|const|final)\s+[A-Za-z_][\w]*\s*:\s*[A-Za-z_][\w.<> ,|&?]*$/.test(linePrefix) && directTypeMatch) {
            return { partial: directTypeMatch[1] ?? '' };
        }
        return undefined;
    }
}
exports.PolyloftCompletionProvider = PolyloftCompletionProvider;
function getChainAtPosition(document, position) {
    const line = document.lineAt(position.line).text;
    let start = position.character;
    let end = position.character;
    while (start > 0 && /[A-Za-z0-9_.]/.test(line[start - 1])) {
        start--;
    }
    while (end < line.length && /[A-Za-z0-9_.]/.test(line[end])) {
        end++;
    }
    const text = line.slice(start, end).trim();
    if (!text || !/[A-Za-z_]/.test(text)) {
        return undefined;
    }
    const parts = text.split('.').filter(Boolean);
    if (parts.length === 0) {
        return undefined;
    }
    return {
        parts,
        range: new vscode.Range(position.line, start, position.line, end),
    };
}
function getCompletionChain(document, position) {
    const line = document.lineAt(position.line).text.slice(0, position.character);
    const match = /([A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*)*)\.([A-Za-z_][\w]*)?$/.exec(line);
    if (!match) {
        return undefined;
    }
    return {
        parts: match[1].split('.'),
        partial: match[2] ?? '',
    };
}
//# sourceMappingURL=providers.js.map