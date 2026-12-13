#!/usr/bin/env node

import { existsSync, readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SemanticAnalyzer } from './checker/analyzer.js';
import { compileProject } from './compiler.js';
import { Lexer } from './lexer/lexer.js';
import { Parser } from './parser/parser.js';
import { CraftError } from './utils/errors.js';
import { formatCraftScript } from './formatter/formatter.js';

interface LspMessage {
  jsonrpc: '2.0';
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
}

interface LspDiagnostic {
  range: {
    start: { line: number; character: number };
    end: { line: number; character: number };
  };
  severity: number;
  source: string;
  message: string;
}

const openDocuments = new Map<string, string>();
let inputBuffer: Buffer = Buffer.alloc(0);

function sendMessage(payload: object): void {
  const json = JSON.stringify(payload);
  const byteLength = Buffer.byteLength(json, 'utf-8');
  process.stdout.write(`Content-Length: ${byteLength}\r\n\r\n${json}`);
}

function publishDiagnostics(uri: string, diagnostics: LspDiagnostic[]): void {
  sendMessage({
    jsonrpc: '2.0',
    method: 'textDocument/publishDiagnostics',
    params: { uri, diagnostics },
  });
}

function findTokenEnd(text: string, line0: number, col0: number): number {
  const lines = text.split('\n');
  const lineText = lines[line0] ?? '';
  if (col0 >= lineText.length) return col0 + 1;

  let end = col0;
  while (end < lineText.length && /[a-zA-Z0-9_.]/.test(lineText[end])) {
    end++;
  }
  return Math.max(col0 + 1, end);
}

function validateDocument(uri: string, text: string): void {
  if (!uri.startsWith('file://')) return;
  const fsPath = fileURLToPath(uri);

  try {
    compileProject(fsPath, openDocuments);
    publishDiagnostics(uri, []);
  } catch (error) {
    if (error instanceof CraftError) {
      if (!error.filePath || error.filePath === fsPath) {
        const line0 = Math.max(0, error.line - 1);
        const col0 = Math.max(0, error.column - 1);
        const endCol0 = findTokenEnd(text, line0, col0);

        publishDiagnostics(uri, [
          {
            range: {
              start: { line: line0, character: col0 },
              end: { line: line0, character: endCol0 },
            },
            severity: 1,
            source: `CraftScript (${error.phase})`,
            message: error.message,
          },
        ]);
      } else {
        publishDiagnostics(uri, [
          {
            range: {
              start: { line: 0, character: 0 },
              end: { line: 0, character: 1 },
            },
            severity: 1,
            source: `CraftScript (${error.phase})`,
            message: `En '${basename(error.filePath)}': ${error.message}`,
          },
        ]);
      }
      return;
    }

    if (error instanceof Error) {
      publishDiagnostics(uri, [
        {
          range: {
            start: { line: 0, character: 0 },
            end: { line: 0, character: 1 },
          },
          severity: 1,
          source: 'CraftScript',
          message: error.message,
        },
      ]);
    }
  }
}

function getAnalyzer(fsPath: string, text: string): SemanticAnalyzer {
  try {
    const project = compileProject(fsPath, openDocuments);
    return new SemanticAnalyzer(project.modules, openDocuments);
  } catch {
    try {
      const tokens = new Lexer(text).tokenize();
      const ast = new Parser(tokens).parse();
      const fallbackMap = new Map([[fsPath, { filePath: fsPath, ast }]]);
      return new SemanticAnalyzer(fallbackMap, openDocuments);
    } catch {
      return new SemanticAnalyzer(new Map(), openDocuments);
    }
  }
}

function mapKindToLsp(kind: string): number {
  switch (kind) {
    case 'method': return 2;
    case 'function': return 3;
    case 'field': return 5;
    case 'variable':
    case 'parameter': return 6;
    case 'type': return 7;
    case 'keyword': return 14;
    case 'struct': return 22;
    default: return 6;
  }
}

function handleMessage(msg: LspMessage): void {
  if (!msg.method) return;

  switch (msg.method) {
    case 'initialize':
      if (msg.id !== undefined) {
        sendMessage({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            capabilities: {
              textDocumentSync: 1,
              hoverProvider: true,
              definitionProvider: true,
              documentFormattingProvider: true,
              renameProvider: {
                prepareProvider: true,
              },
              completionProvider: {
                triggerCharacters: ['.'],
              },
            },
          },
        });
      }
      break;

    case 'shutdown':
      if (msg.id !== undefined) {
        sendMessage({ jsonrpc: '2.0', id: msg.id, result: null });
      }
      break;

    case 'exit':
      process.exit(0);
      break;

    case 'textDocument/hover': {
      if (msg.id === undefined) break;
      const td = msg.params?.textDocument as { uri?: string } | undefined;
      const pos = msg.params?.position as { line?: number; character?: number } | undefined;

      if (!td?.uri || pos?.line === undefined || pos?.character === undefined || !td.uri.startsWith('file://')) {
        sendMessage({ jsonrpc: '2.0', id: msg.id, result: null });
        break;
      }

      const fsPath = fileURLToPath(td.uri);
      const docText = openDocuments.get(fsPath) ?? '';
      const analyzer = getAnalyzer(fsPath, docText);
      const hover = analyzer.getHover(fsPath, pos.line + 1, pos.character + 1);

      sendMessage({
        jsonrpc: '2.0',
        id: msg.id,
        result: hover ? { contents: { kind: 'markdown', value: hover.contents } } : null,
      });
      break;
    }

    case 'textDocument/definition': {
      if (msg.id === undefined) break;
      const td = msg.params?.textDocument as { uri?: string } | undefined;
      const pos = msg.params?.position as { line?: number; character?: number } | undefined;

      if (!td?.uri || pos?.line === undefined || pos?.character === undefined || !td.uri.startsWith('file://')) {
        sendMessage({ jsonrpc: '2.0', id: msg.id, result: null });
        break;
      }

      const fsPath = fileURLToPath(td.uri);
      const docText = openDocuments.get(fsPath) ?? '';
      const analyzer = getAnalyzer(fsPath, docText);
      const def = analyzer.getDefinition(fsPath, pos.line + 1, pos.character + 1);

      if (!def) {
        sendMessage({ jsonrpc: '2.0', id: msg.id, result: null });
      } else {
        sendMessage({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            uri: pathToFileURL(def.filePath).toString(),
            range: {
              start: { line: Math.max(0, def.line - 1), character: Math.max(0, def.column - 1) },
              end: { line: Math.max(0, def.line - 1), character: Math.max(0, def.column - 1 + def.length) },
            },
          },
        });
      }
      break;
    }

    case 'textDocument/completion': {
      if (msg.id === undefined) break;
      const td = msg.params?.textDocument as { uri?: string } | undefined;
      const pos = msg.params?.position as { line?: number; character?: number } | undefined;

      if (!td?.uri || pos?.line === undefined || pos?.character === undefined || !td.uri.startsWith('file://')) {
        sendMessage({ jsonrpc: '2.0', id: msg.id, result: [] });
        break;
      }

      const fsPath = fileURLToPath(td.uri);
      const docText = openDocuments.get(fsPath) ?? '';
      const analyzer = getAnalyzer(fsPath, docText);
      const items = analyzer.getCompletions(fsPath, pos.line + 1, pos.character + 1, docText);

      const lspItems = items.map((it) => ({
        label: it.label,
        kind: mapKindToLsp(it.kind),
        detail: it.detail,
        documentation: it.documentation,
      }));

      sendMessage({ jsonrpc: '2.0', id: msg.id, result: lspItems });
      break;
    }

    case 'textDocument/didOpen': {
      const td = msg.params?.textDocument as { uri?: string; text?: string } | undefined;
      if (td?.uri && typeof td.text === 'string' && td.uri.startsWith('file://')) {
        openDocuments.set(fileURLToPath(td.uri), td.text);
        validateDocument(td.uri, td.text);
      }
      break;
    }

    case 'textDocument/didChange': {
      const td = msg.params?.textDocument as { uri?: string } | undefined;
      const changes = msg.params?.contentChanges as Array<{ text?: string }> | undefined;
      const newText = changes?.[changes.length - 1]?.text;
      if (td?.uri && typeof newText === 'string' && td.uri.startsWith('file://')) {
        openDocuments.set(fileURLToPath(td.uri), newText);
        validateDocument(td.uri, newText);
      }
      break;
    }

    case 'textDocument/didSave': {
      const td = msg.params?.textDocument as { uri?: string } | undefined;
      if (td?.uri && td.uri.startsWith('file://')) {
        const fsPath = fileURLToPath(td.uri);
        const text = openDocuments.get(fsPath);
        if (text !== undefined) {
          validateDocument(td.uri, text);
        }
      }
      break;
    }

    case 'textDocument/didClose': {
      const td = msg.params?.textDocument as { uri?: string } | undefined;
      if (td?.uri && td.uri.startsWith('file://')) {
        openDocuments.delete(fileURLToPath(td.uri));
        publishDiagnostics(td.uri, []);
      }
      break;
    }

    case 'textDocument/formatting': {
      if (msg.id === undefined) break;
      const td = msg.params?.textDocument as { uri?: string } | undefined;
      if (!td?.uri || !td.uri.startsWith('file://')) {
        sendMessage({ jsonrpc: '2.0', id: msg.id, result: [] });
        break;
      }

      const fsPath = fileURLToPath(td.uri);
      const liveText = typeof msg.params?.text === 'string' ? msg.params.text : undefined;
      const docText = liveText ?? openDocuments.get(fsPath) ?? (existsSync(fsPath) ? readFileSync(fsPath, 'utf-8') : '');
      let formatted: string;
      try {
        formatted = formatCraftScript(docText);
      } catch {
        // Un documento todavía incompleto no debe modificarse ni dejar
        // pendiente la solicitud de formato del editor.
        sendMessage({ jsonrpc: '2.0', id: msg.id, result: [] });
        break;
      }

      if (formatted === docText) {
        sendMessage({ jsonrpc: '2.0', id: msg.id, result: [] });
      } else {
        const lines = docText.split('\n');
        const lastLine = Math.max(0, lines.length - 1);
        const lastChar = lines[lastLine].length;
        sendMessage({
          jsonrpc: '2.0',
          id: msg.id,
          result: [
            {
              range: {
                start: { line: 0, character: 0 },
                end: { line: lastLine, character: lastChar },
              },
              newText: formatted,
            },
          ],
        });
      }
      break;
    }
    
    case 'textDocument/prepareRename': {
      if (msg.id === undefined) break;
      const td = msg.params?.textDocument as { uri?: string } | undefined;
      const pos = msg.params?.position as { line?: number; character?: number } | undefined;

      if (!td?.uri || pos?.line === undefined || pos?.character === undefined || !td.uri.startsWith('file://')) {
        sendMessage({ jsonrpc: '2.0', id: msg.id, result: null });
        break;
      }

      const fsPath = fileURLToPath(td.uri);
      const docText = openDocuments.get(fsPath) ?? '';
      const analyzer = getAnalyzer(fsPath, docText);
      const prep = analyzer.prepareRename(fsPath, pos.line + 1, pos.character + 1);
      sendMessage({ jsonrpc: '2.0', id: msg.id, result: prep });
      break;
    }

    case 'textDocument/rename': {
      if (msg.id === undefined) break;
      const td = msg.params?.textDocument as { uri?: string } | undefined;
      const pos = msg.params?.position as { line?: number; character?: number } | undefined;
      const newName = msg.params?.newName as string | undefined;

      if (!td?.uri || pos?.line === undefined || pos?.character === undefined || !newName || !td.uri.startsWith('file://')) {
        sendMessage({ jsonrpc: '2.0', id: msg.id, result: null });
        break;
      }

      const fsPath = fileURLToPath(td.uri);
      const docText = openDocuments.get(fsPath) ?? '';
      const analyzer = getAnalyzer(fsPath, docText);
      const edits = analyzer.getRenameEdits(fsPath, pos.line + 1, pos.character + 1, newName);
      sendMessage({ jsonrpc: '2.0', id: msg.id, result: edits });
      break;
    }
  }
}

function processBuffer(): void {
  while (true) {
    const headerEnd = inputBuffer.indexOf('\r\n\r\n');
    if (headerEnd === -1) return;

    const headerStr = inputBuffer.subarray(0, headerEnd).toString('ascii');
    const match = /Content-Length:\s*(\d+)/i.exec(headerStr);
    if (!match) {
      inputBuffer = inputBuffer.subarray(headerEnd + 4);
      continue;
    }

    const contentLength = Number(match[1]);
    const bodyStart = headerEnd + 4;
    if (inputBuffer.length < bodyStart + contentLength) {
      return;
    }

    const bodyStr = inputBuffer.subarray(bodyStart, bodyStart + contentLength).toString('utf-8');
    inputBuffer = inputBuffer.subarray(bodyStart + contentLength);

    try {
      const msg = JSON.parse(bodyStr) as LspMessage;
      handleMessage(msg);
    } catch {
      // Ignorar JSON inválido
    }
  }
}

process.stdin.on('data', (chunk: Buffer | string) => {
  const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf-8');
  inputBuffer = Buffer.concat([inputBuffer, buf]);
  processBuffer();
});
