import * as vscode from 'vscode';

export interface ManifestRoot {
    schema_version?: number;
    kind?: string;
    entry_point?: string;
    modules?: Record<string, ModuleManifest>;
    symbols?: Record<string, SymbolManifest>;
}

export interface ModuleManifest {
    source?: string;
    import_path?: string;
    bundle_entry?: string;
    exports?: Record<string, SymbolManifest>;
    functions?: Record<string, SymbolManifest>;
    text_inserts?: Record<string, TextInsertManifest>;
}

export interface TextInsertManifest {
    kind: string;
    name: string;
    text: string;
    visibility?: string;
}

export interface ManifestTypeRef {
    display: string;
    kind: string;
    name?: string;
    module?: string;
    symbol?: string;
    args?: ManifestTypeRef[];
    options?: ManifestTypeRef[];
}

export interface SymbolManifest {
    kind?: string;
    name?: string;
    type?: string;
    type_ref?: ManifestTypeRef;
    visibility?: string;
    type_params?: string[];
    flags?: string[];
    callable?: CallableManifest;
    constructors?: CallableManifest[];
    constructor_visibility?: string;
    members?: Record<string, SymbolManifest>;
    instance_members?: Record<string, SymbolManifest>;
}

export interface CallableManifest {
    params?: string[];
    param_types?: ManifestTypeRef[];
    return?: string;
    return_type?: ManifestTypeRef;
    variadic?: boolean;
    overloaded?: boolean;
    overloads?: CallableManifest[];
}

export type IndexedSymbolSource = 'workspace' | 'manifest' | 'bundle' | 'builtin';

export interface IndexedSymbol {
    name: string;
    kind: string;
    source: IndexedSymbolSource;
    containerLabel: string;
    signature: string;
    typeText?: string;
    importPath?: string;
    manifestPath?: string;
    location?: vscode.Location;
    textInsert?: TextInsertManifest;
    textInsertOrigin?: vscode.Uri;
    symbol?: SymbolManifest;
    declarationUri?: vscode.Uri;
    isStatic?: boolean;
}

export interface IndexedModule {
    moduleKey: string;
    importPath: string;
    source: IndexedSymbolSource;
    manifestPath?: string;
    originUri?: vscode.Uri;
    exports: Map<string, IndexedSymbol>;
    textInserts: Record<string, TextInsertManifest>;
}

export interface BuiltinManifestEntry {
    label: string;
    manifest: ManifestRoot;
}

export interface ParsedImports {
    namedImports: Map<string, string>;
    namespaceImports: Map<string, string>;
}

function callableSignatureLine(name: string, callable?: CallableManifest, fallbackType?: string): string {
    if (!callable) {
        return fallbackType ? `${name}: ${fallbackType}` : name;
    }
    const params = callable.params ?? [];
    const paramList = params.join(', ');
    const returnType = callable.return ?? 'any';
    return `${name}(${paramList}) -> ${returnType}`;
}

export function callableSignature(name: string, callable?: CallableManifest, fallbackType?: string): string {
    if (!callable) {
        return fallbackType ? `${name}: ${fallbackType}` : name;
    }
    const lines = [callableSignatureLine(name, callable, fallbackType)];
    for (const overload of callable.overloads ?? []) {
        const line = callableSignatureLine(name, overload, fallbackType);
        if (!lines.includes(line)) {
            lines.push(line);
        }
    }
    return lines.join('\n');
}

export function symbolSignature(name: string, symbol: SymbolManifest): string {
    if (symbol.callable) {
        return callableSignature(name, symbol.callable, symbol.type);
    }
    if (symbol.type) {
        return `${name}: ${symbol.type}`;
    }
    return name;
}

export function completionItemKind(kind: string): vscode.CompletionItemKind {
    switch (kind) {
        case 'function':
        case 'native_def':
        case 'function_source':
            return vscode.CompletionItemKind.Function;
        case 'class':
        case 'class_source':
        case 'record_source':
        case 'enum_source':
            return vscode.CompletionItemKind.Class;
        case 'interface':
        case 'interface_source':
            return vscode.CompletionItemKind.Interface;
        case 'module':
            return vscode.CompletionItemKind.Module;
        default:
            return vscode.CompletionItemKind.Variable;
    }
}
