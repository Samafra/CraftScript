import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';

interface JsonRpcMsg {
  id?: number | null;
  error?: { code: number; message: string };
  method?: string;
  result?: unknown;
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

describe('LSP Server Avanzado', () => {
  it('soporta diagnostics, hover, definition y completion', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'craft-lsp-adv-'));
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
      // 1. Initialize
      send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { rootUri: pathToFileURL(tempDir).href } });
      const initRes = await waitFor((m) => m.id === 1);
      const caps = (initRes.result as { capabilities?: Record<string, unknown> })?.capabilities;
      assert.equal(caps?.hoverProvider, true);
      assert.equal(caps?.definitionProvider, true);

      // 2. Archivo de prueba
      const fileCode = [
        'struct Usuario { nombre: string; }',
        'const u = Usuario { nombre: "Ada" };',
        'print(u.nombre);',
      ].join('\n');

      const docPath = join(tempDir, 'app.csc');
      writeFileSync(docPath, fileCode, 'utf-8');
      const docUri = pathToFileURL(docPath).toString();

      send({
        jsonrpc: '2.0',
        method: 'textDocument/didOpen',
        params: {
          textDocument: { uri: docUri, languageId: 'craftscript', version: 1, text: fileCode },
        },
      });

      // 3. Hover sobre 'u'
      send({
        jsonrpc: '2.0',
        id: 2,
        method: 'textDocument/hover',
        params: { textDocument: { uri: docUri }, position: { line: 2, character: 6 } },
      });
      const hoverRes = await waitFor((m) => m.id === 2);
      const hoverVal = (hoverRes.result as { contents?: { value?: string } })?.contents?.value ?? '';
      assert.match(hoverVal, /Usuario/);

      // 4. Definition sobre 'Usuario'
      send({
        jsonrpc: '2.0',
        id: 3,
        method: 'textDocument/definition',
        params: { textDocument: { uri: docUri }, position: { line: 1, character: 12 } },
      });
      const defRes = await waitFor((m) => m.id === 3);
      const defLoc = defRes.result as { uri?: string; range?: { start?: { line?: number } } };
      assert.equal(defLoc?.uri, docUri);
      assert.equal(defLoc?.range?.start?.line, 0);

      // 5. Completion tras 'u.'
      send({
        jsonrpc: '2.0',
        id: 4,
        method: 'textDocument/completion',
        params: { textDocument: { uri: docUri }, position: { line: 2, character: 8 } },
      });
      const compRes = await waitFor((m) => m.id === 4);
      const items = compRes.result as Array<{ label: string }>;
      assert.ok(items.some((it) => it.label === 'nombre'));

      // 6. Formatting
      send({
        jsonrpc: '2.0',
        id: 5,
        method: 'textDocument/formatting',
        params: { textDocument: { uri: docUri } },
      });
      const fmtRes = await waitFor((m) => m.id === 5);
      assert.ok(Array.isArray(fmtRes.result));
      // El texto del editor puede no haberse guardado ni superar el checker.
      const dirtyText = 'let value:number="a+b"; // x+y';
      send({
        jsonrpc: '2.0', id: 8, method: 'textDocument/formatting',
        params: { textDocument: { uri: docUri }, text: dirtyText },
      });
      const dirtyRes = await waitFor((m) => m.id === 8);
      const edits = dirtyRes.result as Array<{ newText: string }>;
      assert.equal(edits.length, 1);
      assert.equal(edits[0].newText, 'let value: number = "a+b"; // x+y\n');

      for (const [id, text] of [[9, 'let = ;'], [10, edits[0].newText]] as const) {
        send({
          jsonrpc: '2.0', id, method: 'textDocument/formatting',
          params: { textDocument: { uri: docUri }, text },
        });
        assert.deepEqual((await waitFor((m) => m.id === id)).result, []);
      }

      // 7. Prepare Rename y Rename (F2) sobre 'u'
      send({
        jsonrpc: '2.0',
        id: 6,
        method: 'textDocument/prepareRename',
        params: { textDocument: { uri: docUri }, position: { line: 1, character: 6 } },
      });
      const prepRes = await waitFor((m) => m.id === 6);
      assert.equal((prepRes.result as { placeholder?: string })?.placeholder, 'u');

      send({
        jsonrpc: '2.0',
        id: 7,
        method: 'textDocument/rename',
        params: { textDocument: { uri: docUri }, position: { line: 1, character: 6 }, newName: 'usuarioPrincipal' },
      });
      const renameRes = await waitFor((m) => m.id === 7);
      const changes = (renameRes.result as { changes?: Record<string, Array<{ newText: string }>> })?.changes;
      assert.ok(changes && changes[docUri].length >= 2);
      assert.equal(changes[docUri][0].newText, 'usuarioPrincipal');

      // E: errores del protocolo y renombrado inverso con alias.
      const nested = join(tempDir, 'nested');
      mkdirSync(nested);
      const exported = join(tempDir, 'values.csc');
      const direct = join(tempDir, 'direct.csc');
      const aliased = join(nested, 'alias.csc');
      const moduleText = 'export const value = 42;\nprint(value);';
      const directText = 'import { value } from "./values";\nprint(value);';
      const aliasText = 'import { value as localValue } from "../values";\nprint(localValue);';
      writeFileSync(exported, moduleText);
      writeFileSync(direct, directText);
      writeFileSync(aliased, aliasText);
      const uri = (path: string) => pathToFileURL(path).href;
      // El consumidor no está abierto. El alias sí, con texto sin guardar.
      const unsavedAlias = aliasText + '\nprint(localValue);';
      send({
        jsonrpc: '2.0', method: 'textDocument/didOpen', params: {
          textDocument: { uri: uri(aliased), text: unsavedAlias, version: 1 },
        },
      });
      const rename = async (id: number, path: string, line: number, character: number, newName: string) => {
        send({ jsonrpc: '2.0', id, method: 'textDocument/rename', params: {
          textDocument: { uri: uri(path) }, position: { line, character }, newName,
        } });
        return await waitFor(m => m.id === id);
      };
      for (const [id, name] of [[11, 'let'], [12, 'foo-bar'], [13, 'class'], [14, 'globalThis'], [15, 'localValue']] as const) {
        const rejected = await rename(id, exported, 0, 13, name);
        assert.ok(rejected.error, name);
        assert.equal(rejected.result, undefined);
      }
      const result = await rename(16, exported, 0, 13, 'total');
      type Edits = Record<string, Array<{ newText: string; range: { start: { line: number; character: number } } }>>;
      const reverse = (result.result as { changes: Edits })?.changes;
      assert.deepEqual(Object.keys(reverse).sort(), [uri(exported), uri(direct), uri(aliased)].sort());
      assert.equal(reverse[uri(exported)].length, 2);
      assert.equal(reverse[uri(direct)].length, 2);
      assert.equal(reverse[uri(aliased)].length, 1);
      assert.deepEqual(reverse[uri(aliased)][0].range.start, { line: 0, character: 9 });
      assert.equal(readFileSync(exported, 'utf8'), moduleText);

      const alias = await rename(17, aliased, 1, 6, 'localTotal');
      const aliasChanges = (alias.result as { changes: Edits }).changes;
      assert.deepEqual(Object.keys(aliasChanges), [uri(aliased)]);
      assert.equal(aliasChanges[uri(aliased)].length, 3);
      assert.deepEqual(aliasChanges[uri(aliased)][0].range.start, { line: 0, character: 18 });

      const scopePath = join(tempDir, 'scope.csc');
      writeFileSync(scopePath, 'let item = 1;\nfn f(other: number): number { return item + other; }\nprint(f(2));');
      assert.ok((await rename(18, scopePath, 0, 4, 'other')).error);
      writeFileSync(scopePath, 'let item = 1;\nfn f(item: number): number { return item; }\nprint(item);');
      assert.ok((await rename(19, scopePath, 0, 4, 'uniqueItem')).error);
      send({ jsonrpc: '2.0', id: 20, method: 'textDocument/hover', params: { textDocument: { uri: 42 }, position: { line: 0, character: 0 } } });
      assert.equal((await waitFor(m => m.id === 20)).error?.code, -32603);
      send({ jsonrpc: '2.0', id: 21, method: 'craftscript/unknown' });
      assert.equal((await waitFor(m => m.id === 21)).error?.code, -32601);
      server.stdin.write('Content-Length: 1\r\n\r\n{');
      assert.equal((await waitFor(m => m.id === null)).error?.code, -32700);
      // G.1: referencias de tipo obtenidas del checker y no de heurísticas.
      const aliasesFile = join(tempDir, 'aliases.csc');
      writeFileSync(aliasesFile, 'export type LongType<T> = T[];');
      const aliasDoc = join(tempDir, 'alias-use.csc');
      const aliasCode = 'import { LongType as Seq } from "./aliases";\nlet items: Seq<number> = [1];';
      writeFileSync(aliasDoc, aliasCode);
      send({ jsonrpc: '2.0', method: 'textDocument/didOpen', params: {
        textDocument: { uri: uri(aliasDoc), text: aliasCode, version: 1 },
      } });
      const aliasParams = { textDocument: { uri: uri(aliasDoc) }, position: { line: 1, character: 11 } };
      send({ jsonrpc: '2.0', id: 23, method: 'textDocument/hover', params: aliasParams });
      const aliasHover = (await waitFor(m => m.id === 23)).result as { contents: { value: string } };
      assert.match(aliasHover.contents.value, /Seq: number\[\]/);
      send({ jsonrpc: '2.0', id: 24, method: 'textDocument/definition', params: aliasParams });
      assert.deepEqual((await waitFor(m => m.id === 24)).result, {
        uri: uri(aliasesFile), range: { start: { line: 0, character: 12 }, end: { line: 0, character: 20 } },
      });
      send({ jsonrpc: '2.0', id: 25, method: 'textDocument/completion', params: aliasParams });
      const aliasItems = (await waitFor(m => m.id === 25)).result as Array<{ label: string; kind: number }>;
      assert.ok(aliasItems.some(item => item.label === 'Seq' && item.kind === 7));
      send({ jsonrpc: '2.0', id: 26, method: 'textDocument/prepareRename', params: aliasParams });
      assert.equal((await waitFor(m => m.id === 26)).result, null);
      send({ jsonrpc: '2.0', method: 'textDocument/didChange', params: {
        textDocument: { uri: uri(aliasDoc), version: 2 },
        contentChanges: [{ text: 'type Invalid = Invalid;' }],
      } });
      const aliasDiagnostic = await waitFor(m => m.method === 'textDocument/publishDiagnostics' &&
        m.params?.uri === uri(aliasDoc) && Boolean(m.params.diagnostics?.some(d => /circular/i.test(d.message))));
      assert.equal(aliasDiagnostic.params?.diagnostics?.[0].severity, 1);

      send({ jsonrpc: '2.0', id: 22, method: 'shutdown' });
      assert.equal((await waitFor(m => m.id === 22)).result, null);

    } finally {
      server.kill();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
