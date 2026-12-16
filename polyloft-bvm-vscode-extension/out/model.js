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
exports.callableSignature = callableSignature;
exports.symbolSignature = symbolSignature;
exports.completionItemKind = completionItemKind;
const vscode = __importStar(require("vscode"));
function callableSignatureLine(name, callable, fallbackType) {
    if (!callable) {
        return fallbackType ? `${name}: ${fallbackType}` : name;
    }
    const params = callable.params ?? [];
    const paramList = params.join(', ');
    const returnType = callable.return ?? 'any';
    return `${name}(${paramList}) -> ${returnType}`;
}
function callableSignature(name, callable, fallbackType) {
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
function symbolSignature(name, symbol) {
    if (symbol.callable) {
        return callableSignature(name, symbol.callable, symbol.type);
    }
    if (symbol.type) {
        return `${name}: ${symbol.type}`;
    }
    return name;
}
function completionItemKind(kind) {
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
//# sourceMappingURL=model.js.map