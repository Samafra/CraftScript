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
