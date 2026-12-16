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
exports.PolyloftCli = void 0;
const fs = __importStar(require("fs"));
const childProcess = __importStar(require("child_process"));
const path = __importStar(require("path"));
const vscode = __importStar(require("vscode"));
const BUILTIN_TARGETS = ['stdlib', 'primitives', 'runtime'];
const DEFAULT_CLI_COMMAND = 'polyloft-bvm';
class PolyloftCli {
    constructor(context, output) {
        this.context = context;
        this.output = output;
    }
    async loadBuiltinManifests() {
        const results = [];
        await vscode.workspace.fs.createDirectory(this.context.globalStorageUri);
        for (const target of BUILTIN_TARGETS) {
            const cachedUri = vscode.Uri.joinPath(this.context.globalStorageUri, `${target}.types.json`);
            const bundled = await this.readBundledManifest(target);
            const result = await this.tryGetTypesManifest(target, cachedUri, bundled);
            if (result) {
                results.push({ label: target, manifest: result });
            }
        }
        return results;
    }
    async lintDocument(document) {
        const logicalPath = document.uri.scheme === 'file'
            ? document.uri.fsPath
            : this.inlinePathFor(document);
        const cwd = document.uri.scheme === 'file'
            ? path.dirname(logicalPath)
            : this.workspaceRoot();
        const result = await this.runCommand(['runline', '--check', '--stdin', '--path', logicalPath], document.getText(), cwd);
        if (result.exitCode === 0 || !result.stderr.trim()) {
            return [];
        }
        return parseDiagnostics(result.stderr, document);
    }
    async runInline(source, logicalPath, cwd) {
        return this.runCommand(['runline', '--stdin', '--path', logicalPath], source, cwd);
    }
    async runFile(filePath) {
        return this.runCommand(['run', filePath], undefined, path.dirname(filePath));
    }
    async tryGetTypesManifest(target, cachedUri, bundled) {
        const result = await this.runCommand(['types', target], undefined, this.workspaceRoot());
        if (result.exitCode === 0 && result.stdout.trim()) {
            await vscode.workspace.fs.writeFile(cachedUri, Buffer.from(result.stdout, 'utf8'));
            return JSON.parse(result.stdout);
        }
        try {
            const bytes = await vscode.workspace.fs.readFile(cachedUri);
            const text = Buffer.from(bytes).toString('utf8');
            this.output.appendLine(`[polyloft-bvm] Using cached ${target} types manifest.`);
            return JSON.parse(text);
        }
        catch {
            if (bundled) {
                this.output.appendLine(`[polyloft-bvm] Using bundled ${target} types manifest.`);
                return bundled;
            }
            if (result.stderr.trim()) {
                this.output.appendLine(`[polyloft-bvm] Failed to load ${target} types manifest: ${result.stderr.trim()}`);
            }
            return undefined;
        }
    }
    async readBundledManifest(target) {
        try {
            const uri = vscode.Uri.joinPath(this.context.extensionUri, 'builtin-manifests', `${target}.types.json`);
            const bytes = await vscode.workspace.fs.readFile(uri);
            return JSON.parse(Buffer.from(bytes).toString('utf8'));
        }
        catch {
            return undefined;
        }
    }
    runCommand(args, stdinText, cwd) {
        return this.runCommandCandidates(this.resolveCliInvocations(), args, stdinText, cwd);
    }
    async runCommandCandidates(invocations, args, stdinText, cwd) {
        let lastResult = { stdout: '', stderr: '', exitCode: 1 };
        for (const invocation of invocations) {
            const result = await this.executeInvocation(invocation, args, stdinText, cwd);
            lastResult = result;
            if (result.exitCode === 0) {
                return result;
            }
            if (!this.isUnsupportedCommandResult(result)) {
                return result;
            }
        }
        return lastResult;
    }
    executeInvocation(invocation, args, stdinText, cwd) {
        return new Promise((resolve) => {
            const child = childProcess.spawn(invocation.command, [...(invocation.baseArgs ?? []), ...args], {
                cwd: invocation.cwd ?? cwd ?? this.workspaceRoot(),
                shell: false,
            });
            let stdout = '';
            let stderr = '';
            child.stdout.on('data', (chunk) => {
                stdout += chunk.toString();
            });
            child.stderr.on('data', (chunk) => {
                stderr += chunk.toString();
            });
            child.on('error', (error) => {
                resolve({ stdout, stderr: stderr || error.message, exitCode: 1 });
            });
            child.on('close', (code) => {
                resolve({ stdout, stderr, exitCode: code ?? 1 });
            });
            if (stdinText !== undefined) {
                child.stdin.write(stdinText, 'utf8');
            }
            child.stdin.end();
        });
    }
    resolveCliInvocations() {
        const configuredPath = vscode.workspace.getConfiguration('polyloftBvm').get('cliPath', DEFAULT_CLI_COMMAND)?.trim();
        if (configuredPath && configuredPath !== DEFAULT_CLI_COMMAND) {
            return [{ command: configuredPath }];
        }
        const invocations = [];
        const sourceCliRoot = path.join(this.workspaceRoot(), 'polyloft-bvm');
        if (fs.existsSync(path.join(sourceCliRoot, 'cmd', 'polyloft-bvm', 'main.go'))) {
            invocations.push({ command: 'go', baseArgs: ['run', './cmd/polyloft-bvm'], cwd: sourceCliRoot });
        }
        for (const candidate of this.debugCliCandidates()) {
            if (fs.existsSync(candidate)) {
                invocations.push({ command: candidate });
            }
        }
        invocations.push({ command: configuredPath || DEFAULT_CLI_COMMAND });
        return invocations;
    }
    isUnsupportedCommandResult(result) {
        const text = `${result.stdout}\n${result.stderr}`;
        return /Usage:\s+polyloft-bvm/.test(text) || /not recognized as an internal or external command/i.test(text);
    }
    debugCliCandidates() {
        const root = this.workspaceRoot();
        return [
            path.join(root, 'polyloft-bvm', 'poly.exe'),
            path.join(root, 'polyloft-bvm', 'polyloft.exe'),
            path.join(root, 'poly.exe'),
            path.join(root, 'polyloft.exe'),
        ];
    }
    workspaceRoot() {
        return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd();
    }
    inlinePathFor(document) {
        const base = document.fileName && document.fileName !== 'Untitled-1'
            ? path.basename(document.fileName)
            : 'untitled-inline.pf';
        return path.join(this.workspaceRoot(), base.endsWith('.pf') ? base : `${base}.pf`);
    }
}
exports.PolyloftCli = PolyloftCli;
function parseDiagnostics(output, document) {
    const trimmed = output.trim();
    if (!trimmed) {
        return [];
    }
    const lines = trimmed.split(/\r?\n/);
    const message = extractMessage(lines[0]);
    const locationLine = lines.find((line) => line.startsWith('at ')) ?? '';
    const match = /:(\d+)(?::(\d+))?$/.exec(locationLine);
    let line = 0;
    let column = 0;
    if (match) {
        line = Math.max(Number.parseInt(match[1], 10) - 1, 0);
        column = Math.max(Number.parseInt(match[2] ?? '1', 10) - 1, 0);
    }
    const range = new vscode.Range(new vscode.Position(line, column), new vscode.Position(line, column + 1));
    const diagnostic = new vscode.Diagnostic(range, message, vscode.DiagnosticSeverity.Error);
    diagnostic.source = 'polyloft-bvm';
    diagnostic.code = 'cli';
    return [diagnostic];
}
function extractMessage(header) {
    const separator = header.indexOf(': ');
    if (separator === -1) {
        return header;
    }
    return header.slice(separator + 2).trim();
}
//# sourceMappingURL=cli.js.map