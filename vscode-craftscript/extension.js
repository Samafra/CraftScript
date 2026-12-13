const vscode = require('vscode');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

function findLspServerPath() {
  try {
    const realExtDir = fs.realpathSync(__dirname);
    const localLsp = path.resolve(realExtDir, '..', 'build', 'lsp.js');
    if (fs.existsSync(localLsp)) return localLsp;
  } catch {
    // Ignorar
  }

  const folders = vscode.workspace.workspaceFolders || [];
  for (const folder of folders) {
    const candidate = path.join(folder.uri.fsPath, 'build', 'lsp.js');
    if (fs.existsSync(candidate)) return candidate;
  }

  return null;
}

function findFormatterPath() {
  const lspPath = findLspServerPath();
  if (!lspPath) return null;
  const candidate = path.join(path.dirname(lspPath), 'formatter', 'formatter.js');
  return fs.existsSync(candidate) ? candidate : null;
}

function activate(context) {
  const output = vscode.window.createOutputChannel('CraftScript');
  output.appendLine('[CraftScript] Extensión activada.');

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

  server.stderr.on('data', (d) => output.appendLine(`[LSP Error] ${d}`));

  let inputBuffer = Buffer.alloc(0);
  let nextId = 1;
  const pendingRequests = new Map();
  const timers = new Map();

  function sendMessage(payload) {
    if (!server.stdin.writable) return;
    const json = JSON.stringify(payload);
    const byteLength = Buffer.byteLength(json, 'utf-8');
    server.stdin.write(`Content-Length: ${byteLength}\r\n\r\n${json}`);
  }

  function sendRequest(method, params) {
    return new Promise((resolve) => {
      const id = nextId++;
      pendingRequests.set(id, resolve);
      sendMessage({ jsonrpc: '2.0', id, method, params });
    });
  }

  function handleMessage(msg) {
    if (msg.id !== undefined && pendingRequests.has(msg.id)) {
      const resolve = pendingRequests.get(msg.id);
      pendingRequests.delete(msg.id);
      resolve(msg.result);
      return;
    }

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
        // Ignorar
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

  for (const doc of vscode.workspace.textDocuments) {
    notifyOpen(doc);
  }

  // Función de formateo directo e infalible
  async function formatDocumentDirectly(doc) {
    const formatterPath = findFormatterPath();
    if (!formatterPath) {
      output.appendLine('[Formatter Error] No se encontró build/formatter/formatter.js');
      return [];
    }

    try {
      const fileUrl = pathToFileURL(formatterPath).href;
      const { formatCraftScript } = await import(fileUrl);
      const originalText = doc.getText();
      const formattedText = formatCraftScript(originalText);

      if (formattedText === originalText) {
        output.appendLine(`[Formatter] '${doc.fileName}' ya está formateado.`);
        return [];
      }

      output.appendLine(`[Formatter] Aplicando formato a '${doc.fileName}'...`);
      const fullRange = new vscode.Range(
        doc.positionAt(0),
        doc.positionAt(originalText.length)
      );
      return [new vscode.TextEdit(fullRange, formattedText)];
    } catch (err) {
      const msg = err.message || String(err);
      output.appendLine(`[Formatter Error] ${msg}`);
      vscode.window.showWarningMessage(`CraftScript: ${msg}`);
      return [];
    }
  }

  context.subscriptions.push(
    output,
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

    // Proveedor de Hover
    vscode.languages.registerHoverProvider('craftscript', {
      provideHover(doc, pos) {
        return sendRequest('textDocument/hover', {
          textDocument: { uri: doc.uri.toString() },
          position: { line: pos.line, character: pos.character },
        }).then((res) => {
          if (!res || !res.contents) return null;
          const md = new vscode.MarkdownString(res.contents.value || res.contents);
          return new vscode.Hover(md);
        });
      },
    }),

    // Proveedor de Definición (Cmd + Click / F12)
    vscode.languages.registerDefinitionProvider('craftscript', {
      provideDefinition(doc, pos) {
        return sendRequest('textDocument/definition', {
          textDocument: { uri: doc.uri.toString() },
          position: { line: pos.line, character: pos.character },
        }).then((res) => {
          if (!res || !res.uri) return null;
          const targetUri = vscode.Uri.parse(res.uri);
          const range = new vscode.Range(
            new vscode.Position(res.range.start.line, res.range.start.character),
            new vscode.Position(res.range.end.line, res.range.end.character)
          );
          return new vscode.Location(targetUri, range);
        });
      },
    }),

    // Proveedor de Autocompletado
    vscode.languages.registerCompletionItemProvider(
      'craftscript',
      {
        provideCompletionItems(doc, pos) {
          return sendRequest('textDocument/completion', {
            textDocument: { uri: doc.uri.toString() },
            position: { line: pos.line, character: pos.character },
          }).then((items) => {
            if (!Array.isArray(items)) return [];
            return items.map((it) => {
              const item = new vscode.CompletionItem(it.label, it.kind);
              item.detail = it.detail;
              item.documentation = it.documentation;
              return item;
            });
          });
        },
      },
      '.'
    ),

    // Proveedor de Formateo oficial (Shift + Option + F y Format on Save)
    vscode.languages.registerDocumentFormattingEditProvider('craftscript', {
      provideDocumentFormattingEdits(doc) {
        return formatDocumentDirectly(doc);
      },
    }),

    // Comando manual alternativo desde Cmd + Shift + P
    vscode.commands.registerCommand('craftscript.format', async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor || editor.document.languageId !== 'craftscript') return;
      const edits = await formatDocumentDirectly(editor.document);
      if (edits.length > 0) {
        const wsEdit = new vscode.WorkspaceEdit();
        wsEdit.set(editor.document.uri, edits);
        await vscode.workspace.applyEdit(wsEdit);
      }
    }),

    // Proveedor de Renombrado Seguro (F2)
    vscode.languages.registerRenameProvider('craftscript', {
      prepareRename(doc, pos) {
        return sendRequest('textDocument/prepareRename', {
          textDocument: { uri: doc.uri.toString() },
          position: { line: pos.line, character: pos.character },
        }).then((prep) => {
          if (!prep) return Promise.reject('No se puede renombrar este elemento');
          const range = new vscode.Range(
            new vscode.Position(prep.range.start.line, prep.range.start.character),
            new vscode.Position(prep.range.end.line, prep.range.end.character)
          );
          return { range, placeholder: prep.placeholder };
        });
      },
      provideRenameEdits(doc, pos, newName) {
        return sendRequest('textDocument/rename', {
          textDocument: { uri: doc.uri.toString() },
          position: { line: pos.line, character: pos.character },
          newName,
        }).then((workspaceEdit) => {
          if (!workspaceEdit || !workspaceEdit.changes) return null;
          const edit = new vscode.WorkspaceEdit();
          for (const [uriStr, edits] of Object.entries(workspaceEdit.changes)) {
            const targetUri = vscode.Uri.parse(uriStr);
            for (const e of edits) {
              const range = new vscode.Range(
                new vscode.Position(e.range.start.line, e.range.start.character),
                new vscode.Position(e.range.end.line, e.range.end.character)
              );
              edit.replace(targetUri, range, e.newText);
            }
          }
          return edit;
        });
      },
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
