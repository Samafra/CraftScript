import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';

interface JsonRpcMsg {
  id?: number;
  method?: string;
  result?: { capabilities?: { textDocumentSync?: number } };
  params?: {
    uri?: string;
    diagnostics?: Array<{
      severity: number;
      source: string;
      message: string;
      range: { start: { line: number; character: number } };
    }>;
  };
}

describe('LSP Server', () => {
  it('responde a initialize y publica diagnósticos en tiempo real', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'craft-lsp-'));
    const server = spawn(process.execPath, ['--import', 'tsx', resolve('src/lsp.ts')], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const received: JsonRpcMsg[] = [];
    let buffer: Buffer = Buffer.alloc(0);

    server.stdout.on('data', (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf-8');
      buffer = Buffer.concat([buffer, buf]);
      while (true) {
        const headerEnd = buffer.indexOf('\r\n\r\n');
        if (headerEnd === -1) break;
        const header = buffer.subarray(0, headerEnd).toString('ascii');
        const match = /Content-Length:\s*(\d+)/i.exec(header);
        if (!match) {
          buffer = buffer.subarray(headerEnd + 4);
          continue;
        }
        const len = Number(match[1]);
        const start = headerEnd + 4;
        if (buffer.length < start + len) break;
        const body = buffer.subarray(start, start + len).toString('utf-8');
        buffer = buffer.subarray(start + len);
        received.push(JSON.parse(body) as JsonRpcMsg);
      }
    });

    const send = (payload: object) => {
      const json = JSON.stringify(payload);
      server.stdin.write(`Content-Length: ${Buffer.byteLength(json, 'utf-8')}\r\n\r\n${json}`);
    };

    const waitFor = (predicate: (m: JsonRpcMsg) => boolean, timeoutMs = 3000) =>
      new Promise<JsonRpcMsg>((resolvePromise, reject) => {
        const start = Date.now();
        const check = () => {
          const found = received.find(predicate);
          if (found) return resolvePromise(found);
          if (Date.now() - start > timeoutMs) {
            return reject(new Error('Timeout esperando respuesta LSP'));
          }
          setTimeout(check, 20);
        };
        check();
      });

    try {
      send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
      const initRes = await waitFor((m) => m.id === 1);
      assert.equal(initRes.result?.capabilities?.textDocumentSync, 1);

      const docUri = pathToFileURL(join(tempDir, 'prueba.csc')).toString();

      // 1. Abrir documento con error de tipos sin guardar en disco
      send({
        jsonrpc: '2.0',
        method: 'textDocument/didOpen',
        params: {
          textDocument: {
            uri: docUri,
            languageId: 'craftscript',
            version: 1,
            text: 'let edad: number = "no soy numero";',
          },
        },
      });

      const errDiag = await waitFor(
        (m) => m.method === 'textDocument/publishDiagnostics' && (m.params?.diagnostics?.length ?? 0) > 0
      );
      assert.equal(errDiag.params?.diagnostics?.[0].severity, 1);
      assert.match(errDiag.params?.diagnostics?.[0].source ?? '', /TypeChecker/);
      assert.equal(errDiag.params?.diagnostics?.[0].range.start.line, 0);

      // 2. Corregir el texto en memoria
      received.length = 0;
      send({
        jsonrpc: '2.0',
        method: 'textDocument/didChange',
        params: {
          textDocument: { uri: docUri, version: 2 },
          contentChanges: [{ text: 'let edad: number = 25;' }],
        },
      });

      const okDiag = await waitFor(
        (m) => m.method === 'textDocument/publishDiagnostics' && m.params?.diagnostics?.length === 0
      );
      assert.equal(okDiag.params?.diagnostics?.length, 0);
    } finally {
      server.kill();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
