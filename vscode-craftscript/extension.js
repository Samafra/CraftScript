const vscode = require('vscode');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

function activate(context) {
  // La extensión no ejecuta ni importa código del workspace. También se
  // desactiva explícitamente en modo restringido (Workspace Trust).
  if (!vscode.workspace.isTrusted) return;

  const output = vscode.window.createOutputChannel('CraftScript');
  context.subscriptions.push(output);
  output.appendLine('[CraftScript] Extensión activada.');

  const lspPath = path.join(context.extensionPath, 'build', 'lsp.js');
  const apiPath = path.join(context.extensionPath, 'build', 'index.js');
  if (!fs.existsSync(lspPath) || !fs.existsSync(apiPath)) {
    vscode.window.showWarningMessage(
      'CraftScript: falta el servidor incluido. Reinstala la extensión o ejecuta "npm run prepare:vscode" desde su repositorio de desarrollo.'
    );
    return;
  }

  const diagnostics = vscode.languages.createDiagnosticCollection('craftscript');
  context.subscriptions.push(diagnostics);

  const server = spawn(process.execPath, [lspPath], {
    cwd: context.extensionPath,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  server.stderr.on('data', (d) => output.appendLine(`[LSP Error] ${d}`));

  let inputBuffer = Buffer.alloc(0);
  let nextId = 1;
  const pendingRequests = new Map();
  const timers = new Map();

  // MJS abiertos solo como fuentes del grafo compatible. No se registra
  // ningún proveedor de lenguaje ni colección de diagnósticos para MJS.
  function trackedDocument(doc) {
    return doc.uri.scheme === 'file' &&
      ((doc.languageId === 'craftscript' && doc.uri.fsPath.endsWith('.csc')) ||
       doc.uri.fsPath.endsWith('.mjs'));
  }
  function cancelChange(key) {
    if (timers.has(key)) clearTimeout(timers.get(key));
    timers.delete(key);
  }

  function sendMessage(payload) {
    if (!server.stdin.writable) return false;
    const json = JSON.stringify(payload);
    const byteLength = Buffer.byteLength(json, 'utf-8');
    server.stdin.write(`Content-Length: ${byteLength}\r\n\r\n${json}`);
    return true;
  }

  function failPending(error) {
    for (const { reject, timer } of pendingRequests.values()) {
      clearTimeout(timer);
      reject(error);
    }
    pendingRequests.clear();
  }

  server.on('error', (err) => {
    output.appendLine(`[LSP Error] ${err.message}`);
    failPending(err);
  });
  server.on('exit', () => failPending(new Error('El servidor CraftScript se ha detenido')));
  server.stdin.on('error', (err) => failPending(err));

  function sendRequest(method, params) {
    return new Promise((resolve, reject) => {
      // Antes de renombrar, sincronizar también cambios aún en debounce
      // en otros documentos abiertos.
      if (method === 'textDocument/rename' || method === 'textDocument/prepareRename') {
        for (const doc of vscode.workspace.textDocuments) {
          if (!trackedDocument(doc) || doc.languageId !== 'craftscript') continue;
          const key = doc.uri.toString();
          cancelChange(key);
          sendMessage({ jsonrpc: '2.0', method: 'textDocument/didChange', params: {
            textDocument: { uri: key, version: doc.version },
            contentChanges: [{ text: doc.getText() }],
          } });
        }
      }
      const id = nextId++;
      const timer = setTimeout(() => {
        pendingRequests.delete(id);
        reject(new Error('Tiempo de espera agotado del servidor CraftScript'));
      }, 15000);
      pendingRequests.set(id, { resolve, reject, timer });
      if (!sendMessage({ jsonrpc: '2.0', id, method, params })) {
        clearTimeout(timer);
        pendingRequests.delete(id);
        reject(new Error('El servidor CraftScript no está disponible'));
      }
    });
  }

  function handleMessage(msg) {
    if (msg.id !== undefined && pendingRequests.has(msg.id)) {
      const { resolve, reject, timer } = pendingRequests.get(msg.id);
      pendingRequests.delete(msg.id);
      clearTimeout(timer);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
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
        if (d.code !== undefined) item.code = d.code;
        if (Array.isArray(d.relatedInformation)) {
          item.relatedInformation = d.relatedInformation.map(info => {
            const location = info.location;
            const range = new vscode.Range(
              new vscode.Position(location.range.start.line, location.range.start.character),
              new vscode.Position(location.range.end.line, location.range.end.character)
            );
            return new vscode.DiagnosticRelatedInformation(
              new vscode.Location(vscode.Uri.parse(location.uri), range), info.message);
          });
        }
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
    params: {
      processId: process.pid,
      rootUri: vscode.workspace.workspaceFolders?.[0]?.uri.toString() ?? null,
      workspaceFolders: (vscode.workspace.workspaceFolders || []).map(folder => ({
        uri: folder.uri.toString(), name: folder.name,
      })),
      capabilities: {},
    },
  });

  function notifyOpen(doc) {
    if (!trackedDocument(doc)) return;
    sendMessage({
      jsonrpc: '2.0',
      method: 'textDocument/didOpen',
      params: {
        textDocument: {
          uri: doc.uri.toString(),
          languageId: doc.languageId,
          version: doc.version,
          text: doc.getText(),
        },
      },
    });
  }

  function scheduleChange(doc) {
    if (!trackedDocument(doc)) return;
    const key = doc.uri.toString();
    cancelChange(key);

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

  // El formateador pertenece al mismo paquete que el servidor.
  async function formatDocumentDirectly(doc, explicit = false) {
    try {
      const { createProjectCompiler, createCompiler, loadProjectConfig } = await import(pathToFileURL(apiPath).href);
      // Format on Save sigue siendo útil para el nativo, pero el compatible
      // no tiene todavía formateador. No alterar el archivo ni avisar en
      // cada guardado automático; informar al invocar el comando manual.
      if (doc.uri.scheme === 'file' && loadProjectConfig(doc.uri.fsPath).profile === 'compatible') {
        if (explicit) vscode.window.showWarningMessage('CraftScript: el formateador del perfil compatible todavía no está implementado.');
        return [];
      }
      const compiler = doc.uri.scheme === 'file'
        ? createProjectCompiler(doc.uri.fsPath)
        : createCompiler();
      const originalText = doc.getText();
      const formattedText = compiler.formatSource(originalText, doc.fileName);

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

  // Configuración y fuentes del workspace: también las dependencias que
  // no están abiertas, incluyendo creación y eliminación de archivos.
  const configWatcher = vscode.workspace.createFileSystemWatcher('**/craftscript.json');
  const sourceWatcher = vscode.workspace.createFileSystemWatcher('**/*.{csc,mjs}');
  function notifyWatchedChange(uri, type) {
    sendMessage({ jsonrpc: '2.0', method: 'workspace/didChangeWatchedFiles',
      params: { changes: [{ uri: uri.toString(), type }] } });
  }
  context.subscriptions.push(
    configWatcher,
    configWatcher.onDidCreate(uri => notifyWatchedChange(uri, 1)),
    configWatcher.onDidChange(uri => notifyWatchedChange(uri, 2)),
    configWatcher.onDidDelete(uri => notifyWatchedChange(uri, 3)),
    sourceWatcher,
    sourceWatcher.onDidCreate(uri => notifyWatchedChange(uri, 1)),
    sourceWatcher.onDidChange(uri => notifyWatchedChange(uri, 2)),
    sourceWatcher.onDidDelete(uri => notifyWatchedChange(uri, 3)),
    vscode.workspace.onDidChangeWorkspaceFolders((event) => {
      const map = (folders) => folders.map(folder => ({ uri: folder.uri.toString(), name: folder.name }));
      sendMessage({ jsonrpc: '2.0', method: 'workspace/didChangeWorkspaceFolders',
        params: { event: { added: map(event.added), removed: map(event.removed) } } });
    }),
    vscode.workspace.onDidOpenTextDocument(notifyOpen),
    vscode.workspace.onDidChangeTextDocument((e) => scheduleChange(e.document)),
    vscode.workspace.onDidSaveTextDocument((doc) => {
      if (!trackedDocument(doc)) return;
      const key = doc.uri.toString();
      cancelChange(key);
      // El guardado puede llegar antes de los 150 ms del debounce.
      sendMessage({
        jsonrpc: '2.0',
        method: 'textDocument/didSave',
        params: { textDocument: { uri: key }, text: doc.getText() },
      });
    }),
    vscode.workspace.onDidCloseTextDocument((doc) => {
      if (!trackedDocument(doc)) return;
      const key = doc.uri.toString();
      cancelChange(key);
      sendMessage({
        jsonrpc: '2.0',
        method: 'textDocument/didClose',
        params: { textDocument: { uri: key } },
      });
      if (doc.languageId === 'craftscript' && doc.uri.fsPath.endsWith('.csc')) diagnostics.delete(doc.uri);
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
      const edits = await formatDocumentDirectly(editor.document, true);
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
        failPending(new Error('Extensión CraftScript desactivada'));
        server.kill();
      },
    }
  );
}

function deactivate() {}

module.exports = { activate, deactivate };
