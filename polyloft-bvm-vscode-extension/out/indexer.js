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
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.PolyloftWorkspaceIndex = void 0;
const path = __importStar(require("path"));
const vscode = __importStar(require("vscode"));
const jszip_1 = __importDefault(require("jszip"));
const model_1 = require("./model");
const WORKSPACE_EXCLUDE = '**/{.git,node_modules,out,dist,.turbo,.next}/**';
const TOP_LEVEL_DECLARATION = /^(?:@\w+\s*)*(?:(?:public|private|protected)\s+)?(?:(?:abstract|sealed|final)\s+)*(?:(?:native)\s+)?(def|class|interface|record|enum)\s+([A-Za-z_][\w]*)/;
const IMPORT_PATTERN = /^\s*import\s+([A-Za-z_][\w.]*)\s*(?:\{([^}]*)\})?/;
const MEMBER_DECLARATION = /^(?:(?:public|private|protected)\s+)?(?:(static)\s+)?(?:(?:abstract|native)\s+)?(def|let|var|const|final)\s+([A-Za-z_][\w]*)/;
const TYPE_ANNOTATION_PATTERN = /\b(?:let|var|const|final)\s+([A-Za-z_][\w]*)\s*:\s*([^=\r\n]+)/;
const NEW_EXPRESSION_PATTERN = /\b(?:let|var|const|final)\s+([A-Za-z_][\w]*)\s*=\s*new\s+([^(:\r\n]+)/;
const CALL_EXPRESSION_PATTERN = /\b(?:let|var|const|final)\s+([A-Za-z_][\w]*)\s*=\s*([A-Za-z_][\w.]*)\s*\(/;
const GENERIC_DECLARATION_PATTERN = /\b(?:class|interface|def)\s+[A-Za-z_][\w]*\s*<([^>]*)>/;
const LOCAL_DECLARATION_PATTERN = /^\s*(?:let|var|const|final)\s+([A-Za-z_][\w]*)(?:\s*:\s*([^=\r\n]+))?\s*=\s*(.+)$/;
const REASSIGNMENT_PATTERN = /^\s*([A-Za-z_][\w]*)\s*=\s*(.+)$/;
const FOR_BINDING_PATTERN = /^\s*for\s+([A-Za-z_][\w]*)\s+in\s+(.+)$/;
const CATCH_BINDING_PATTERN = /^\s*catch\s+([A-Za-z_][\w]*)(?:\s*:\s*([^:]+))?\s*:/;
const SWITCH_BINDING_PATTERN = /^\s*case\s*\(([A-Za-z_][\w]*)\s*:\s*([^)]+)\)\s*:/;
class PolyloftWorkspaceIndex {
    constructor(output) {
        this.symbols = new Map();
        this.modules = new Map();
        this.workspaceTypeMembers = new Map();
        this.builtinManifests = [];
        this.output = output;
    }
    setBuiltinManifests(entries) {
        this.builtinManifests = [...entries];
    }
    async refresh() {
        this.symbols.clear();
        this.modules.clear();
        this.workspaceTypeMembers.clear();
        const config = vscode.workspace.getConfiguration('polyloftBvm');
        for (const entry of this.builtinManifests) {
            this.addManifest(entry.manifest, vscode.Uri.parse(`polyloft-builtin:/${entry.label}.json`), 'builtin');
        }
        if (config.get('indexWorkspaceSources', true)) {
            await this.indexWorkspaceSources();
        }
        await this.indexManifestFiles(config.get('manifestPaths', []));
        if (config.get('indexBundles', true)) {
            await this.indexWorkspaceBundles();
            await this.indexWorkspaceManifestFiles();
        }
    }
    find(name) {
        return [...(this.symbols.get(name) ?? [])];
    }
    allSymbols() {
        const seen = new Set();
        const items = [];
        for (const entries of this.symbols.values()) {
            for (const entry of entries) {
                const key = `${entry.source}:${entry.containerLabel}:${entry.name}:${entry.kind}:${entry.signature}`;
                if (seen.has(key)) {
                    continue;
                }
                seen.add(key);
                items.push(entry);
            }
        }
        return items.sort((left, right) => left.name.localeCompare(right.name));
    }
    allModules() {
        return [...this.modules.values()].sort((left, right) => left.importPath.localeCompare(right.importPath));
    }
    visibleSymbols(document) {
        const imports = this.parseImports(document);
        const visible = new Map();
        for (const symbol of this.allSymbols()) {
            if (!visible.has(symbol.name)) {
                visible.set(symbol.name, symbol);
            }
        }
        for (const [name, importPath] of imports.namedImports) {
            const module = this.moduleByImportPath(importPath);
            const symbol = module?.exports.get(name);
            if (symbol) {
                visible.set(name, symbol);
            }
        }
        for (const [alias, importPath] of imports.namespaceImports) {
            const module = this.moduleByImportPath(importPath);
            if (module) {
                visible.set(alias, {
                    name: alias,
                    kind: 'module',
                    source: module.source,
                    containerLabel: module.importPath,
                    signature: module.importPath,
                    importPath: module.importPath,
                    manifestPath: module.manifestPath,
                    declarationUri: module.originUri,
                });
            }
        }
        for (const binding of this.scanLocalBindings(document).values()) {
            visible.set(binding.name, {
                name: binding.name,
                kind: 'variable',
                source: 'workspace',
                containerLabel: vscode.workspace.asRelativePath(document.uri),
                signature: binding.typeText ? `${binding.name}: ${binding.typeText}` : binding.name,
                location: binding.location,
                declarationUri: document.uri,
                symbol: binding.typeSymbol?.symbol,
                typeText: binding.typeText,
            });
        }
        return [...visible.values()].sort((left, right) => left.name.localeCompare(right.name));
    }
    visibleTypeSymbols(document, position) {
        const visible = new Map();
        for (const symbol of this.visibleSymbols(document)) {
            if (this.isTypeLikeSymbol(symbol)) {
                visible.set(symbol.name, symbol);
            }
        }
        if (position) {
            for (const symbol of this.localTypeParameters(document, position)) {
                visible.set(symbol.name, symbol);
            }
        }
        return [...visible.values()].sort((left, right) => left.name.localeCompare(right.name));
    }
    moduleByImportPath(importPath) {
        return this.modules.get(importPath);
    }
    parseImports(document) {
        const namedImports = new Map();
        const namespaceImports = new Map();
        for (const line of document.getText().split(/\r?\n/)) {
            const match = IMPORT_PATTERN.exec(line);
            if (!match) {
                continue;
            }
            const importPath = match[1];
            const payload = match[2]?.trim();
            if (payload) {
                for (const raw of payload.split(',')) {
                    const trimmed = raw.trim();
                    if (trimmed) {
                        namedImports.set(trimmed, importPath);
                    }
                }
                continue;
            }
            const alias = importPath.split('.')[0];
            namespaceImports.set(alias, importPath);
        }
        return { namedImports, namespaceImports };
    }
    resolveLocalDefinition(document, name, position) {
        return this.scanLocalBindings(document, position).get(name)?.location;
    }
    prioritize(name, document) {
        const imports = this.parseImports(document);
        const candidates = this.find(name);
        const currentPath = document.uri.fsPath;
        return candidates
            .filter((entry) => !entry.location || entry.location.uri.fsPath !== currentPath || entry.source !== 'workspace')
            .sort((left, right) => {
            const leftNamed = imports.namedImports.get(name) === left.importPath ? 0 : 1;
            const rightNamed = imports.namedImports.get(name) === right.importPath ? 0 : 1;
            if (leftNamed !== rightNamed) {
                return leftNamed - rightNamed;
            }
            const leftWorkspace = left.source === 'workspace' ? 0 : 1;
            const rightWorkspace = right.source === 'workspace' ? 0 : 1;
            if (leftWorkspace !== rightWorkspace) {
                return leftWorkspace - rightWorkspace;
            }
            return left.containerLabel.localeCompare(right.containerLabel);
        });
    }
    async resolveChain(document, parts, position) {
        if (parts.length === 0) {
            return undefined;
        }
        const imports = this.parseImports(document);
        if (parts.length === 1) {
            const localBinding = this.resolveLocalBindingSymbol(document, parts[0], position);
            if (localBinding) {
                return localBinding;
            }
            const localTypeParameter = this.resolveLocalTypeParameter(document, parts[0], position);
            if (localTypeParameter) {
                return localTypeParameter;
            }
        }
        let current;
        const namespaceImport = imports.namespaceImports.get(parts[0]);
        if (namespaceImport) {
            current = this.resolveNamespaceExport(namespaceImport, parts[1]);
            if (!current) {
                return undefined;
            }
            for (const part of parts.slice(2)) {
                current = await this.resolveMember(current.symbol, part, current.instanceContext);
                if (!current) {
                    return undefined;
                }
            }
            return current.symbol;
        }
        if (parts.length > 1) {
            const inferred = await this.inferVariableSymbol(document, parts[0], position);
            if (inferred) {
                current = inferred;
                for (const part of parts.slice(1)) {
                    current = await this.resolveMember(current.symbol, part, current.instanceContext);
                    if (!current) {
                        return undefined;
                    }
                }
                return current.symbol;
            }
        }
        const root = this.resolveNamedOrTypedSymbol(parts[0], document);
        if (!root) {
            return undefined;
        }
        current = { symbol: root, instanceContext: false };
        for (const part of parts.slice(1)) {
            current = await this.resolveMember(current.symbol, part, current.instanceContext);
            if (!current) {
                return undefined;
            }
        }
        return current.symbol;
    }
    async completionCandidatesForChain(document, parts, position) {
        if (parts.length === 0) {
            return [];
        }
        const resolved = await this.resolveChainWithContext(document, parts, position);
        if (!resolved) {
            return [];
        }
        return this.listMembersForContext(resolved.symbol, true, resolved.instanceContext);
    }
    async resolveChainWithContext(document, parts, position) {
        if (parts.length === 0) {
            return undefined;
        }
        const imports = this.parseImports(document);
        let current;
        const namespaceImport = imports.namespaceImports.get(parts[0]);
        if (namespaceImport) {
            current = this.resolveNamespaceExport(namespaceImport, parts[1]);
            if (!current) {
                return undefined;
            }
            for (const part of parts.slice(2)) {
                current = await this.resolveMember(current.symbol, part, current.instanceContext);
                if (!current) {
                    return undefined;
                }
            }
            return current;
        }
        if (parts.length > 1) {
            const inferred = await this.inferVariableSymbol(document, parts[0], position);
            if (inferred) {
                current = inferred;
                for (const part of parts.slice(1)) {
                    current = await this.resolveMember(current.symbol, part, current.instanceContext);
                    if (!current) {
                        return undefined;
                    }
                }
                return current;
            }
        }
        const root = this.resolveNamedOrTypedSymbol(parts[0], document);
        if (!root) {
            return undefined;
        }
        current = { symbol: root, instanceContext: false };
        for (const part of parts.slice(1)) {
            current = await this.resolveMember(current.symbol, part, current.instanceContext);
            if (!current) {
                return undefined;
            }
        }
        return current;
    }
    resolveNamespaceExport(importPath, exportName) {
        const module = this.modules.get(importPath);
        if (!module || !exportName) {
            return undefined;
        }
        const symbol = module.exports.get(exportName);
        if (!symbol) {
            return undefined;
        }
        return { symbol, instanceContext: false };
    }
    async resolveMember(symbol, memberName, instanceContext) {
        const fromManifest = this.resolveMemberFromManifest(symbol, memberName, instanceContext);
        if (fromManifest) {
            return fromManifest;
        }
        const fromWorkspace = await this.resolveWorkspaceMember(symbol, memberName, instanceContext);
        if (fromWorkspace) {
            return fromWorkspace;
        }
        return undefined;
    }
    resolveMemberFromManifest(symbol, memberName, instanceContext) {
        const manifest = symbol.symbol;
        if (!manifest) {
            return undefined;
        }
        const primary = instanceContext ? manifest.instance_members : manifest.members;
        const member = primary?.[memberName];
        if (!member) {
            return undefined;
        }
        return {
            symbol: this.buildChildSymbol(symbol, memberName, member, !instanceContext),
            instanceContext,
        };
    }
    async resolveWorkspaceMember(symbol, memberName, instanceContext = true) {
        if (!symbol.declarationUri || !symbol.location) {
            return undefined;
        }
        const key = `${symbol.declarationUri.toString()}#${symbol.name}`;
        let members = this.workspaceTypeMembers.get(key);
        if (!members) {
            members = await this.scanWorkspaceTypeMembers(symbol);
            this.workspaceTypeMembers.set(key, members);
        }
        const member = members.get(`${instanceContext ? 'instance' : 'static'}:${memberName}`);
        if (!member) {
            return undefined;
        }
        return { symbol: member, instanceContext };
    }
    async scanWorkspaceTypeMembers(symbol) {
        const members = new Map();
        if (!symbol.declarationUri || !symbol.location) {
            return members;
        }
        const text = Buffer.from(await vscode.workspace.fs.readFile(symbol.declarationUri)).toString('utf8');
        const lines = text.split(/\r?\n/);
        const startLine = symbol.location.range.start.line;
        let depth = 0;
        let started = false;
        for (let lineIndex = startLine; lineIndex < lines.length; lineIndex++) {
            const line = lines[lineIndex];
            const trimmed = line.trim();
            if (!started) {
                started = true;
                depth = 1;
                continue;
            }
            if (trimmed === '') {
                continue;
            }
            if (/^end\b/.test(trimmed)) {
                depth--;
                if (depth <= 0) {
                    break;
                }
                continue;
            }
            if (/:\s*$/.test(trimmed) && !/^@/.test(trimmed)) {
                depth++;
            }
            const match = MEMBER_DECLARATION.exec(trimmed);
            if (match) {
                const name = match[3];
                const column = line.indexOf(name);
                const memberSymbol = {
                    name,
                    kind: match[2] === 'def' ? 'function' : 'field',
                    source: 'workspace',
                    containerLabel: symbol.containerLabel,
                    signature: trimmed,
                    location: new vscode.Location(symbol.declarationUri, new vscode.Position(lineIndex, Math.max(column, 0))),
                    declarationUri: symbol.declarationUri,
                    isStatic: Boolean(match[1]),
                };
                members.set(`${match[1] ? 'static' : 'instance'}:${name}`, memberSymbol);
            }
        }
        return members;
    }
    buildChildSymbol(parent, name, symbol, isStatic) {
        return {
            name,
            kind: symbol.kind ?? 'symbol',
            source: parent.source,
            containerLabel: `${parent.containerLabel}.${parent.name}`,
            signature: (0, model_1.symbolSignature)(name, symbol),
            typeText: symbol.type,
            importPath: parent.importPath,
            manifestPath: parent.manifestPath,
            textInsert: undefined,
            textInsertOrigin: parent.textInsertOrigin,
            symbol,
            declarationUri: parent.declarationUri,
            isStatic,
        };
    }
    async inferVariableSymbol(document, name, position) {
        const localBinding = this.scanLocalBindings(document, position).get(name);
        if (localBinding?.typeSymbol) {
            return { symbol: localBinding.typeSymbol, instanceContext: true };
        }
        const endLine = position?.line ?? document.lineCount - 1;
        const lines = document.getText(new vscode.Range(0, 0, endLine, document.lineAt(endLine).text.length)).split(/\r?\n/);
        for (let index = lines.length - 1; index >= 0; index--) {
            const line = lines[index];
            const annotated = this.matchNamedPattern(TYPE_ANNOTATION_PATTERN, line, name);
            if (annotated) {
                const resolved = this.resolveTypeExpression(annotated, document);
                if (resolved) {
                    return { symbol: resolved, instanceContext: true };
                }
            }
            const constructed = this.matchNamedPattern(NEW_EXPRESSION_PATTERN, line, name);
            if (constructed) {
                const resolved = this.resolveTypeExpression(constructed, document);
                if (resolved) {
                    return { symbol: resolved, instanceContext: true };
                }
            }
            const called = this.matchNamedPattern(CALL_EXPRESSION_PATTERN, line, name);
            if (called) {
                const resolvedCallable = await this.resolveChain(document, called.split('.'), position);
                const resolvedType = this.resolveReturnTypeSymbol(resolvedCallable, document);
                if (resolvedType) {
                    return { symbol: resolvedType, instanceContext: true };
                }
            }
        }
        return undefined;
    }
    async listMembers(symbol, includeWorkspaceFallback = false) {
        return this.listMembersForContext(symbol, includeWorkspaceFallback, symbol.isStatic === false);
    }
    async listMembersForContext(symbol, includeWorkspaceFallback = false, instanceContext = false) {
        const result = [];
        if (symbol.symbol) {
            const entries = instanceContext
                ? Object.entries(symbol.symbol.instance_members ?? {})
                : Object.entries(symbol.symbol.members ?? {});
            for (const [name, member] of entries) {
                result.push(this.buildChildSymbol(symbol, name, member, !instanceContext));
            }
        }
        if (includeWorkspaceFallback && symbol.declarationUri && symbol.location) {
            const key = `${symbol.declarationUri.toString()}#${symbol.name}`;
            let workspaceMembers = this.workspaceTypeMembers.get(key);
            if (!workspaceMembers) {
                workspaceMembers = await this.scanWorkspaceTypeMembers(symbol);
                this.workspaceTypeMembers.set(key, workspaceMembers);
            }
            for (const member of workspaceMembers.values()) {
                if (instanceContext && member.isStatic) {
                    continue;
                }
                if (!instanceContext && member.isStatic === false) {
                    continue;
                }
                if (result.some((entry) => entry.name === member.name)) {
                    continue;
                }
                result.push(member);
            }
        }
        return result.sort((left, right) => left.name.localeCompare(right.name));
    }
    resolveNamedOrTypedSymbol(name, document) {
        return this.prioritize(name, document)[0] ?? this.resolveTypeExpression(name, document);
    }
    resolveTypeExpression(typeExpression, document) {
        const candidates = extractTypeIdentifiers(typeExpression);
        for (const candidate of candidates) {
            const symbol = this.prioritize(candidate, document)[0];
            if (symbol) {
                return symbol;
            }
        }
        return undefined;
    }
    resolveReturnTypeSymbol(symbol, document) {
        if (!symbol?.symbol) {
            return symbol;
        }
        const manifest = symbol.symbol;
        if (manifest.type_ref) {
            const resolved = this.resolveManifestTypeRef(manifest.type_ref, document);
            if (resolved) {
                return resolved;
            }
        }
        if (manifest.callable?.return_type) {
            const resolved = this.resolveManifestTypeRef(manifest.callable.return_type, document);
            if (resolved) {
                return resolved;
            }
        }
        if (manifest.callable?.return) {
            const resolved = this.resolveTypeExpression(manifest.callable.return, document);
            if (resolved) {
                return resolved;
            }
        }
        if (manifest.type) {
            const resolved = this.resolveTypeExpression(manifest.type, document);
            if (resolved) {
                return resolved;
            }
        }
        return symbol;
    }
    resolveManifestTypeRef(typeRef, document) {
        if (typeRef.module && typeRef.symbol) {
            const module = this.modules.get(typeRef.module);
            const fromModule = module?.exports.get(typeRef.symbol);
            if (fromModule) {
                return fromModule;
            }
        }
        if (typeRef.name) {
            const local = this.prioritize(typeRef.name, document)[0];
            if (local) {
                return local;
            }
        }
        for (const arg of typeRef.args ?? []) {
            const resolved = this.resolveManifestTypeRef(arg, document);
            if (resolved) {
                return resolved;
            }
        }
        for (const option of typeRef.options ?? []) {
            const resolved = this.resolveManifestTypeRef(option, document);
            if (resolved) {
                return resolved;
            }
        }
        return undefined;
    }
    resolveLocalTypeParameter(document, name, position) {
        if (!position) {
            return undefined;
        }
        const startLine = Math.max(position.line - 40, 0);
        for (let lineIndex = position.line; lineIndex >= startLine; lineIndex--) {
            const line = document.lineAt(lineIndex).text;
            const match = GENERIC_DECLARATION_PATTERN.exec(line);
            if (!match) {
                continue;
            }
            const parameters = match[1].split(',').map((entry) => entry.trim()).filter(Boolean);
            for (const parameter of parameters) {
                const parameterName = parameter.split(/\s+/)[0];
                if (parameterName !== name) {
                    continue;
                }
                const column = line.indexOf(parameterName);
                return {
                    name,
                    kind: 'type-parameter',
                    source: 'workspace',
                    containerLabel: vscode.workspace.asRelativePath(document.uri),
                    signature: `type parameter ${name}`,
                    location: new vscode.Location(document.uri, new vscode.Position(lineIndex, Math.max(column, 0))),
                    declarationUri: document.uri,
                };
            }
        }
        return undefined;
    }
    matchNamedPattern(pattern, line, variableName) {
        const match = pattern.exec(line);
        if (!match || match[1] !== variableName) {
            return undefined;
        }
        return match[2]?.trim();
    }
    async indexWorkspaceSources() {
        const files = await vscode.workspace.findFiles('**/*.pf', WORKSPACE_EXCLUDE);
        await Promise.all(files.map(async (uri) => {
            const bytes = await vscode.workspace.fs.readFile(uri);
            const text = Buffer.from(bytes).toString('utf8');
            const lines = text.split(/\r?\n/);
            const importPath = workspaceImportPath(uri);
            let module = this.modules.get(importPath);
            if (!module) {
                module = {
                    moduleKey: vscode.workspace.asRelativePath(uri),
                    importPath,
                    source: 'workspace',
                    originUri: uri,
                    manifestPath: vscode.workspace.asRelativePath(uri),
                    exports: new Map(),
                    textInserts: {},
                };
                this.modules.set(importPath, module);
            }
            lines.forEach((line, lineIndex) => {
                if (/^\s+/.test(line)) {
                    return;
                }
                const trimmed = line.trim();
                const match = TOP_LEVEL_DECLARATION.exec(trimmed);
                if (!match) {
                    return;
                }
                const kind = match[1];
                const name = match[2];
                const column = line.indexOf(name);
                const location = new vscode.Location(uri, new vscode.Position(lineIndex, Math.max(column, 0)));
                const symbol = {
                    name,
                    kind,
                    source: 'workspace',
                    containerLabel: vscode.workspace.asRelativePath(uri),
                    importPath,
                    signature: trimmed,
                    location,
                    declarationUri: uri,
                };
                this.add(symbol);
                module?.exports.set(name, symbol);
            });
        }));
    }
    async indexWorkspaceBundles() {
        const bundles = await vscode.workspace.findFiles('**/*.pfx', WORKSPACE_EXCLUDE);
        for (const bundleUri of bundles) {
            try {
                const bytes = await vscode.workspace.fs.readFile(bundleUri);
                const zip = await jszip_1.default.loadAsync(bytes);
                const entry = zip.file('META-INF/polyloft.types.json');
                if (!entry) {
                    continue;
                }
                const manifestText = await entry.async('string');
                this.addManifest(JSON.parse(manifestText), bundleUri, 'bundle');
            }
            catch (error) {
                this.output.appendLine(`[polyloft-bvm] Failed to index bundle ${bundleUri.fsPath}: ${String(error)}`);
            }
        }
    }
    async indexWorkspaceManifestFiles() {
        const manifests = await vscode.workspace.findFiles('**/polyloft.types.json', WORKSPACE_EXCLUDE);
        for (const uri of manifests) {
            await this.indexManifestUri(uri, 'manifest');
        }
    }
    async indexManifestFiles(pathsFromConfig) {
        for (const configuredPath of pathsFromConfig) {
            const uris = await this.resolveConfiguredPath(configuredPath);
            for (const uri of uris) {
                await this.indexManifestUri(uri, 'manifest');
            }
        }
    }
    async resolveConfiguredPath(configuredPath) {
        if (path.isAbsolute(configuredPath)) {
            return [vscode.Uri.file(configuredPath)];
        }
        const folders = vscode.workspace.workspaceFolders ?? [];
        return folders.map((folder) => vscode.Uri.file(path.join(folder.uri.fsPath, configuredPath)));
    }
    async indexManifestUri(uri, source) {
        try {
            const bytes = await vscode.workspace.fs.readFile(uri);
            const manifest = JSON.parse(Buffer.from(bytes).toString('utf8'));
            this.addManifest(manifest, uri, source);
        }
        catch (error) {
            this.output.appendLine(`[polyloft-bvm] Failed to index manifest ${uri.fsPath}: ${String(error)}`);
        }
    }
    addManifest(manifest, originUri, source) {
        if (manifest.modules) {
            for (const [moduleKey, moduleValue] of Object.entries(manifest.modules)) {
                this.addModuleManifest(moduleKey, moduleValue, originUri, source);
            }
        }
        if (manifest.symbols) {
            for (const [name, symbol] of Object.entries(manifest.symbols)) {
                this.add({
                    name,
                    kind: symbol.kind ?? 'symbol',
                    source,
                    containerLabel: path.basename(originUri.fsPath),
                    manifestPath: originUri.scheme === 'file' ? vscode.workspace.asRelativePath(originUri, false) : originUri.path,
                    signature: (0, model_1.symbolSignature)(name, symbol),
                    typeText: symbol.type,
                    symbol,
                });
            }
        }
    }
    addModuleManifest(moduleKey, module, originUri, source) {
        const importPath = module.import_path ?? moduleKey;
        const manifestPath = originUri.scheme === 'file' ? vscode.workspace.asRelativePath(originUri, false) : originUri.path;
        const textInserts = module.text_inserts ?? {};
        const indexedModule = {
            moduleKey,
            importPath,
            source,
            originUri,
            manifestPath,
            exports: new Map(),
            textInserts,
        };
        for (const [name, symbol] of Object.entries(module.exports ?? {})) {
            const entry = {
                name,
                kind: symbol.kind ?? 'symbol',
                source,
                containerLabel: importPath,
                manifestPath,
                importPath,
                signature: (0, model_1.symbolSignature)(name, symbol),
                typeText: symbol.type,
                textInsert: textInserts[name],
                textInsertOrigin: originUri,
                symbol,
                isStatic: undefined,
            };
            indexedModule.exports.set(name, entry);
            this.add(entry);
        }
        for (const [name, symbol] of Object.entries(module.functions ?? {})) {
            if (indexedModule.exports.has(name)) {
                continue;
            }
            const entry = {
                name,
                kind: symbol.kind ?? 'function',
                source,
                containerLabel: importPath,
                manifestPath,
                importPath,
                signature: (0, model_1.symbolSignature)(name, symbol),
                typeText: symbol.type,
                textInsert: textInserts[name],
                textInsertOrigin: originUri,
                symbol,
                isStatic: undefined,
            };
            indexedModule.exports.set(name, entry);
            this.add(entry);
        }
        for (const [name, insert] of Object.entries(textInserts)) {
            if (indexedModule.exports.has(name)) {
                continue;
            }
            this.add({
                name,
                kind: insert.kind,
                source,
                containerLabel: importPath,
                manifestPath,
                importPath,
                signature: `${name} [embedded source]`,
                textInsert: insert,
                textInsertOrigin: originUri,
            });
        }
        this.modules.set(importPath, indexedModule);
    }
    add(symbol) {
        const bucket = this.symbols.get(symbol.name) ?? [];
        bucket.push(symbol);
        this.symbols.set(symbol.name, bucket);
    }
    isTypeLikeSymbol(symbol) {
        switch (symbol.kind) {
            case 'class':
            case 'interface':
            case 'record':
            case 'enum':
            case 'primitive':
            case 'type-parameter':
                return true;
            default:
                return Boolean(symbol.symbol?.constructors) || Boolean(symbol.symbol?.instance_members) || Boolean(symbol.symbol?.members && symbol.symbol.callable?.return === symbol.name);
        }
    }
    localTypeParameters(document, position) {
        const startLine = Math.max(position.line - 40, 0);
        const items = [];
        for (let lineIndex = position.line; lineIndex >= startLine; lineIndex--) {
            const line = document.lineAt(lineIndex).text;
            const match = GENERIC_DECLARATION_PATTERN.exec(line);
            if (!match) {
                continue;
            }
            const parameters = match[1].split(',').map((entry) => entry.trim()).filter(Boolean);
            for (const parameter of parameters) {
                const parameterName = parameter.split(/\s+/)[0];
                const column = line.indexOf(parameterName);
                items.push({
                    name: parameterName,
                    kind: 'type-parameter',
                    source: 'workspace',
                    containerLabel: vscode.workspace.asRelativePath(document.uri),
                    signature: `type parameter ${parameterName}`,
                    location: new vscode.Location(document.uri, new vscode.Position(lineIndex, Math.max(column, 0))),
                    declarationUri: document.uri,
                });
            }
            break;
        }
        return items;
    }
    resolveLocalBindingSymbol(document, name, position) {
        const binding = this.scanLocalBindings(document, position).get(name);
        if (!binding) {
            return undefined;
        }
        return {
            name,
            kind: 'variable',
            source: 'workspace',
            containerLabel: vscode.workspace.asRelativePath(document.uri),
            signature: binding.typeText ? `${name}: ${binding.typeText}` : name,
            location: binding.location,
            declarationUri: document.uri,
            symbol: binding.typeSymbol?.symbol,
            typeText: binding.typeText,
        };
    }
    scanLocalBindings(document, position) {
        const bindings = new Map();
        const endLine = position?.line ?? document.lineCount - 1;
        for (let lineIndex = 0; lineIndex <= endLine; lineIndex++) {
            const rawLine = document.lineAt(lineIndex).text;
            const line = lineIndex === endLine && position
                ? rawLine.slice(0, position.character)
                : rawLine;
            const declaration = LOCAL_DECLARATION_PATTERN.exec(line);
            if (declaration) {
                const name = declaration[1];
                const typeText = declaration[2]?.trim();
                const expression = declaration[3]?.trim();
                const typeSymbol = typeText
                    ? this.resolveTypeExpression(typeText, document)
                    : this.resolveValueTypeExpression(expression, document, position, bindings);
                bindings.set(name, {
                    name,
                    location: new vscode.Location(document.uri, new vscode.Position(lineIndex, Math.max(rawLine.indexOf(name), 0))),
                    typeSymbol,
                    typeText: typeText ?? typeSymbol?.name,
                });
                continue;
            }
            const forBinding = FOR_BINDING_PATTERN.exec(line);
            if (forBinding) {
                const name = forBinding[1];
                bindings.set(name, {
                    name,
                    location: new vscode.Location(document.uri, new vscode.Position(lineIndex, Math.max(rawLine.indexOf(name), 0))),
                });
                continue;
            }
            const catchBinding = CATCH_BINDING_PATTERN.exec(line);
            if (catchBinding) {
                const name = catchBinding[1];
                const typeText = catchBinding[2]?.trim();
                bindings.set(name, {
                    name,
                    location: new vscode.Location(document.uri, new vscode.Position(lineIndex, Math.max(rawLine.indexOf(name), 0))),
                    typeSymbol: typeText ? this.resolveTypeExpression(typeText, document) : undefined,
                    typeText,
                });
                continue;
            }
            const switchBinding = SWITCH_BINDING_PATTERN.exec(line);
            if (switchBinding) {
                const name = switchBinding[1];
                const typeText = switchBinding[2]?.trim();
                bindings.set(name, {
                    name,
                    location: new vscode.Location(document.uri, new vscode.Position(lineIndex, Math.max(rawLine.indexOf(name), 0))),
                    typeSymbol: this.resolveTypeExpression(typeText, document),
                    typeText,
                });
                continue;
            }
            const reassignment = REASSIGNMENT_PATTERN.exec(line);
            if (reassignment && !/^\s*(?:let|var|const|final|def|class|interface|record|enum)\b/.test(line)) {
                const name = reassignment[1];
                const existing = bindings.get(name);
                if (!existing) {
                    continue;
                }
                const typeSymbol = this.resolveValueTypeExpression(reassignment[2]?.trim(), document, position, bindings);
                bindings.set(name, {
                    ...existing,
                    typeSymbol: typeSymbol ?? existing.typeSymbol,
                    typeText: typeSymbol?.name ?? existing.typeText,
                });
            }
        }
        return bindings;
    }
    resolveValueTypeExpression(expression, document, position, bindings) {
        const trimmed = expression?.trim();
        if (!trimmed) {
            return undefined;
        }
        if (/^"(?:[^"\\]|\\.)*"$/.test(trimmed) || /^'(?:[^'\\]|\\.)*'$/.test(trimmed)) {
            return this.resolveTypeExpression('String', document);
        }
        if (/^(?:true|false)$/.test(trimmed)) {
            return this.resolveTypeExpression('bool', document);
        }
        if (/^nil$/.test(trimmed)) {
            return this.resolveTypeExpression('nil', document);
        }
        if (/^-?\d+$/.test(trimmed)) {
            return this.resolveTypeExpression('int', document);
        }
        if (/^-?\d+\.\d+(?:[eE][+-]?\d+)?f?$/.test(trimmed)) {
            return this.resolveTypeExpression('float', document);
        }
        if (/^\[.*\]$/.test(trimmed)) {
            return this.resolveTypeExpression('array', document);
        }
        if (/^\{.*\}$/.test(trimmed)) {
            return this.resolveTypeExpression('map', document);
        }
        const constructed = /^new\s+([^(:\r\n]+)/.exec(trimmed);
        if (constructed) {
            return this.resolveTypeExpression(constructed[1], document);
        }
        const called = /^([A-Za-z_][\w.]*)\s*\(/.exec(trimmed);
        if (called) {
            const resolvedCallable = this.resolveTypeFromCallChain(document, called[1], position);
            if (resolvedCallable) {
                return resolvedCallable;
            }
        }
        if (/^[A-Za-z_][\w.]*$/.test(trimmed)) {
            const local = bindings.get(trimmed);
            if (local?.typeSymbol) {
                return local.typeSymbol;
            }
            return this.resolveTypeExpression(trimmed, document);
        }
        return undefined;
    }
    resolveTypeFromCallChain(document, chainText, position) {
        const parts = chainText.split('.').filter(Boolean);
        if (parts.length === 0) {
            return undefined;
        }
        const imports = this.parseImports(document);
        let current;
        let startIndex = 1;
        const namespaceImport = imports.namespaceImports.get(parts[0]);
        if (namespaceImport && parts.length > 1) {
            current = this.resolveNamespaceExport(namespaceImport, parts[1]);
            startIndex = 2;
        }
        else {
            const root = this.resolveNamedOrTypedSymbol(parts[0], document);
            if (!root) {
                return undefined;
            }
            current = { symbol: root, instanceContext: false };
        }
        for (const part of parts.slice(startIndex)) {
            if (!current) {
                return undefined;
            }
            const next = this.resolveMemberFromManifest(current.symbol, part, current.instanceContext);
            if (!next) {
                return undefined;
            }
            current = next;
        }
        if (current?.symbol) {
            return this.resolveReturnTypeSymbol(current.symbol, document);
        }
        return undefined;
    }
}
exports.PolyloftWorkspaceIndex = PolyloftWorkspaceIndex;
function workspaceImportPath(uri) {
    const relativePath = vscode.workspace.asRelativePath(uri, false).replace(/\\/g, '/');
    let normalized = relativePath;
    for (const prefix of ['src/', 'lib/', 'libs/']) {
        if (normalized.startsWith(prefix)) {
            normalized = normalized.slice(prefix.length);
            break;
        }
        const slash = normalized.indexOf('/');
        if (slash > 0) {
            const nested = normalized.slice(slash + 1);
            if (nested.startsWith(prefix)) {
                normalized = nested.slice(prefix.length);
                break;
            }
        }
    }
    normalized = normalized.replace(/\.pf$/, '').replace(/\/index$/, '');
    return normalized;
}
function escapeRegExp(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
function extractTypeIdentifiers(typeExpression) {
    const text = typeExpression.trim();
    if (!text) {
        return [];
    }
    const identifiers = text.match(/[A-Za-z_][\w.]*/g) ?? [];
    const seen = new Set();
    const ordered = [];
    for (const identifier of identifiers) {
        if (seen.has(identifier)) {
            continue;
        }
        seen.add(identifier);
        ordered.push(identifier);
    }
    return ordered;
}
//# sourceMappingURL=indexer.js.map