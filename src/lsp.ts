#!/usr/bin/env node

import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileProject } from './compiler.js';
import { CraftError } from './utils/errors.js';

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