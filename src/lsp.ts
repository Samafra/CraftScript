#!/usr/bin/env node

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SemanticAnalyzer } from './checker/analyzer.js';
import { compileProject, createProjectCompiler, CompiledModule, type Compiler } from './compiler.js';
import { PROJECT_CONFIG_NAME, loadProjectConfig } from './compiler/config.js';
import { checkCompatibleDocument, compatibleDiagnosticRange, type CompatibleValidation, type EditorRange } from './lsp-compatible.js';
import { toCompilerDiagnostic, type CompilerDiagnostic } from './compiler/diagnostics.js';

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
  code: string;
  data: CompilerDiagnostic;
  relatedInformation?: Array<{ location: { uri: string; range: EditorRange }; message: string }>;
}

// CSC abiertos y MJS observados desde el editor. Los MJS son únicamente
// overlays de dependencias: el proveedor JavaScript de VS Code sigue a cargo.
const openDocuments = new Map<string, string>();
const compatibleDependencies = new Map<string, Set<string>>();
const isCraft = (path: string) => path.endsWith('.csc');
const isDependency = (path: string) => isCraft(path) || path.endsWith('.mjs');
const workspaceRoots = new Set<string>();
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
  if (!isCraft(fsPath)) return;

  compatibleDependencies.delete(fsPath);
  let compatible: CompatibleValidation | undefined;
  try {
    const config = loadProjectConfig(fsPath);
    if (config.profile === 'compatible') {
      // Mantener las rutas observadas incluso si el check falla; así se
      // recupera al crear una dependencia o corregir un módulo cerrado.
      compatible = { observed: new Set(), sources: new Map() };
      compatibleDependencies.set(fsPath, compatible.observed);
      checkCompatibleDocument(fsPath, openDocuments, compatible);
    } else {
      compileProject(fsPath, openDocuments);
    }
    publishDiagnostics(uri, []);
  } catch (error) {
    const diagnostic = toCompilerDiagnostic(error, fsPath);
    // Las posiciones del config o de otro módulo no pertenecen al buffer.
    const local = diagnostic.filePath === fsPath &&
      diagnostic.line !== undefined && diagnostic.column !== undefined;
    const line0 = local ? Math.max(0, diagnostic.line! - 1) : 0;
    const col0 = local ? Math.max(0, diagnostic.column! - 1) : 0;
    const endCol0 = local ? findTokenEnd(text, line0, col0) : 1;
    const message = diagnostic.filePath && diagnostic.filePath !== fsPath
      ? `En '${diagnostic.phase === 'Configuration' ? diagnostic.filePath : basename(diagnostic.filePath)}': ${diagnostic.message}`
      : diagnostic.message;
    const origin = diagnostic.filePath && compatible?.sources.get(diagnostic.filePath);
    const relatedInformation = !local && diagnostic.filePath &&
      typeof origin === 'string' && diagnostic.line !== undefined && diagnostic.column !== undefined
      ? [{
        location: { uri: pathToFileURL(diagnostic.filePath).href,
          range: compatibleDiagnosticRange(origin, diagnostic.line, diagnostic.column) },
        message: diagnostic.message,
      }] : undefined;
    publishDiagnostics(uri, [{
      range: compatible && local
        ? compatibleDiagnosticRange(text, diagnostic.line!, diagnostic.column!)
        : {
          start: { line: line0, character: col0 },
          end: { line: line0, character: endCol0 },
        },
      severity: 1,
      source: diagnostic.phase === 'Infrastructure' ? 'CraftScript' : `CraftScript (${diagnostic.phase})`,
      code: diagnostic.code,
      message,
      data: diagnostic,
      ...(relatedInformation ? { relatedInformation } : {}),
    }]);
  }
}

/** Revalidación inversa acotada a los grafos compatibles observados. Tomar
 * una instantánea porque validateDocument reemplaza sus dependencias. */
function revalidateImporters(paths: ReadonlySet<string>, except?: string): void {
  const affected = [...compatibleDependencies].filter(([entry, observed]) =>
    entry !== except && [...paths].some(path => observed.has(path)));
  for (const [entry] of affected) {
    const text = openDocuments.get(entry);
    if (text !== undefined) validateDocument(pathToFileURL(entry).href, text);
  }
}

function updateDocument(uri: string, text: string): void {
  const path = fileURLToPath(uri);
  if (!isDependency(path)) return;
  openDocuments.set(path, text);
  if (isCraft(path)) validateDocument(uri, text);
  revalidateImporters(new Set([path]), path);
}

function getAnalyzer(fsPath: string, text: string, completion?: { line: number; character: number }): SemanticAnalyzer | undefined {
  if (!isCraft(fsPath)) return undefined;
  let compiler: Compiler;
  try {
    compiler = createProjectCompiler(fsPath);
  } catch {
    // Un perfil no disponible nunca recibe símbolos ni keywords nativos.
    return undefined;
  }
  try {
    const project = compiler.compileProject(fsPath, openDocuments);
    return new SemanticAnalyzer(project.modules, openDocuments);
  } catch (error) {
    if (toCompilerDiagnostic(error).phase === 'Configuration') return undefined;
    // Al escribir "valor." todavía no existe un nombre de miembro. Para
    // completar ese receptor, probar una copia temporal que elimina el
    // punto (o cierra la sentencia). No editar el buffer ni publicarlo.
    if (completion) {
      const lines = text.split('\n');
      const line = lines[completion.line] ?? '';
      const prefix = line.slice(0, completion.character);
      if (/\??\.\s*$/.test(prefix)) {
        const dot = prefix.lastIndexOf('.');
        const start = prefix[dot - 1] === '?' ? dot - 1 : dot;
        const replacements = line.slice(completion.character).trim() ? [' '] : [' ', ';'];
        for (const replacement of replacements) {
          const repaired = [...lines];
          repaired[completion.line] = line.slice(0, start) + replacement + line.slice(dot + 1);
          const overrides = new Map(openDocuments);
          overrides.set(fsPath, repaired.join('\n'));
          try {
            const project = compiler.compileProject(fsPath, overrides);
            return new SemanticAnalyzer(project.modules, overrides);
          } catch (error) {
            if (toCompilerDiagnostic(error).phase === 'Configuration') return undefined;
            // Otro error impide resolver la expresión: usar fallback.
          }
        }
      }
    }
    try {
      const { ast } = compiler.parseSource(text, fsPath);
      const fallbackMap = new Map([[fsPath, { filePath: fsPath, ast }]]);
      return new SemanticAnalyzer(fallbackMap, openDocuments);
    } catch (error) {
      if (toCompilerDiagnostic(error).phase === 'Configuration') return undefined;
      return new SemanticAnalyzer(new Map(), openDocuments);
    }
  }
}

// Buscar consumidores inversos en las carpetas del workspace; sin workspace,
// se limita a la carpeta del documento. Nunca se recorren enlaces simbólicos.
function renameProject(fsPath: string): { analyzer: SemanticAnalyzer; modules: Map<string, CompiledModule>; failed: Map<string, string> } {
  const modules = compileProject(fsPath, openDocuments).modules;
  const roots = workspaceRoots.size ? [...workspaceRoots] : [dirname(fsPath)];
  const candidates = new Set<string>([...openDocuments.keys()]);
  const ignored = new Set(['node_modules', 'build', 'dist', 'vendor']);
  const deadline = Date.now() + 10000;
  let directories = 0;
  function checkBudget(): void {
    if (Date.now() > deadline || candidates.size > 2000 || directories > 5000) {
      throw new Error('El workspace es demasiado grande para garantizar un renombrado completo');
    }
  }
  function scan(dir: string): void {
    directories++;
    checkBudget();
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || ignored.has(entry.name)) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) scan(path);
      else if (entry.isFile() && entry.name.endsWith('.csc')) candidates.add(path);
    }
  }
  for (const root of roots) {
    if (root === resolve(root, '..')) throw new Error('No se puede renombrar desde la raíz del sistema');
    scan(root);
  }
  // Incluye también archivos abiertos fuera del workspace y dependencias
  // transitivas. Un documento sin guardar prevalece sobre su versión en disco.
  const failed = new Map<string, string>();
  for (const path of candidates) {
    checkBudget();
    if (modules.has(path) || !path.endsWith('.csc')) continue;
    const source = openDocuments.get(path) ?? readFileSync(path, 'utf8');
    try {
      for (const [file, mod] of compileProject(path, openDocuments).modules) {
        if (!modules.has(file)) modules.set(file, mod);
      }
    } catch {
      failed.set(path, source);
    }
  }
  return { analyzer: new SemanticAnalyzer(modules, openDocuments), modules, failed };
}

function checkedRename(fsPath: string, line: number, column: number, newName: string) {
  const { analyzer, modules, failed } = renameProject(fsPath);
  const target = analyzer.prepareRename(fsPath, line, column);
  if (!target) return null;
  const edits = analyzer.getRenameEdits(fsPath, line, column, newName);
  if (!edits || !Object.keys(edits.changes).length) return edits;
  // Si un archivo no compila y menciona el nombre, no podemos demostrar
  // que no sea un importador inverso. No se devuelven ediciones parciales.
  const name = new RegExp('\\b' + target.placeholder + '\\b');
  if ([...failed.values()].some(source => name.test(source))) {
    throw new Error('Hay documentos con errores que podrían contener referencias al símbolo');
  }
  const overrides = new Map(openDocuments);
  for (const [uri, changes] of Object.entries(edits.changes)) {
    const path = fileURLToPath(uri);
    const lines = (overrides.get(path) ?? readFileSync(path, 'utf8')).split('\n');
    for (const edit of [...changes].sort((a, b) =>
      b.range.start.line - a.range.start.line || b.range.start.character - a.range.start.character)) {
      const { line, character } = edit.range.start;
      lines[line] = lines[line].slice(0, character) + edit.newText + lines[line].slice(edit.range.end.character);
    }
    overrides.set(path, lines.join('\n'));
  }
  // Validar todos los módulos originales, sin escribir cambios al disco.
  const deadline = Date.now() + 10000;
  for (const path of modules.keys()) {
    if (Date.now() > deadline) throw new Error('No se pudo validar el renombrado dentro del límite de tiempo');
    compileProject(path, overrides);
  }
  return edits;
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
    case 'initialize': {
      workspaceRoots.clear();
      const folders = msg.params?.workspaceFolders;
      if (Array.isArray(folders)) {
        for (const folder of folders) {
          if (typeof folder?.uri === 'string' && folder.uri.startsWith('file://')) workspaceRoots.add(fileURLToPath(folder.uri));
        }
      }
      const root = msg.params?.rootUri;
      if (!workspaceRoots.size && typeof root === 'string' && root.startsWith('file://')) workspaceRoots.add(fileURLToPath(root));
      if (msg.id !== undefined) {
        sendMessage({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            capabilities: {
              workspace: { workspaceFolders: { supported: true, changeNotifications: true } },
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
    }

    case 'workspace/didChangeWorkspaceFolders': {
      const event = msg.params?.event as { added?: Array<{ uri: string }>; removed?: Array<{ uri: string }> } | undefined;
      for (const folder of event?.removed ?? []) {
        if (typeof folder.uri === 'string' && folder.uri.startsWith('file://')) workspaceRoots.delete(fileURLToPath(folder.uri));
      }
      for (const folder of event?.added ?? []) {
        if (typeof folder.uri === 'string' && folder.uri.startsWith('file://')) workspaceRoots.add(fileURLToPath(folder.uri));
      }
      break;
    }
    case 'workspace/didChangeWatchedFiles': {
      const changes = msg.params?.changes as Array<{ uri?: string }> | undefined;
      const paths = new Set((changes ?? []).filter(change => change.uri?.startsWith('file://'))
        .map(change => fileURLToPath(change.uri!)));
      // La selección de config sigue siendo desde el archivo, no desde el
      // workspace ni el buffer JSON. Revisar también el perfil nativo.
      if ([...paths].some(path => basename(path) === PROJECT_CONFIG_NAME)) {
        for (const [path, text] of openDocuments) {
          if (isCraft(path)) validateDocument(pathToFileURL(path).href, text);
        }
      } else {
        revalidateImporters(paths);
      }
      break;
    }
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
      const hover = analyzer?.getHover(fsPath, pos.line + 1, pos.character + 1);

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
      const def = analyzer?.getDefinition(fsPath, pos.line + 1, pos.character + 1);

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
      const analyzer = getAnalyzer(fsPath, docText, { line: pos.line, character: pos.character });
      const items = analyzer?.getCompletions(fsPath, pos.line + 1, pos.character + 1, docText) ?? [];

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
        updateDocument(td.uri, td.text);
      }
      break;
    }

    case 'textDocument/didChange': {
      const td = msg.params?.textDocument as { uri?: string } | undefined;
      const changes = msg.params?.contentChanges as Array<{ text?: string }> | undefined;
      const newText = changes?.[changes.length - 1]?.text;
      if (td?.uri && typeof newText === 'string' && td.uri.startsWith('file://')) {
        updateDocument(td.uri, newText);
      }
      break;
    }

    case 'textDocument/didSave': {
      const td = msg.params?.textDocument as { uri?: string } | undefined;
      if (td?.uri && td.uri.startsWith('file://')) {
        const fsPath = fileURLToPath(td.uri);
        const text = typeof msg.params?.text === 'string' ? msg.params.text : openDocuments.get(fsPath);
        if (text !== undefined) updateDocument(td.uri, text);
        else if (isDependency(fsPath)) revalidateImporters(new Set([fsPath]));
      }
      break;
    }

    case 'textDocument/didClose': {
      const td = msg.params?.textDocument as { uri?: string } | undefined;
      if (td?.uri && td.uri.startsWith('file://')) {
        const path = fileURLToPath(td.uri);
        openDocuments.delete(path);
        compatibleDependencies.delete(path);
        if (isCraft(path)) publishDiagnostics(td.uri, []);
        if (isDependency(path)) revalidateImporters(new Set([path]));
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
      if (!isCraft(fsPath)) {
        sendMessage({ jsonrpc: '2.0', id: msg.id, result: [] });
        break;
      }
      const liveText = typeof msg.params?.text === 'string' ? msg.params.text : undefined;
      const docText = liveText ?? openDocuments.get(fsPath) ?? (existsSync(fsPath) ? readFileSync(fsPath, 'utf-8') : '');
      let formatted: string;
      try {
        formatted = createProjectCompiler(fsPath).formatSource(docText, fsPath);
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
      if (!isCraft(fsPath)) {
        sendMessage({ jsonrpc: '2.0', id: msg.id, result: null });
        break;
      }
      const analyzer = new SemanticAnalyzer(compileProject(fsPath, openDocuments).modules, openDocuments);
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
      if (!isCraft(fsPath)) {
        sendMessage({ jsonrpc: '2.0', id: msg.id, result: null });
        break;
      }
      const edits = checkedRename(fsPath, pos.line + 1, pos.character + 1, newName);
      sendMessage({ jsonrpc: '2.0', id: msg.id, result: edits });
      break;
    }
    default:
      if (msg.id !== undefined) sendMessage({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Método no encontrado' } });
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

    let msg: LspMessage;
    try {
      msg = JSON.parse(bodyStr) as LspMessage;
    } catch {
      sendMessage({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'JSON inválido' } });
      continue;
    }
    if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string' ||
        (msg.id !== undefined && msg.id !== null && typeof msg.id !== 'string' && typeof msg.id !== 'number')) {
      sendMessage({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Solicitud inválida' } });
      continue;
    }
    try {
      handleMessage(msg);
    } catch (error) {
      // Una excepción del manejador no es un error de parseo. Las solicitudes
      // siempre terminan con su ID; las notificaciones no tienen respuesta.
      if (msg.id !== undefined) sendMessage({
        jsonrpc: '2.0', id: msg.id,
        error: { code: -32603, message: toCompilerDiagnostic(error).message, data: toCompilerDiagnostic(error) },
      });
    }
  }
}

process.stdin.on('data', (chunk: Buffer | string) => {
  const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf-8');
  inputBuffer = Buffer.concat([inputBuffer, buf]);
  processBuffer();
});
