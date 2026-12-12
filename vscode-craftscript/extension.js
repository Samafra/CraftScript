const vscode = require('vscode');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

function findLspServerPath() {
  try {
    const realExtDir = fs.realpathSync(__dirname);
    const localLsp = path.resolve(realExtDir, '..', 'build', 'lsp.js');
    if (fs.existsSync(localLsp)) return localLsp;
  } catch {
    // Ignorar y probar workspace
  }

  const folders = vscode.workspace.workspaceFolders || [];
  for (const folder of folders) {
    const candidate = path.join(folder.uri.fsPath, 'build', 'lsp.js');
    if (fs.existsSync(candidate)) return candidate;
  }

  return null;
}

function activate(context) {
  const lspPath = findLspServerPath();
  if (!lspPath) {
    vscode.window.showWarningMessage(
      'CraftScript LSP: no se encontró build/lsp.js. Ejecuta "npm run build" en el proyecto.'
    );
    return;
  }

  const diagnostics = vscode.languages.createDiagnosticCollection('craftscript');
  context.subscriptions.push(diagnostics);

  const server = spawn(process.execPath, [lspPath], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  let inputBuffer = Buffer.alloc(0);
  let nextId = 1;
  const timers = new Map();

  function sendMessage(payload) {
    if (!server.stdin.writable) return;
    const json = JSON.stringify(payload);
    const byteLength = Buffer.byteLength(json, 'utf-8');
    server.stdin.write(`Content-Length: ${byteLength}\r\n\r\n${json}`);
  }

  function handleMessage(msg) {
    if (msg.method === 'textDocument/publishDiagnostics' && msg.params) {
      const uriStr = msg.params.uri;
      const rawDiags = msg.params.diagnostics || [];
      const mapped = rawDiags.map((d) => {
        const range = new vscode.Range(
          new vscode.Position(d.range.start.line, d.range.start.character),
          new vscode.Position(d.range.end.line, d.range.end.character)
        );
        const item = new vscode.Diagnostic(range, d.message, vscode.DiagnosticSeverity.Error);
        item.source = d.source || 'CraftScript';
        return item;
      });
      diagnostics.set(vscode.Uri.parse(uriStr), mapped);
    }
  }

  server.stdout.on('data', (chunk) => {
    inputBuffer = Buffer.concat([inputBuffer, chunk]);
    while (true) {
      const headerEnd = inputBuffer.indexOf('\r\n\r\n');
      if (headerEnd === -1) break;

      const headerStr = inputBuffer.subarray(0, headerEnd).toString('ascii');
      const match = /Content-Length:\s*(\d+)/i.exec(headerStr);
      if (!match) {
        inputBuffer = inputBuffer.subarray(headerEnd + 4);
        continue;
      }

      const contentLength = Number(match[1]);
      const bodyStart = headerEnd + 4;
      if (inputBuffer.length < bodyStart + contentLength) break;

      const bodyStr = inputBuffer.subarray(bodyStart, bodyStart + contentLength).toString('utf-8');
      inputBuffer = inputBuffer.subarray(bodyStart + contentLength);

      try {
        handleMessage(JSON.parse(bodyStr));
      } catch {
        // Ignorar mensaje inválido
      }
    }
  });

  sendMessage({
    jsonrpc: '2.0',
    id: nextId++,
    method: 'initialize',
    params: { processId: process.pid, rootUri: null, capabilities: {} },
  });

  function notifyOpen(doc) {
    if (doc.languageId !== 'craftscript') return;
    sendMessage({
      jsonrpc: '2.0',
      method: 'textDocument/didOpen',
      params: {
        textDocument: {
          uri: doc.uri.toString(),
          languageId: 'craftscript',
          version: doc.version,
          text: doc.getText(),
        },
      },
    });
  }

  function scheduleChange(doc) {
    if (doc.languageId !== 'craftscript') return;
    const key = doc.uri.toString();
    if (timers.has(key)) clearTimeout(timers.get(key));

    timers.set(
      key,
      setTimeout(() => {
        timers.delete(key);
        sendMessage({
          jsonrpc: '2.0',
          method: 'textDocument/didChange',
          params: {
            textDocument: { uri: key, version: doc.version },
            contentChanges: [{ text: doc.getText() }],
          },
        });
      }, 150)
    );
  }

  // Analizar documentos .csc ya abiertos al arrancar
  for (const doc of vscode.workspace.textDocuments) {
    notifyOpen(doc);
  }

  context.subscriptions.push(
    vscode.workspace.onDidOpenTextDocument(notifyOpen),
    vscode.workspace.onDidChangeTextDocument((e) => scheduleChange(e.document)),
    vscode.workspace.onDidSaveTextDocument((doc) => {
      if (doc.languageId !== 'craftscript') return;
      sendMessage({
        jsonrpc: '2.0',
        method: 'textDocument/didSave',
        params: { textDocument: { uri: doc.uri.toString() } },
      });
    }),
    vscode.workspace.onDidCloseTextDocument((doc) => {
      if (doc.languageId !== 'craftscript') return;
      const key = doc.uri.toString();
      if (timers.has(key)) {
        clearTimeout(timers.get(key));
        timers.delete(key);
      }
      sendMessage({
        jsonrpc: '2.0',
        method: 'textDocument/didClose',
        params: { textDocument: { uri: key } },
      });
      diagnostics.delete(doc.uri);
    }),
    {
      dispose() {
        for (const t of timers.values()) clearTimeout(t);
        timers.clear();
        server.kill();
      },
    }
  );
}

function deactivate() {}

module.exports = { activate, deactivate };
