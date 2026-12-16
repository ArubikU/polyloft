import * as path from 'path';
import * as vscode from 'vscode';
import JSZip from 'jszip';
import {
    BuiltinManifestEntry,
    IndexedModule,
    IndexedSymbol,
    ManifestTypeRef,
    ManifestRoot,
    ModuleManifest,
    ParsedImports,
    SymbolManifest,
    TextInsertManifest,
    symbolSignature,
} from './model';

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

type ResolvedChain = {
    symbol: IndexedSymbol;
    instanceContext: boolean;
};

type LocalBinding = {
    name: string;
    location: vscode.Location;
    typeSymbol?: IndexedSymbol;
    typeText?: string;
};

export class PolyloftWorkspaceIndex {
    private readonly output: vscode.OutputChannel;
    private readonly symbols = new Map<string, IndexedSymbol[]>();
    private readonly modules = new Map<string, IndexedModule>();
    private readonly workspaceTypeMembers = new Map<string, Map<string, IndexedSymbol>>();
    private builtinManifests: BuiltinManifestEntry[] = [];

    public constructor(output: vscode.OutputChannel) {
        this.output = output;
    }

    public setBuiltinManifests(entries: BuiltinManifestEntry[]): void {
        this.builtinManifests = [...entries];
    }

    public async refresh(): Promise<void> {
        this.symbols.clear();
        this.modules.clear();
        this.workspaceTypeMembers.clear();
        const config = vscode.workspace.getConfiguration('polyloftBvm');

        for (const entry of this.builtinManifests) {
            this.addManifest(entry.manifest, vscode.Uri.parse(`polyloft-builtin:/${entry.label}.json`), 'builtin');
        }

        if (config.get<boolean>('indexWorkspaceSources', true)) {
            await this.indexWorkspaceSources();
        }

        await this.indexManifestFiles(config.get<string[]>('manifestPaths', []));

        if (config.get<boolean>('indexBundles', true)) {
            await this.indexWorkspaceBundles();
            await this.indexWorkspaceManifestFiles();
        }
    }

    public find(name: string): IndexedSymbol[] {
        return [...(this.symbols.get(name) ?? [])];
    }

    public allSymbols(): IndexedSymbol[] {
        const seen = new Set<string>();
        const items: IndexedSymbol[] = [];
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

    public allModules(): IndexedModule[] {
        return [...this.modules.values()].sort((left, right) => left.importPath.localeCompare(right.importPath));
    }

    public visibleSymbols(document: vscode.TextDocument): IndexedSymbol[] {
        const imports = this.parseImports(document);
        const visible = new Map<string, IndexedSymbol>();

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

    public visibleTypeSymbols(document: vscode.TextDocument, position?: vscode.Position): IndexedSymbol[] {
        const visible = new Map<string, IndexedSymbol>();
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

    public moduleByImportPath(importPath: string): IndexedModule | undefined {
        return this.modules.get(importPath);
    }

    public parseImports(document: vscode.TextDocument): ParsedImports {
        const namedImports = new Map<string, string>();
        const namespaceImports = new Map<string, string>();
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

    public resolveLocalDefinition(document: vscode.TextDocument, name: string, position?: vscode.Position): vscode.Location | undefined {
        return this.scanLocalBindings(document, position).get(name)?.location;
    }

    public prioritize(name: string, document: vscode.TextDocument): IndexedSymbol[] {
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

    public async resolveChain(document: vscode.TextDocument, parts: string[], position?: vscode.Position): Promise<IndexedSymbol | undefined> {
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
        let current: ResolvedChain | undefined;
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

    public async completionCandidatesForChain(document: vscode.TextDocument, parts: string[], position?: vscode.Position): Promise<IndexedSymbol[]> {
        if (parts.length === 0) {
            return [];
        }
        const resolved = await this.resolveChainWithContext(document, parts, position);
        if (!resolved) {
            return [];
        }
        return this.listMembersForContext(resolved.symbol, true, resolved.instanceContext);
    }

    private async resolveChainWithContext(document: vscode.TextDocument, parts: string[], position?: vscode.Position): Promise<ResolvedChain | undefined> {
        if (parts.length === 0) {
            return undefined;
        }
        const imports = this.parseImports(document);
        let current: ResolvedChain | undefined;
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

    private resolveNamespaceExport(importPath: string, exportName?: string): ResolvedChain | undefined {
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

    private async resolveMember(symbol: IndexedSymbol, memberName: string, instanceContext: boolean): Promise<ResolvedChain | undefined> {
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

    private resolveMemberFromManifest(symbol: IndexedSymbol, memberName: string, instanceContext: boolean): ResolvedChain | undefined {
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

    private async resolveWorkspaceMember(symbol: IndexedSymbol, memberName: string, instanceContext = true): Promise<ResolvedChain | undefined> {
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

    private async scanWorkspaceTypeMembers(symbol: IndexedSymbol): Promise<Map<string, IndexedSymbol>> {
        const members = new Map<string, IndexedSymbol>();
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
                const memberSymbol: IndexedSymbol = {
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

    private buildChildSymbol(parent: IndexedSymbol, name: string, symbol: SymbolManifest, isStatic: boolean): IndexedSymbol {
        return {
            name,
            kind: symbol.kind ?? 'symbol',
            source: parent.source,
            containerLabel: `${parent.containerLabel}.${parent.name}`,
            signature: symbolSignature(name, symbol),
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

    public async inferVariableSymbol(document: vscode.TextDocument, name: string, position?: vscode.Position): Promise<ResolvedChain | undefined> {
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

    public async listMembers(symbol: IndexedSymbol, includeWorkspaceFallback = false): Promise<IndexedSymbol[]> {
        return this.listMembersForContext(symbol, includeWorkspaceFallback, symbol.isStatic === false);
    }

    public async listMembersForContext(symbol: IndexedSymbol, includeWorkspaceFallback = false, instanceContext = false): Promise<IndexedSymbol[]> {
        const result: IndexedSymbol[] = [];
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

    private resolveNamedOrTypedSymbol(name: string, document: vscode.TextDocument): IndexedSymbol | undefined {
        return this.prioritize(name, document)[0] ?? this.resolveTypeExpression(name, document);
    }

    private resolveTypeExpression(typeExpression: string, document: vscode.TextDocument): IndexedSymbol | undefined {
        const candidates = extractTypeIdentifiers(typeExpression);
        for (const candidate of candidates) {
            const symbol = this.prioritize(candidate, document)[0];
            if (symbol) {
                return symbol;
            }
        }
        return undefined;
    }

    private resolveReturnTypeSymbol(symbol: IndexedSymbol | undefined, document: vscode.TextDocument): IndexedSymbol | undefined {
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

    private resolveManifestTypeRef(typeRef: ManifestTypeRef, document: vscode.TextDocument): IndexedSymbol | undefined {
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

    private resolveLocalTypeParameter(document: vscode.TextDocument, name: string, position?: vscode.Position): IndexedSymbol | undefined {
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

    private matchNamedPattern(pattern: RegExp, line: string, variableName: string): string | undefined {
        const match = pattern.exec(line);
        if (!match || match[1] !== variableName) {
            return undefined;
        }
        return match[2]?.trim();
    }

    private async indexWorkspaceSources(): Promise<void> {
        const files = await vscode.workspace.findFiles('**/*.pf', WORKSPACE_EXCLUDE);
        await Promise.all(files.map(async (uri: vscode.Uri) => {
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
                    exports: new Map<string, IndexedSymbol>(),
                    textInserts: {},
                };
                this.modules.set(importPath, module);
            }
            lines.forEach((line: string, lineIndex: number) => {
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
                const symbol: IndexedSymbol = {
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

    private async indexWorkspaceBundles(): Promise<void> {
        const bundles = await vscode.workspace.findFiles('**/*.pfx', WORKSPACE_EXCLUDE);
        for (const bundleUri of bundles) {
            try {
                const bytes = await vscode.workspace.fs.readFile(bundleUri);
                const zip = await JSZip.loadAsync(bytes);
                const entry = zip.file('META-INF/polyloft.types.json');
                if (!entry) {
                    continue;
                }
                const manifestText = await entry.async('string');
                this.addManifest(JSON.parse(manifestText) as ManifestRoot, bundleUri, 'bundle');
            } catch (error) {
                this.output.appendLine(`[polyloft-bvm] Failed to index bundle ${bundleUri.fsPath}: ${String(error)}`);
            }
        }
    }

    private async indexWorkspaceManifestFiles(): Promise<void> {
        const manifests = await vscode.workspace.findFiles('**/polyloft.types.json', WORKSPACE_EXCLUDE);
        for (const uri of manifests) {
            await this.indexManifestUri(uri, 'manifest');
        }
    }

    private async indexManifestFiles(pathsFromConfig: string[]): Promise<void> {
        for (const configuredPath of pathsFromConfig) {
            const uris = await this.resolveConfiguredPath(configuredPath);
            for (const uri of uris) {
                await this.indexManifestUri(uri, 'manifest');
            }
        }
    }

    private async resolveConfiguredPath(configuredPath: string): Promise<vscode.Uri[]> {
        if (path.isAbsolute(configuredPath)) {
            return [vscode.Uri.file(configuredPath)];
        }
        const folders = vscode.workspace.workspaceFolders ?? [];
        return folders.map((folder: vscode.WorkspaceFolder) => vscode.Uri.file(path.join(folder.uri.fsPath, configuredPath)));
    }

    private async indexManifestUri(uri: vscode.Uri, source: 'manifest' | 'bundle'): Promise<void> {
        try {
            const bytes = await vscode.workspace.fs.readFile(uri);
            const manifest = JSON.parse(Buffer.from(bytes).toString('utf8')) as ManifestRoot;
            this.addManifest(manifest, uri, source);
        } catch (error) {
            this.output.appendLine(`[polyloft-bvm] Failed to index manifest ${uri.fsPath}: ${String(error)}`);
        }
    }

    private addManifest(manifest: ManifestRoot, originUri: vscode.Uri, source: IndexedSymbol['source']): void {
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
                    signature: symbolSignature(name, symbol),
                    typeText: symbol.type,
                    symbol,
                });
            }
        }
    }

    private addModuleManifest(moduleKey: string, module: ModuleManifest, originUri: vscode.Uri, source: IndexedSymbol['source']): void {
        const importPath = module.import_path ?? moduleKey;
        const manifestPath = originUri.scheme === 'file' ? vscode.workspace.asRelativePath(originUri, false) : originUri.path;
        const textInserts = module.text_inserts ?? {};
        const indexedModule: IndexedModule = {
            moduleKey,
            importPath,
            source,
            originUri,
            manifestPath,
            exports: new Map<string, IndexedSymbol>(),
            textInserts,
        };
        for (const [name, symbol] of Object.entries(module.exports ?? {})) {
            const entry: IndexedSymbol = {
                name,
                kind: symbol.kind ?? 'symbol',
                source,
                containerLabel: importPath,
                manifestPath,
                importPath,
                signature: symbolSignature(name, symbol),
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
            const entry: IndexedSymbol = {
                name,
                kind: symbol.kind ?? 'function',
                source,
                containerLabel: importPath,
                manifestPath,
                importPath,
                signature: symbolSignature(name, symbol),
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

    private add(symbol: IndexedSymbol): void {
        const bucket = this.symbols.get(symbol.name) ?? [];
        bucket.push(symbol);
        this.symbols.set(symbol.name, bucket);
    }

    private isTypeLikeSymbol(symbol: IndexedSymbol): boolean {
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

    private localTypeParameters(document: vscode.TextDocument, position: vscode.Position): IndexedSymbol[] {
        const startLine = Math.max(position.line - 40, 0);
        const items: IndexedSymbol[] = [];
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

    private resolveLocalBindingSymbol(document: vscode.TextDocument, name: string, position?: vscode.Position): IndexedSymbol | undefined {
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

    private scanLocalBindings(document: vscode.TextDocument, position?: vscode.Position): Map<string, LocalBinding> {
        const bindings = new Map<string, LocalBinding>();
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

    private resolveValueTypeExpression(expression: string | undefined, document: vscode.TextDocument, position: vscode.Position | undefined, bindings: Map<string, LocalBinding>): IndexedSymbol | undefined {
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

    private resolveTypeFromCallChain(document: vscode.TextDocument, chainText: string, position?: vscode.Position): IndexedSymbol | undefined {
        const parts = chainText.split('.').filter(Boolean);
        if (parts.length === 0) {
            return undefined;
        }
        const imports = this.parseImports(document);
        let current: ResolvedChain | undefined;
        let startIndex = 1;

        const namespaceImport = imports.namespaceImports.get(parts[0]);
        if (namespaceImport && parts.length > 1) {
            current = this.resolveNamespaceExport(namespaceImport, parts[1]);
            startIndex = 2;
        } else {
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

function workspaceImportPath(uri: vscode.Uri): string {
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

function escapeRegExp(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function extractTypeIdentifiers(typeExpression: string): string[] {
    const text = typeExpression.trim();
    if (!text) {
        return [];
    }
    const identifiers = text.match(/[A-Za-z_][\w.]*/g) ?? [];
    const seen = new Set<string>();
    const ordered: string[] = [];
    for (const identifier of identifiers) {
        if (seen.has(identifier)) {
            continue;
        }
        seen.add(identifier);
        ordered.push(identifier);
    }
    return ordered;
}
