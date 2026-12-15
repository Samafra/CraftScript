import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';

it('la extensión empaqueta su LSP y no ejecuta servidores del workspace', () => {
  const temp = mkdtempSync(join(tmpdir(), 'craft-vscode-'));
  const root = resolve('vscode-craftscript');
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  assert.equal(manifest.capabilities.untrustedWorkspaces.supported, false);
  const build = spawnSync('npm', ['run', 'prepare:vscode'], { encoding: 'utf8', shell: process.platform === 'win32' });
  assert.equal(build.status, 0, build.stderr);
  try {
    mkdirSync(join(temp, 'build'));
    writeFileSync(join(temp, 'build', 'lsp.js'), 'throw new Error("workspace");');
    const payload = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' });
    const packaged = spawnSync(process.execPath, [join(root, 'build', 'lsp.js')], {
      cwd: temp,
      input: `Content-Length: ${Buffer.byteLength(payload)}\r\n\r\n${payload}`,
      encoding: 'utf8', timeout: 5000,
    });
    assert.equal(packaged.status, 0, packaged.stderr);
    assert.match(packaged.stdout, /"renameProvider"/);
    const examplePath = resolve('examples/intersecciones.csc');
    const exampleUri = pathToFileURL(examplePath).href;
    const exampleText = readFileSync(examplePath, 'utf8');
    const badUri = pathToFileURL(join(temp, 'bad.csc')).href;
    const tuplePath = resolve('examples/tuplas.csc');
    const tupleUri = pathToFileURL(tuplePath).href;
    const badTupleUri = pathToFileURL(join(temp, 'bad-tuple.csc')).href;
    const advancedPath = resolve('examples/tipos_avanzados.csc');
    const advancedUri = pathToFileURL(advancedPath).href;
    const optionalPath = resolve('examples/propiedades_opcionales.csc');
    const optionalUri = pathToFileURL(optionalPath).href;
    const badOptionalUri = pathToFileURL(join(temp, 'bad-optional.csc')).href;
    const editingOptionalUri = pathToFileURL(join(temp, 'editing-optional.csc')).href;
    const editingOptionalText = 'struct User { name?:string; } let user=User{};\nprint(user.);';
    const chainUri = pathToFileURL(resolve('examples/encadenamiento_opcional.csc')).href;
    const editingChainUri = pathToFileURL(join(temp, 'editing-chain.csc')).href;
    const editingChainText = 'struct User { name?:string; } let user:User|null=null;\nprint(user?.);';
    const paramsPath = resolve('examples/parametros_opcionales.csc');
    const paramsUri = pathToFileURL(paramsPath).href;
    const badParamsUri = pathToFileURL(join(temp, 'bad-params.csc')).href;
    const integratedUri = pathToFileURL(resolve('examples/opcionales_integrados.csc')).href;
    const completionCases = [
      { id: 5, receiver: 'find()?.', label: 'users', detail: '[User] | null (opcional)' },
      { id: 6, receiver: 'find()?.users?.[0]?.', label: 'read', detail: '(number?) => string | null' },
      { id: 7, receiver: 'find()?.main.', label: 'name', detail: 'string | null (opcional)' },
      { id: 8, receiver: '(find()?.main).', label: undefined, detail: undefined },
    ].map(c => ({
      ...c, uri: pathToFileURL(join(temp, `completion-${c.id}.csc`)).href,
      text: 'struct User { name?:string; fn read(n?:number):string|null{return this.name;} } struct Group { users?:[User]; main:User; } fn find(n?:number):Group|null{return null;}\n' +
        `print(${c.receiver});`,
    }));
    const editingUri = pathToFileURL(join(temp, 'editing.csc')).href;
    const editingText = 'let t: [number, string] = [1, "a"];\nprint(t.);';
    const messages = [
      { jsonrpc: '2.0', id: 1, method: 'initialize' },
      { jsonrpc: '2.0', method: 'textDocument/didOpen', params: {
        textDocument: { uri: exampleUri, languageId: 'craftscript', version: 1, text: exampleText },
      } },
      { jsonrpc: '2.0', method: 'textDocument/didOpen', params: {
        textDocument: { uri: badUri, languageId: 'craftscript', version: 1, text: 'type Bad = number & string;' },
      } },
      { jsonrpc: '2.0', method: 'textDocument/didOpen', params: {
        textDocument: { uri: tupleUri, languageId: 'craftscript', version: 1, text: readFileSync(tuplePath, 'utf8') },
      } },
      { jsonrpc: '2.0', method: 'textDocument/didOpen', params: {
        textDocument: { uri: badTupleUri, languageId: 'craftscript', version: 1, text: 'let t: [number,string] = [1];' },
      } },
      { jsonrpc: '2.0', method: 'textDocument/didOpen', params: {
        textDocument: { uri: advancedUri, languageId: 'craftscript', version: 1, text: readFileSync(advancedPath, 'utf8') },
      } },
      { jsonrpc: '2.0', method: 'textDocument/didOpen', params: {
        textDocument: { uri: optionalUri, languageId: 'craftscript', version: 1, text: readFileSync(optionalPath, 'utf8') },
      } },
      { jsonrpc: '2.0', method: 'textDocument/didOpen', params: {
        textDocument: { uri: badOptionalUri, languageId: 'craftscript', version: 1, text: 'struct User { id:number; name?:string; } let user=User{};' },
      } },
      { jsonrpc: '2.0', method: 'textDocument/didOpen', params: {
        textDocument: { uri: editingOptionalUri, languageId: 'craftscript', version: 1, text: editingOptionalText },
      } },
      { jsonrpc: '2.0', id: 3, method: 'textDocument/completion', params: {
        textDocument: { uri: editingOptionalUri }, position: { line: 1, character: 11 },
      } },
      { jsonrpc: '2.0', method: 'textDocument/didOpen', params: {
        textDocument: { uri: chainUri, languageId: 'craftscript', version: 1, text: readFileSync(resolve('examples/encadenamiento_opcional.csc'), 'utf8') },
      } },
      { jsonrpc: '2.0', method: 'textDocument/didOpen', params: {
        textDocument: { uri: editingChainUri, languageId: 'craftscript', version: 1, text: editingChainText },
      } },
      { jsonrpc: '2.0', id: 4, method: 'textDocument/completion', params: {
        textDocument: { uri: editingChainUri }, position: { line: 1, character: 12 },
      } },
      { jsonrpc: '2.0', method: 'textDocument/didOpen', params: {
        textDocument: { uri: paramsUri, languageId: 'craftscript', version: 1, text: readFileSync(paramsPath, 'utf8') },
      } },
      { jsonrpc: '2.0', method: 'textDocument/didOpen', params: {
        textDocument: { uri: badParamsUri, languageId: 'craftscript', version: 1, text: 'fn f(x:number,y?:number):void{} f();' },
      } },
      { jsonrpc: '2.0', method: 'textDocument/didOpen', params: {
        textDocument: { uri: integratedUri, languageId: 'craftscript', version: 1, text: readFileSync(resolve('examples/opcionales_integrados.csc'), 'utf8') },
      } },
      ...completionCases.flatMap(c => [
        { jsonrpc: '2.0', method: 'textDocument/didOpen', params: {
          textDocument: { uri: c.uri, languageId: 'craftscript', version: 1, text: c.text },
        } },
        { jsonrpc: '2.0', id: c.id, method: 'textDocument/completion', params: {
          textDocument: { uri: c.uri }, position: { line: 1, character: 6 + c.receiver.length },
        } },
      ]),
      { jsonrpc: '2.0', method: 'textDocument/didOpen', params: {
        textDocument: { uri: editingUri, languageId: 'craftscript', version: 1, text: editingText },
      } },
      { jsonrpc: '2.0', id: 2, method: 'textDocument/completion', params: {
        textDocument: { uri: editingUri }, position: { line: 1, character: 8 },
      } },
    ].map(message => {
      const json = JSON.stringify(message);
      return `Content-Length: ${Buffer.byteLength(json)}\r\n\r\n${json}`;
    }).join('');
    const diagnosticRun = spawnSync(process.execPath, [join(root, 'build', 'lsp.js')], {
      cwd: temp, input: messages, encoding: 'utf8', timeout: 5000,
    });
    assert.equal(diagnosticRun.status, 0, diagnosticRun.stderr);
    // El servidor envía un objeto JSON en cada trama. Comprobar los dos URI
    // evita confundir la respuesta correcta con la de otro documento.
    const responses = diagnosticRun.stdout.split('\r\n\r\n').slice(1).map(frame =>
      JSON.parse(frame.split('Content-Length:')[0]) as {
        id?: number; result?: Array<{ label: string; detail?: string }>;
        method?: string; params?: { uri: string; diagnostics: Array<{ source: string; message: string }> };
      });
    const diagnostics = responses.filter(message => message.method === 'textDocument/publishDiagnostics');
    assert.deepEqual(diagnostics.find(message => message.params?.uri === exampleUri)?.params?.diagnostics, []);
    const bad = diagnostics.find(message => message.params?.uri === badUri)?.params?.diagnostics;
    assert.equal(bad?.length, 1);
    assert.match(bad![0].source, /TypeChecker/);
    assert.match(bad![0].message, /Intersección incompatible/);
    assert.deepEqual(diagnostics.find(message => message.params?.uri === tupleUri)?.params?.diagnostics, []);
    const badTuple = diagnostics.find(message => message.params?.uri === badTupleUri)?.params?.diagnostics;
    assert.equal(badTuple?.length, 1);
    assert.match(badTuple![0].source, /TypeChecker/);
    assert.match(badTuple![0].message, /Longitud incompatible/);
    assert.deepEqual(diagnostics.find(message => message.params?.uri === advancedUri)?.params?.diagnostics, []);
    assert.deepEqual(diagnostics.find(message => message.params?.uri === optionalUri)?.params?.diagnostics, []);
    const badOptional = diagnostics.find(message => message.params?.uri === badOptionalUri)?.params?.diagnostics;
    assert.equal(badOptional?.length, 1);
    assert.match(badOptional![0].source, /TypeChecker/);
    assert.match(badOptional![0].message, /campo obligatorio 'id'/);
    assert.equal(responses.find(message => message.id === 3)?.result?.find(item => item.label === 'name')?.detail, 'string | null (opcional)');
    assert.deepEqual(diagnostics.find(message => message.params?.uri === chainUri)?.params?.diagnostics, []);
    assert.equal(responses.find(message => message.id === 4)?.result?.find(item => item.label === 'name')?.detail, 'string | null (opcional)');
    assert.deepEqual(diagnostics.find(message => message.params?.uri === paramsUri)?.params?.diagnostics, []);
    const badParams = diagnostics.find(message => message.params?.uri === badParamsUri)?.params?.diagnostics;
    assert.equal(badParams?.length, 1);
    assert.match(badParams![0].source, /TypeChecker/);
    assert.match(badParams![0].message, /entre 1 y 2/);
    assert.deepEqual(diagnostics.find(message => message.params?.uri === integratedUri)?.params?.diagnostics, []);
    for (const c of completionCases) {
      const result = responses.find(message => message.id === c.id)?.result;
      if (c.label) assert.equal(result?.find(item => item.label === c.label)?.detail, c.detail, c.receiver);
      else assert.deepEqual(result, [], c.receiver);
    }
    const completion = responses.find(message => message.id === 2)?.result;
    assert.equal(completion?.find(item => item.label === 'length')?.detail, '2');
    assert.ok(completion!.some(item => item.label === 'map'));
    assert.ok(!completion!.some(item => item.label === 'push' || item.label === 'pop'));

    const formatter = spawnSync(process.execPath, ['--input-type=module', '-e',
      `import {formatCraftScript} from ${JSON.stringify(pathToFileURL(join(root, 'build', 'formatter', 'formatter.js')).href)}; process.stdout.write(formatCraftScript('let x=1;'));`],
      { cwd: temp, encoding: 'utf8' });
    assert.equal(formatter.status, 0, formatter.stderr);
    assert.equal(formatter.stdout, 'let x = 1;\n');

    const source = readFileSync(join(root, 'extension.js'), 'utf8');
    const nativeRequire = createRequire(import.meta.url);
    const spawned: Array<{ args: string[]; cwd: string }> = [];
    const warnings: string[] = [];
    const disposable = () => ({ dispose() {} });
    function activate(trusted: boolean, extensionPath: string) {
      const child = new EventEmitter();
      Object.assign(child, {
        stdin: Object.assign(new EventEmitter(), { writable: true, write() {} }),
        stdout: new EventEmitter(), stderr: new EventEmitter(), kill() {},
      });
      const vscode = {
        workspace: {
          isTrusted: trusted, workspaceFolders: [{ uri: { fsPath: temp, toString: () => pathToFileURL(temp).href }, name: 'fixture' }],
          textDocuments: [], onDidChangeWorkspaceFolders: disposable, onDidOpenTextDocument: disposable, onDidChangeTextDocument: disposable,
          onDidSaveTextDocument: disposable, onDidCloseTextDocument: disposable,
          createFileSystemWatcher: () => ({ ...disposable(), onDidCreate: disposable, onDidChange: disposable, onDidDelete: disposable }),
        },
        window: {
          createOutputChannel: () => ({ appendLine() {}, dispose() {} }),
          showWarningMessage: (msg: string) => warnings.push(msg),
        },
        languages: new Proxy({}, { get: () => disposable }),
        commands: { registerCommand: disposable },
      };
      const module = { exports: { activate: (_context: unknown) => {} } };
      runInNewContext(source, {
        module, process, Buffer, setTimeout, clearTimeout,
        require: (name: string) => name === 'vscode' ? vscode :
          name === 'node:child_process' ? { spawn: (_node: string, args: string[], opts: { cwd: string }) => {
            spawned.push({ args, cwd: opts.cwd }); return child;
          } } : nativeRequire(name),
      });
      module.exports.activate({ extensionPath, subscriptions: [] });
    }
    activate(false, root);
    assert.equal(spawned.length, 0);
    activate(true, join(temp, 'missing-extension'));
    assert.equal(spawned.length, 0);
    assert.equal(warnings.length, 1);
    activate(true, root);
    assert.equal(spawned.length, 1);
    assert.equal(spawned[0].args[0], join(root, 'build', 'lsp.js'));
    assert.equal(spawned[0].cwd, root);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});
