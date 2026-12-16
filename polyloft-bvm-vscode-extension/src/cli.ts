import * as fs from 'fs';
import * as childProcess from 'child_process';
import * as path from 'path';
import * as vscode from 'vscode';
import { BuiltinManifestEntry, ManifestRoot } from './model';

type CommandResult = {
    stdout: string;
    stderr: string;
    exitCode: number;
};

type CommandInvocation = {
    command: string;
    baseArgs?: string[];
    cwd?: string;
};

const BUILTIN_TARGETS = ['stdlib', 'primitives', 'runtime'] as const;
const DEFAULT_CLI_COMMAND = 'polyloft-bvm';

export class PolyloftCli {
    public constructor(
        private readonly context: vscode.ExtensionContext,
        private readonly output: vscode.OutputChannel,
    ) {}

    public async loadBuiltinManifests(): Promise<BuiltinManifestEntry[]> {
        const results: BuiltinManifestEntry[] = [];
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

    public async lintDocument(document: vscode.TextDocument): Promise<vscode.Diagnostic[]> {
        const logicalPath = document.uri.scheme === 'file'
            ? document.uri.fsPath
            : this.inlinePathFor(document);
        const cwd = document.uri.scheme === 'file'
            ? path.dirname(logicalPath)
            : this.workspaceRoot();
        const result = await this.runCommand(
            ['runline', '--check', '--stdin', '--path', logicalPath],
            document.getText(),
            cwd,
        );
        if (result.exitCode === 0 || !result.stderr.trim()) {
            return [];
        }
        return parseDiagnostics(result.stderr, document);
    }

    public async runInline(source: string, logicalPath: string, cwd?: string): Promise<CommandResult> {
        return this.runCommand(['runline', '--stdin', '--path', logicalPath], source, cwd);
    }

    public async runFile(filePath: string): Promise<CommandResult> {
        return this.runCommand(['run', filePath], undefined, path.dirname(filePath));
    }

    private async tryGetTypesManifest(target: typeof BUILTIN_TARGETS[number], cachedUri: vscode.Uri, bundled?: ManifestRoot): Promise<ManifestRoot | undefined> {
        const result = await this.runCommand(['types', target], undefined, this.workspaceRoot());
        if (result.exitCode === 0 && result.stdout.trim()) {
            await vscode.workspace.fs.writeFile(cachedUri, Buffer.from(result.stdout, 'utf8'));
            return JSON.parse(result.stdout) as ManifestRoot;
        }
        try {
            const bytes = await vscode.workspace.fs.readFile(cachedUri);
            const text = Buffer.from(bytes).toString('utf8');
            this.output.appendLine(`[polyloft-bvm] Using cached ${target} types manifest.`);
            return JSON.parse(text) as ManifestRoot;
        } catch {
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

    private async readBundledManifest(target: typeof BUILTIN_TARGETS[number]): Promise<ManifestRoot | undefined> {
        try {
            const uri = vscode.Uri.joinPath(this.context.extensionUri, 'builtin-manifests', `${target}.types.json`);
            const bytes = await vscode.workspace.fs.readFile(uri);
            return JSON.parse(Buffer.from(bytes).toString('utf8')) as ManifestRoot;
        } catch {
            return undefined;
        }
    }

    private runCommand(args: string[], stdinText?: string, cwd?: string): Promise<CommandResult> {
        return this.runCommandCandidates(this.resolveCliInvocations(), args, stdinText, cwd);
    }

    private async runCommandCandidates(invocations: CommandInvocation[], args: string[], stdinText?: string, cwd?: string): Promise<CommandResult> {
        let lastResult: CommandResult = { stdout: '', stderr: '', exitCode: 1 };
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

    private executeInvocation(invocation: CommandInvocation, args: string[], stdinText?: string, cwd?: string): Promise<CommandResult> {
        return new Promise((resolve) => {
            const child = childProcess.spawn(invocation.command, [...(invocation.baseArgs ?? []), ...args], {
                cwd: invocation.cwd ?? cwd ?? this.workspaceRoot(),
                shell: false,
            });
            let stdout = '';
            let stderr = '';
            child.stdout.on('data', (chunk: Buffer | string) => {
                stdout += chunk.toString();
            });
            child.stderr.on('data', (chunk: Buffer | string) => {
                stderr += chunk.toString();
            });
            child.on('error', (error: Error) => {
                resolve({ stdout, stderr: stderr || error.message, exitCode: 1 });
            });
            child.on('close', (code: number | null) => {
                resolve({ stdout, stderr, exitCode: code ?? 1 });
            });
            if (stdinText !== undefined) {
                child.stdin.write(stdinText, 'utf8');
            }
            child.stdin.end();
        });
    }

    private resolveCliInvocations(): CommandInvocation[] {
        const configuredPath = vscode.workspace.getConfiguration('polyloftBvm').get<string>('cliPath', DEFAULT_CLI_COMMAND)?.trim();
        if (configuredPath && configuredPath !== DEFAULT_CLI_COMMAND) {
            return [{ command: configuredPath }];
        }

        const invocations: CommandInvocation[] = [];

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

    private isUnsupportedCommandResult(result: CommandResult): boolean {
        const text = `${result.stdout}\n${result.stderr}`;
        return /Usage:\s+polyloft-bvm/.test(text) || /not recognized as an internal or external command/i.test(text);
    }

    private debugCliCandidates(): string[] {
        const root = this.workspaceRoot();
        return [
            path.join(root, 'polyloft-bvm', 'poly.exe'),
            path.join(root, 'polyloft-bvm', 'polyloft.exe'),
            path.join(root, 'poly.exe'),
            path.join(root, 'polyloft.exe'),
        ];
    }

    private workspaceRoot(): string {
        return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd();
    }

    private inlinePathFor(document: vscode.TextDocument): string {
        const base = document.fileName && document.fileName !== 'Untitled-1'
            ? path.basename(document.fileName)
            : 'untitled-inline.pf';
        return path.join(this.workspaceRoot(), base.endsWith('.pf') ? base : `${base}.pf`);
    }
}

function parseDiagnostics(output: string, document: vscode.TextDocument): vscode.Diagnostic[] {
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

function extractMessage(header: string): string {
    const separator = header.indexOf(': ');
    if (separator === -1) {
        return header;
    }
    return header.slice(separator + 2).trim();
}
